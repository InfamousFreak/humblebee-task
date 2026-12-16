const cfg = require('../config');
const {Apiary, Hive, Inspection, Movement, ProcessedTx, Conflict, Media} = require('../models');
const {parseTs, mapLimit} = require('./geo');
const {ValidationError, validateHiveFields, validateInspection, validateMovement, validateGps, validateInspectionEdit} = require('./validate');
const {auditTelemetry, addFlags} = require('./audit');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ok = (extra = {}) => ({status: 200, outcome: 'SYNCED', ...extra});
const conflict = (message, extra = {}) => ({status: 409, outcome: 'CONFLICT', message, ...extra});

// ---------------------------------------------------------------- idempotency
/**
 * Claim client_tx_id by inserting into ProcessedTx (unique _id). Exactly one concurrent request wins
 * the insert; the others wait for / replay the stored result. Replays never re-run the handler, so
 * nothing is double-applied (no repeated $inc, no duplicate inserts).
 */
async function claim(txId, agent_id) {
  try {
    await ProcessedTx.create({_id: txId, state: 'IN_PROGRESS', claimed_at: new Date(), agent_id});
    return {won: true};
  } catch (e) {
    if (e.code !== 11000) throw e;
  }
  for (let i = 0; i < 100; i++) {
    const ex = await ProcessedTx.findById(txId).lean();
    if (!ex) return claim(txId, agent_id); // released after a transient failure
    if (ex.state === 'DONE') return {won: false, result: ex.result};
    if (Date.now() - ex.claimed_at.getTime() > cfg.IN_PROGRESS_STALE_MS) {
      const re = await ProcessedTx.findOneAndUpdate({_id: txId, state: 'IN_PROGRESS', claimed_at: ex.claimed_at}, {$set: {claimed_at: new Date()}});
      if (re) return {won: true, reclaimed: true};
    }
    await sleep(50);
  }
  return {won: false, result: {status: 409, outcome: 'CONFLICT', code: 'IN_FLIGHT', message: 'same client_tx_id still processing; retry'}};
}

async function runIdempotent(op, ctx, handler) {
  const c = await claim(op.client_tx_id, ctx.agent_id);
  if (!c.won) return {...c.result, replayed: true};
  let result;
  try {
    result = await handler();
  } catch (e) {
    if (e instanceof ValidationError) {
      result = {status: 422, outcome: 'VALIDATION_ERROR', code: e.code, message: e.message, retryable: e.retryable};
    } else {
      await ProcessedTx.deleteOne({_id: op.client_tx_id, state: 'IN_PROGRESS'}); // let the client retry
      throw e;
    }
  }
  if (result.retryable) { // e.g. dependency not here yet (out-of-order delivery): do not cache, allow retry
    await ProcessedTx.deleteOne({_id: op.client_tx_id});
    return result;
  }
  await ProcessedTx.updateOne({_id: op.client_tx_id}, {$set: {state: 'DONE', result}});
  return result;
}

// ---------------------------------------------------------------- handlers
async function createApiary(op, ctx) {
  const p = op.payload;
  if (!p.name || typeof p.name !== 'string') throw new ValidationError('name required');
  validateGps(p.lat ?? null, p.lng ?? null);
  const doc = {_id: op.entity_id, name: p.name, agent_id: ctx.agent_id};
  if (typeof p.lat === 'number' && typeof p.lng === 'number') doc.location = {type: 'Point', coordinates: [p.lng, p.lat]};
  await Apiary.updateOne({_id: op.entity_id}, {$setOnInsert: doc}, {upsert: true});
  const a = await Apiary.findById(op.entity_id).lean();
  return ok({version: a.version});
}

async function createHive(op, ctx) {
  const p = op.payload;
  validateHiveFields({label: p.label, queen_status: p.queen_status, frame_count: p.frame_count, brood_score: p.brood_score,
    pest_flags: p.pest_flags, honey_kg: p.honey_kg}, {partial: false});
  if (!(await Apiary.exists({_id: p.apiary_id}))) throw new ValidationError('apiary not found', 'DEPENDENCY_MISSING', true);
  await Hive.updateOne({_id: op.entity_id}, {$setOnInsert: {
    _id: op.entity_id, apiary_id: p.apiary_id, label: p.label, queen_status: p.queen_status, frame_count: p.frame_count,
    brood_score: p.brood_score, pest_flags: p.pest_flags, honey_kg: p.honey_kg, version: 1, agent_id: ctx.agent_id,
  }}, {upsert: true});
  const h = await Hive.findById(op.entity_id).lean();
  return ok({version: h.version});
}

/**
 * Field-level optimistic concurrency.
 *  - field untouched since the client's base_version  -> apply (disjoint edits auto-merge, version +1)
 *  - field changed on server since base_version, different value -> 409 + Conflict doc (both values kept)
 * The write itself is guarded by {version: <read version>} so two racers can never both win.
 */
async function updateHive(op, ctx) {
  const fields = op.payload && op.payload.fields;
  validateHiveFields(fields, {partial: true});
  const base = op.base_version;
  if (!Number.isInteger(base) || base < 1) throw new ValidationError('base_version must be an integer >= 1');
  const at = parseTs(op.client_timestamp);
  if (!at) throw new ValidationError('client_timestamp must be ISO-8601 with explicit timezone');

  for (let attempt = 0; attempt < 5; attempt++) {
    const hive = await Hive.findById(op.entity_id).lean();
    if (!hive) throw new ValidationError('hive not found', 'DEPENDENCY_MISSING', true);
    if (hive.deleted) return reject(op, ctx, 'hive_delete', 'hive was deleted before this edit arrived');
    if ((hive.applied_txs || []).includes(op.client_tx_id)) return ok({version: hive.version}); // crash-recovery safety

    const clash = [], set = {};
    for (const f of Object.keys(fields)) {
      if (same(hive[f], fields[f])) continue;
      const meta = (hive.field_meta || {})[f];
      // A device never conflicts with its own earlier offline edit (it could not have seen the new version yet).
      const own = meta && ctx.device_id && meta.device_id === ctx.device_id && meta.agent_id === ctx.agent_id;
      if (own && at < meta.client_at) continue; // late delivery of an older edit: keep the newer one
      if (!own && (meta ? meta.v : 1) > base) clash.push(f); else set[f] = fields[f];
    }
    if (clash.length) {
      await Conflict.updateOne({_id: op.client_tx_id}, {$setOnInsert: {
        _id: op.client_tx_id, entity: 'hive', entity_id: op.entity_id, status: 'OPEN', client_patch: fields,
        base_version: base, server_version: hive.version, agent_id: ctx.agent_id, client_timestamp: at,
        fields: clash.map(f => ({field: f, server_value: hive[f], client_value: fields[f],
          server_version: hive.field_meta[f].v, server_agent_id: hive.field_meta[f].agent_id, server_at: hive.field_meta[f].at})),
      }}, {upsert: true});
      return conflict(`field conflict on: ${clash.join(', ')}`, {version: hive.version, fields: clash});
    }
    if (!Object.keys(set).length) return ok({version: hive.version});

    const nv = hive.version + 1;
    const $set = {...set, updated_at: new Date()};
    for (const f of Object.keys(set)) $set[`field_meta.${f}`] = {v: nv, agent_id: ctx.agent_id, device_id: ctx.device_id, client_at: at, at: new Date()};
    const upd = await Hive.findOneAndUpdate({_id: op.entity_id, version: hive.version},
      {$set, $inc: {version: 1}, $push: {applied_txs: {$each: [op.client_tx_id], $slice: -200}}}, {returnDocument: 'after'}).lean();
    if (upd) return ok({version: upd.version, merged_fields: Object.keys(set)});
  }
  return conflict('too much contention, retry', {code: 'CONTENTION'});
}

async function createInspection(op, ctx, deps) {
  const p = op.payload;
  validateInspection(p);
  const captured = parseTs(p.captured_at);
  const hive = await Hive.findById(p.hive_id).lean();
  if (!hive) throw new ValidationError('hive not found', 'DEPENDENCY_MISSING', true);
  const mediaIds = p.media_ids || [];
  if (mediaIds.length && (await Media.countDocuments({_id: {$in: mediaIds}})) !== mediaIds.length) {
    throw new ValidationError('referenced media not uploaded yet', 'DEPENDENCY_MISSING', true);
  }
  const flags = [];
  // Hive now lives elsewhere than where this inspection says it was taken -> do not orphan or recount, just flag.
  if (hive.apiary_id !== p.apiary_id) flags.push('MOVED_DURING_SYNC');

  // Idempotent by _id; honey is stored per-inspection (summed by aggregation), never $inc'd onto a counter.
  const res = await Inspection.updateOne({_id: op.entity_id}, {$setOnInsert: {
    _id: op.entity_id, hive_id: p.hive_id, apiary_id: p.apiary_id, agent_id: ctx.agent_id, notes: p.notes,
    queen_status: p.queen_status, frame_count: p.frame_count, brood_score: p.brood_score, pest_flags: p.pest_flags || [],
    honey_kg_harvested: p.honey_kg_harvested ?? 0, lat: p.lat ?? undefined, lng: p.lng ?? undefined,
    gps_accuracy: p.gps_accuracy ?? undefined, captured_at: captured, received_at: ctx.now(), media_ids: mediaIds,
    drone_ref: p.drone_ref || undefined, flags,
  }}, {upsert: true});

  const audit = await auditTelemetry({agent_id: ctx.agent_id, record_type: 'inspection', record_id: op.entity_id,
    client_timestamp: captured, lat: p.lat, lng: p.lng, now: ctx.now()});
  await addFlags('inspection', op.entity_id, flags);
  const insp = await Inspection.findById(op.entity_id).lean();
  const brief = deps && deps.briefFor ? await deps.briefFor(insp) : undefined;
  if (brief) await Inspection.updateOne({_id: op.entity_id}, {$set: {brief}});
  return ok({version: 1, flags: [...new Set([...insp.flags, ...audit])], brief: brief && brief.text_en, upserted: !!res.upsertedCount});
}

/**
 * Moves each hive with a guarded update {_id, apiary_id: source}, so a hive already moved elsewhere
 * is skipped instead of being duplicated. Apiary hive totals are always derived by counting hives,
 * never stored, so a replay cannot inflate them.
 */
async function moveHives(op, ctx) {
  const p = op.payload;
  validateMovement(p);
  if (!(await Apiary.countDocuments({_id: {$in: [p.source_apiary_id, p.target_apiary_id]}}) === 2)) {
    throw new ValidationError('source/target apiary not found', 'DEPENDENCY_MISSING', true);
  }
  const depAt = parseTs(p.dep_at);
  const moved = [], skipped = [];
  for (const hid of p.hive_ids) {
    const upd = await Hive.findOneAndUpdate({_id: hid, apiary_id: p.source_apiary_id, deleted: {$ne: true}}, {
      $set: {apiary_id: p.target_apiary_id, updated_at: new Date(), 'field_meta.apiary_id': {v: 0, agent_id: ctx.agent_id, at: new Date()}},
      $inc: {version: 1}}, {returnDocument: 'after'}).lean();
    (upd ? moved : skipped).push(hid);
  }
  if (!moved.length) {
    await Conflict.updateOne({_id: op.client_tx_id}, {$setOnInsert: {_id: op.client_tx_id, entity: 'movement', entity_id: op.entity_id,
      status: 'OPEN', client_patch: p, base_version: 0, agent_id: ctx.agent_id, client_timestamp: depAt,
      fields: [{field: 'apiary_id', server_value: 'hives not in source apiary', client_value: p.target_apiary_id}]}}, {upsert: true});
    return conflict('none of the hives are in the source apiary any more', {skipped_hive_ids: skipped});
  }
  const flags = [];
  if (p.arrived_count !== p.hive_ids.length) flags.push('COUNT_MISMATCH');
  await Movement.updateOne({_id: op.entity_id}, {$setOnInsert: {
    _id: op.entity_id, agent_id: ctx.agent_id, source_apiary_id: p.source_apiary_id, target_apiary_id: p.target_apiary_id,
    hive_ids: p.hive_ids, moved_hive_ids: moved, skipped_hive_ids: skipped, expected_count: p.hive_ids.length,
    arrived_count: p.arrived_count, dep_lat: p.dep_lat ?? undefined, dep_lng: p.dep_lng ?? undefined, dep_at: depAt,
    arr_lat: p.arr_lat ?? undefined, arr_lng: p.arr_lng ?? undefined, arr_at: p.arr_at ? parseTs(p.arr_at) : undefined,
    transit_notes: p.transit_notes, vehicle: p.vehicle, drone_ref: p.drone_ref || undefined, media_ids: p.media_ids || [], flags, received_at: ctx.now(),
  }}, {upsert: true});
  const audit = await auditTelemetry({agent_id: ctx.agent_id, record_type: 'movement', record_id: op.entity_id,
    client_timestamp: depAt, lat: p.dep_lat, lng: p.dep_lng, now: ctx.now()});
  await addFlags('movement', op.entity_id, flags);
  return ok({moved: moved.length, skipped_hive_ids: skipped, flags: [...flags, ...audit]});
}

/** Record a rejected operation for the admin queue. Only KEEP_SERVER applies to these. */
async function reject(op, ctx, entity, message) {
  await Conflict.updateOne({_id: op.client_tx_id}, {$setOnInsert: {_id: op.client_tx_id, entity, entity_id: op.entity_id, status: 'OPEN',
    client_patch: op.payload || {}, base_version: op.base_version || 0, agent_id: ctx.agent_id,
    client_timestamp: parseTs(op.client_timestamp) || ctx.now(), fields: [{field: 'record', server_value: message, client_value: op.op}]}}, {upsert: true});
  return conflict(message);
}

/** Soft delete, so inspections and the harvest ledger keep their history. Another device's newer edit blocks it. */
async function deleteHive(op, ctx) {
  const hive = await Hive.findById(op.entity_id).lean();
  if (!hive) throw new ValidationError('hive not found', 'DEPENDENCY_MISSING', true);
  if (hive.deleted) return ok({version: hive.version});
  const newer = Object.values(hive.field_meta || {}).some(m => m.v > op.base_version && !(m.device_id === ctx.device_id && m.agent_id === ctx.agent_id));
  if (newer) return reject(op, ctx, 'hive_delete', 'hive was edited elsewhere after this delete was made');
  const upd = await Hive.findOneAndUpdate({_id: op.entity_id, version: hive.version}, {$set: {deleted: true, updated_at: new Date()}, $inc: {version: 1}}, {returnDocument: 'after'}).lean();
  return upd ? ok({version: upd.version}) : reject(op, ctx, 'hive_delete', 'hive changed while being deleted');
}

async function deleteApiary(op, ctx) {
  if (!(await Apiary.exists({_id: op.entity_id}))) throw new ValidationError('apiary not found', 'DEPENDENCY_MISSING', true);
  if (await Hive.exists({apiary_id: op.entity_id, deleted: {$ne: true}})) return reject(op, ctx, 'apiary_delete', 'apiary still has hives');
  await Apiary.updateOne({_id: op.entity_id}, {$set: {deleted: true}});
  return ok();
}

/**
 * Apiary rename and inspection edit/delete. Only the author may change the record, and an edit made
 * before the one already applied (late delivery) is ignored. Anyone else is queued for the admin.
 */
async function editRecord(op, ctx, Model, entity, change) {
  const at = parseTs(op.client_timestamp);
  if (!at) throw new ValidationError('client_timestamp must be ISO-8601 with explicit timezone');
  const doc = await Model.findById(op.entity_id).lean();
  if (!doc) throw new ValidationError(`${entity} not found`, 'DEPENDENCY_MISSING', true);
  if (doc.agent_id !== ctx.agent_id) return reject(op, ctx, `${entity}_edit`, `only ${doc.agent_id} can change this ${entity}`);
  if (doc.deleted) return op.op === 'DELETE' ? ok() : reject(op, ctx, `${entity}_edit`, `${entity} was already deleted`);
  if (doc.edited_at && at < doc.edited_at) return ok({stale: true});
  await Model.updateOne({_id: op.entity_id}, {$set: {...change, edited_at: at}, $inc: {version: 1}});
  return ok({version: (doc.version || 1) + 1});
}

async function updateApiary(op, ctx) {
  const name = op.payload && op.payload.name;
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('name required');
  return editRecord(op, ctx, Apiary, 'apiary', {name: name.trim()});
}

async function updateInspection(op, ctx, deps) {
  const fields = op.payload && op.payload.fields;
  validateInspectionEdit(fields);
  const res = await editRecord(op, ctx, Inspection, 'inspection', fields);
  if (res.status !== 200 || res.stale || !(deps && deps.briefFor)) return res;
  const brief = await deps.briefFor(await Inspection.findById(op.entity_id).lean()); // the old brief is now wrong
  if (!brief) return res;
  await Inspection.updateOne({_id: op.entity_id}, {$set: {brief}});
  return {...res, brief: brief.text_en};
}

// ---------------------------------------------------------------- dispatcher
function dispatch(op, ctx, deps) {
  const key = `${op.op}:${op.entity}`;
  switch (key) {
    case 'CREATE:apiary': return createApiary(op, ctx);
    case 'CREATE:hive': return createHive(op, ctx);
    case 'UPDATE:hive': return updateHive(op, ctx);
    case 'DELETE:hive': return deleteHive(op, ctx);
    case 'DELETE:apiary': return deleteApiary(op, ctx);
    case 'UPDATE:apiary': return updateApiary(op, ctx);
    case 'UPDATE:inspection': return updateInspection(op, ctx, deps);
    case 'DELETE:inspection': return editRecord(op, ctx, Inspection, 'inspection', {deleted: true});
    case 'CREATE:inspection': return createInspection(op, ctx, deps);
    case 'MOVE_HIVES:movement': return moveHives(op, ctx);
    default: throw new ValidationError(`unsupported operation ${key}`);
  }
}

function shapeError(op) {
  if (!op || typeof op !== 'object') return 'operation must be an object';
  if (typeof op.client_tx_id !== 'string' || op.client_tx_id.length < 8) return 'client_tx_id required';
  if (!['CREATE', 'UPDATE', 'DELETE', 'MOVE_HIVES'].includes(op.op)) return 'op must be CREATE | UPDATE | DELETE | MOVE_HIVES';
  if (!op.entity || !op.entity_id) return 'entity and entity_id required';
  return null;
}

/**
 * Batch processing with BOUNDED concurrency and per-item isolation (one failure never aborts the rest).
 * Dependencies are kept sane: creates -> per-hive ordered updates/inspections, split at each movement.
 */
async function processBatch(body, deps = {}) {
  const ops = body.operations;
  const ctx = {agent_id: body.agent_id || 'unknown', device_id: body.device_id, now: () => new Date()};
  const results = new Array(ops.length);
  const idx = ops.map((o, i) => i);

  const run = async i => {
    const op = ops[i];
    const bad = shapeError(op);
    if (bad) { results[i] = {client_tx_id: op && op.client_tx_id, status: 422, outcome: 'VALIDATION_ERROR', message: bad}; return; }
    try {
      results[i] = {client_tx_id: op.client_tx_id, ...(await runIdempotent(op, ctx, () => dispatch(op, ctx, deps)))};
    } catch (e) {
      results[i] = {client_tx_id: op.client_tx_id, status: 500, outcome: 'ERROR', message: 'internal error, safe to retry'};
    }
  };
  // A movement is a barrier: work recorded before it runs first, work recorded after it runs after, so an
  // inspection taken at the destination is not mistaken for MOVED_DURING_SYNC.
  // deleting an apiary is a barrier too: its hive deletes must land first
  const isMove = i => ops[i] && (ops[i].op === 'MOVE_HIVES' || (ops[i].op === 'DELETE' && ops[i].entity === 'apiary'));
  const isCreate = (i, entity) => ops[i] && ops[i].op === 'CREATE' && ops[i].entity === entity;
  async function runSegment(seg) {
    // apiaries first, then hives (hives depend on apiaries)
    await mapLimit(seg.filter(i => isCreate(i, 'apiary')), cfg.SYNC_CONCURRENCY, run);
    await mapLimit(seg.filter(i => isCreate(i, 'hive')), cfg.SYNC_CONCURRENCY, run);
    // the rest grouped by hive so edits to one hive stay in client order; groups run concurrently (bounded)
    const groups = new Map();
    for (const i of seg.filter(i => !isCreate(i, 'apiary') && !isCreate(i, 'hive'))) {
      const o = ops[i];
      const k = o && o.entity === 'inspection' && o.payload && o.payload.hive_id ? `h:${o.payload.hive_id}`
        : o && o.entity === 'hive' ? `h:${o.entity_id}` : `${o && o.entity}:${o && o.entity_id}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    }
    await mapLimit([...groups.values()], cfg.SYNC_CONCURRENCY, async g => { for (const i of g) await run(i); });
  }
  let segment = [];
  for (const i of idx) {
    if (!isMove(i)) { segment.push(i); continue; }
    await runSegment(segment);
    segment = [];
    await run(i);
  }
  await runSegment(segment);
  return results;
}

module.exports = {processBatch};
