const cfg = require('../config');
const {Apiary, Hive, Inspection, Movement, ProcessedTx, Conflict, Media} = require('../models');
const {parseTs, mapLimit} = require('./geo');
const {ValidationError, validateHiveFields, validateInspection, validateMovement} = require('./validate');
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
    if ((hive.applied_txs || []).includes(op.client_tx_id)) return ok({version: hive.version}); // crash-recovery safety

    const clash = [], set = {};
    for (const f of Object.keys(fields)) {
      if (same(hive[f], fields[f])) continue;
      const meta = (hive.field_meta || {})[f];
      if ((meta ? meta.v : 1) > base) clash.push(f); else set[f] = fields[f];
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
    for (const f of Object.keys(set)) $set[`field_meta.${f}`] = {v: nv, agent_id: ctx.agent_id, at: new Date()};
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
    const upd = await Hive.findOneAndUpdate({_id: hid, apiary_id: p.source_apiary_id}, {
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
    transit_notes: p.transit_notes, vehicle: p.vehicle, media_ids: p.media_ids || [], flags, received_at: ctx.now(),
  }}, {upsert: true});
  const audit = await auditTelemetry({agent_id: ctx.agent_id, record_type: 'movement', record_id: op.entity_id,
    client_timestamp: depAt, lat: p.dep_lat, lng: p.dep_lng, now: ctx.now()});
  await addFlags('movement', op.entity_id, flags);
  return ok({moved: moved.length, skipped_hive_ids: skipped, flags: [...flags, ...audit]});
}

// ---------------------------------------------------------------- dispatcher
function dispatch(op, ctx, deps) {
  const key = `${op.op}:${op.entity}`;
  switch (key) {
    case 'CREATE:apiary': return createApiary(op, ctx);
    case 'CREATE:hive': return createHive(op, ctx);
    case 'UPDATE:hive': return updateHive(op, ctx);
    case 'CREATE:inspection': return createInspection(op, ctx, deps);
    case 'MOVE_HIVES:movement': return moveHives(op, ctx);
    default: throw new ValidationError(`unsupported operation ${key}`);
  }
}

function shapeError(op) {
  if (!op || typeof op !== 'object') return 'operation must be an object';
  if (typeof op.client_tx_id !== 'string' || op.client_tx_id.length < 8) return 'client_tx_id required';
  if (!['CREATE', 'UPDATE', 'MOVE_HIVES'].includes(op.op)) return 'op must be CREATE | UPDATE | MOVE_HIVES';
  if (!op.entity || !op.entity_id) return 'entity and entity_id required';
  return null;
}

/**
 * Batch processing with BOUNDED concurrency and per-item isolation (one failure never aborts the rest).
 * Waves keep dependencies sane: creates -> per-hive ordered updates/inspections -> moves.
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
  const wave = o => (o && o.op === 'MOVE_HIVES' ? 3 : o && o.op === 'CREATE' && ['apiary', 'hive'].includes(o.entity) ? 1 : 2);
  const w1 = idx.filter(i => wave(ops[i]) === 1), w2 = idx.filter(i => wave(ops[i]) === 2), w3 = idx.filter(i => wave(ops[i]) === 3);

  // wave 1: apiaries first, then hives (hives depend on apiaries)
  await mapLimit(w1.filter(i => ops[i] && ops[i].entity === 'apiary'), cfg.SYNC_CONCURRENCY, run);
  await mapLimit(w1.filter(i => ops[i] && ops[i].entity !== 'apiary'), cfg.SYNC_CONCURRENCY, run);
  // wave 2: group by hive so edits to one hive stay in client order; groups run concurrently (bounded)
  const groups = new Map();
  for (const i of w2) {
    const o = ops[i];
    const k = o && o.entity === 'inspection' && o.payload ? `h:${o.payload.hive_id}` : `${o && o.entity}:${o && o.entity_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  await mapLimit([...groups.values()], cfg.SYNC_CONCURRENCY, async g => { for (const i of g) await run(i); });
  // wave 3: movements, in client order
  for (const i of w3) await run(i);
  return results;
}

module.exports = {processBatch};
