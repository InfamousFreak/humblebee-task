import {getDb} from './index';
import {newId, nowIso} from '../utils/id';
import type {Apiary, Hive, Inspection, Movement, MediaItem, OutboxRow, DroneRef, SyncState} from './types';

type Tx = {execute: (q: string, p?: any[]) => Promise<any>};
const J = (v: unknown) => JSON.stringify(v ?? null);
const parse = <T,>(s: any, d: T): T => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

async function enqueue(tx: Tx, o: {op: OutboxRow['op']; entity: string; entity_id: string; base_version: number;
  payload: unknown; lat?: number | null; lng?: number | null}) {
  const seqRes = await tx.execute('SELECT COALESCE(MAX(seq),0)+1 AS n FROM sync_outbox');
  await tx.execute(
    `INSERT INTO sync_outbox(client_tx_id,op,entity,entity_id,base_version,payload,client_timestamp,lat,lng,seq)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [newId(), o.op, o.entity, o.entity_id, o.base_version, J(o.payload), nowIso(), o.lat ?? null, o.lng ?? null,
      seqRes.rows[0].n],
  );
}

// ---------- Apiaries ----------
export async function createApiary(name: string, lat: number | null, lng: number | null): Promise<Apiary> {
  const a: Apiary = {id: newId(), name, lat, lng, version: 1, updated_at: nowIso()};
  await getDb().transaction(async tx => {
    await tx.execute('INSERT INTO apiaries(id,name,lat,lng,version,updated_at) VALUES(?,?,?,?,?,?)',
      [a.id, a.name, lat, lng, 1, a.updated_at]);
    await enqueue(tx, {op: 'CREATE', entity: 'apiary', entity_id: a.id, base_version: 0, payload: a, lat, lng});
  });
  return a;
}
export async function listApiaries(): Promise<(Apiary & {hive_count: number})[]> {
  const r = await getDb().execute(
    `SELECT a.*, (SELECT COUNT(*) FROM hives h WHERE h.apiary_id=a.id AND h.deleted=0) AS hive_count
     FROM apiaries a WHERE a.deleted=0 ORDER BY a.name`);
  return r.rows as any;
}

export async function renameApiary(id: string, name: string): Promise<void> {
  await getDb().transaction(async tx => {
    await tx.execute('UPDATE apiaries SET name=?, updated_at=? WHERE id=?', [name, nowIso(), id]);
    await enqueue(tx, {op: 'UPDATE', entity: 'apiary', entity_id: id, base_version: 0, payload: {name}});
  });
}

// ---------- Hives ----------
const rowToHive = (r: any): Hive => ({...r, pest_flags: parse<string[]>(r.pest_flags, [])});
export async function listHives(apiaryId: string): Promise<Hive[]> {
  const r = await getDb().execute('SELECT * FROM hives WHERE apiary_id=? AND deleted=0 ORDER BY label', [apiaryId]);
  return r.rows.map(rowToHive);
}
export async function getHive(id: string): Promise<Hive | null> {
  const r = await getDb().execute('SELECT * FROM hives WHERE id=?', [id]);
  return r.rows[0] ? rowToHive(r.rows[0]) : null;
}
export type HiveFields = Pick<Hive, 'label' | 'queen_status' | 'frame_count' | 'brood_score' | 'pest_flags' | 'honey_kg'>;

export async function createHive(apiaryId: string, f: HiveFields): Promise<Hive> {
  const h: Hive = {id: newId(), apiary_id: apiaryId, ...f, version: 1, updated_at: nowIso()};
  await getDb().transaction(async tx => {
    await tx.execute(
      `INSERT INTO hives(id,apiary_id,label,queen_status,frame_count,brood_score,pest_flags,honey_kg,version,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [h.id, apiaryId, f.label, f.queen_status, f.frame_count, f.brood_score, J(f.pest_flags), f.honey_kg, 1, h.updated_at]);
    await enqueue(tx, {op: 'CREATE', entity: 'hive', entity_id: h.id, base_version: 0, payload: h});
  });
  return h;
}

/** Sends only the CHANGED fields so the server can auto-merge disjoint edits. */
export async function updateHive(id: string, patch: Partial<HiveFields>): Promise<void> {
  const cur = await getHive(id);
  if (!cur) throw new Error('hive not found');
  const changed: Record<string, unknown> = {};
  (Object.keys(patch) as (keyof HiveFields)[]).forEach(k => {
    if (JSON.stringify(patch[k]) !== JSON.stringify(cur[k])) changed[k] = patch[k];
  });
  if (!Object.keys(changed).length) return;
  const next = {...cur, ...changed} as Hive;
  await getDb().transaction(async tx => {
    // Local version is NOT bumped: server owns version. base_version = version we last saw.
    await tx.execute(
      `UPDATE hives SET label=?,queen_status=?,frame_count=?,brood_score=?,pest_flags=?,honey_kg=?,updated_at=? WHERE id=?`,
      [next.label, next.queen_status, next.frame_count, next.brood_score, J(next.pest_flags), next.honey_kg, nowIso(), id]);
    await enqueue(tx, {op: 'UPDATE', entity: 'hive', entity_id: id, base_version: cur.version, payload: {fields: changed}});
  });
}

/** Soft delete: the hive disappears from lists; its inspections stay for the harvest record. */
export async function deleteHive(id: string): Promise<void> {
  const cur = await getHive(id);
  if (!cur) throw new Error('hive not found');
  await getDb().transaction(async tx => {
    await tx.execute('UPDATE hives SET deleted=1, updated_at=? WHERE id=?', [nowIso(), id]);
    await enqueue(tx, {op: 'DELETE', entity: 'hive', entity_id: id, base_version: cur.version, payload: {}});
  });
}

export async function deleteApiary(id: string): Promise<void> {
  if ((await listHives(id)).length) throw new Error('Delete or move its hives first');
  await getDb().transaction(async tx => {
    await tx.execute('UPDATE apiaries SET deleted=1, updated_at=? WHERE id=?', [nowIso(), id]);
    await enqueue(tx, {op: 'DELETE', entity: 'apiary', entity_id: id, base_version: 0, payload: {}});
  });
}

// ---------- Inspections ----------
const rowToInsp = (r: any): Inspection => ({...r, pest_flags: parse(r.pest_flags, []), drone_ref: parse(r.drone_ref, null)});
export async function saveInspection(i: Omit<Inspection, 'id' | 'sync_state' | 'brief_server'>, media: Omit<MediaItem,
  'parent_type' | 'parent_id' | 'sync_state' | 'remote_url' | 'attempts' | 'last_error'>[]): Promise<Inspection> {
  const id = newId();
  const full: Inspection = {...i, id, sync_state: 'PENDING', brief_server: null};
  await getDb().transaction(async tx => {
    await tx.execute(
      `INSERT INTO inspections(id,hive_id,apiary_id,notes,queen_status,frame_count,brood_score,pest_flags,
        honey_kg_harvested,lat,lng,gps_accuracy,captured_at,drone_ref,summary_local,sync_state,base_version)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, i.hive_id, i.apiary_id, i.notes, i.queen_status, i.frame_count, i.brood_score, J(i.pest_flags),
        i.honey_kg_harvested, i.lat, i.lng, i.gps_accuracy, i.captured_at, J(i.drone_ref), i.summary_local, 'PENDING',
        i.base_version]);
    for (const m of media) {
      await tx.execute('INSERT INTO media(id,parent_type,parent_id,local_path,mime,size) VALUES(?,?,?,?,?,?)',
        [m.id, 'inspection', id, m.local_path, m.mime, m.size]);
    }
    await enqueue(tx, {op: 'CREATE', entity: 'inspection', entity_id: id, base_version: i.base_version,
      payload: {...full, media_ids: media.map(m => m.id)}, lat: i.lat, lng: i.lng});
  });
  return full;
}
export async function listInspections(hiveId: string): Promise<Inspection[]> {
  const r = await getDb().execute('SELECT * FROM inspections WHERE hive_id=? AND deleted=0 ORDER BY captured_at DESC', [hiveId]);
  return r.rows.map(rowToInsp);
}

export async function getInspection(id: string): Promise<Inspection | null> {
  const r = await getDb().execute('SELECT * FROM inspections WHERE id=?', [id]);
  return r.rows[0] ? rowToInsp(r.rows[0]) : null;
}

export type InspectionFields = Pick<Inspection, 'notes' | 'queen_status' | 'frame_count' | 'brood_score' | 'pest_flags' |
  'honey_kg_harvested' | 'drone_ref'>;

/** Capture time, GPS and photos are evidence, so only the observations can be edited. */
export async function updateInspection(id: string, f: InspectionFields, summary: string): Promise<void> {
  const cur = await getInspection(id);
  if (!cur) throw new Error('inspection not found');
  await getDb().transaction(async tx => {
    await tx.execute(
      `UPDATE inspections SET notes=?,queen_status=?,frame_count=?,brood_score=?,pest_flags=?,honey_kg_harvested=?,
        drone_ref=?,summary_local=?,brief_server=NULL,sync_state='PENDING' WHERE id=?`,
      [f.notes, f.queen_status, f.frame_count, f.brood_score, J(f.pest_flags), f.honey_kg_harvested, J(f.drone_ref), summary, id]);
    await enqueue(tx, {op: 'UPDATE', entity: 'inspection', entity_id: id, base_version: 0, payload: {hive_id: cur.hive_id, fields: f}});
  });
}

export async function deleteInspection(id: string): Promise<void> {
  const cur = await getInspection(id);
  if (!cur) throw new Error('inspection not found');
  await getDb().transaction(async tx => {
    await tx.execute('UPDATE inspections SET deleted=1 WHERE id=?', [id]);
    await enqueue(tx, {op: 'DELETE', entity: 'inspection', entity_id: id, base_version: 0, payload: {hive_id: cur.hive_id}});
  });
}

// ---------- Movements ----------
export async function saveMovement(m: Omit<Movement, 'id' | 'sync_state'>, media: {id: string; local_path: string;
  mime: string; size: number}[]): Promise<Movement> {
  const id = newId();
  const full: Movement = {...m, id, sync_state: 'PENDING'};
  await getDb().transaction(async tx => {
    await tx.execute(
      `INSERT INTO hive_movements(id,source_apiary_id,target_apiary_id,hive_ids,expected_count,arrived_count,
        dep_lat,dep_lng,dep_at,arr_lat,arr_lng,arr_at,transit_notes,vehicle,drone_ref,sync_state)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, m.source_apiary_id, m.target_apiary_id, J(m.hive_ids), m.expected_count, m.arrived_count, m.dep_lat, m.dep_lng,
        m.dep_at, m.arr_lat, m.arr_lng, m.arr_at, m.transit_notes, m.vehicle, J(m.drone_ref), 'PENDING']);
    // Local move: re-home hives immediately so the UI reflects reality offline.
    for (const hid of m.hive_ids) {
      await tx.execute('UPDATE hives SET apiary_id=?, updated_at=? WHERE id=?', [m.target_apiary_id, nowIso(), hid]);
    }
    for (const x of media) {
      await tx.execute('INSERT INTO media(id,parent_type,parent_id,local_path,mime,size) VALUES(?,?,?,?,?,?)',
        [x.id, 'movement', id, x.local_path, x.mime, x.size]);
    }
    await enqueue(tx, {op: 'MOVE_HIVES', entity: 'movement', entity_id: id, base_version: 0,
      payload: {...full, media_ids: media.map(x => x.id)}, lat: m.dep_lat, lng: m.dep_lng});
  });
  return full;
}
export async function listMovements(): Promise<Movement[]> {
  const r = await getDb().execute('SELECT * FROM hive_movements ORDER BY dep_at DESC');
  return r.rows.map((x: any) => ({...x, hive_ids: parse(x.hive_ids, []), drone_ref: parse(x.drone_ref, null)}));
}

// ---------- Media ----------
export async function mediaFor(parentType: string, parentId: string): Promise<MediaItem[]> {
  const r = await getDb().execute('SELECT * FROM media WHERE parent_type=? AND parent_id=? ORDER BY rowid', [parentType, parentId]);
  return r.rows as any;
}
export async function setMedia(id: string, s: SyncState, extra: {remote_url?: string; error?: string} = {}) {
  await getDb().execute(
    `UPDATE media SET sync_state=?, remote_url=COALESCE(?,remote_url), last_error=?,
       attempts=attempts+CASE WHEN ?='UPLOADING_MEDIA' THEN 1 ELSE 0 END WHERE id=?`,
    [s, extra.remote_url ?? null, extra.error ?? null, s, id]);
}

// ---------- Outbox ----------
const rowToOutbox = (r: any): OutboxRow => ({...r, payload: parse(r.payload, {})});
export async function pendingOutbox(limit: number, maxAttempts = 8): Promise<OutboxRow[]> {
  const r = await getDb().execute(
    `SELECT * FROM sync_outbox WHERE sync_state IN ('PENDING','UPLOADING_MEDIA','FAILED') AND attempts < ?
     ORDER BY seq LIMIT ?`, [maxAttempts, limit]);
  return r.rows.map(rowToOutbox);
}
export async function outboxCounts(): Promise<Record<string, number>> {
  const r = await getDb().execute('SELECT sync_state s, COUNT(*) n FROM sync_outbox GROUP BY sync_state');
  const o: Record<string, number> = {};
  r.rows.forEach((x: any) => (o[x.s] = x.n));
  return o;
}
export async function setOutbox(txId: string, s: SyncState, err?: string | null, result?: unknown) {
  await getDb().execute(
    `UPDATE sync_outbox SET sync_state=?, last_error=?, server_result=COALESCE(?,server_result),
       attempts=attempts+CASE WHEN ?='FAILED' THEN 1 ELSE 0 END WHERE client_tx_id=?`,
    [s, err ?? null, result ? J(result) : null, s, txId]);
}
export async function setEntitySync(entity: string, id: string, s: SyncState) {
  const t = entity === 'inspection' ? 'inspections' : entity === 'movement' ? 'hive_movements' : null;
  if (t) await getDb().execute(`UPDATE ${t} SET sync_state=? WHERE id=?`, [s, id]);
}
export async function applyServerResult(entity: string, id: string, version: number | undefined, brief?: string) {
  if (entity === 'hive' && version) await getDb().execute('UPDATE hives SET version=? WHERE id=?', [version, id]);
  if (entity === 'apiary' && version) await getDb().execute('UPDATE apiaries SET version=? WHERE id=?', [version, id]);
  if (entity === 'inspection' && brief) await getDb().execute('UPDATE inspections SET brief_server=? WHERE id=?', [brief, id]);
}
export async function parkPermanent(txId: string, maxAttempts: number) {
  await getDb().execute('UPDATE sync_outbox SET attempts=? WHERE client_tx_id=?', [maxAttempts, txId]);
}
export async function listOutbox(): Promise<OutboxRow[]> {
  const r = await getDb().execute('SELECT * FROM sync_outbox ORDER BY seq DESC LIMIT 100');
  return r.rows.map(rowToOutbox);
}
export async function resetFailed() {
  await getDb().execute(`UPDATE sync_outbox SET sync_state='PENDING', attempts=0 WHERE sync_state='FAILED'`);
}
export type {DroneRef};
