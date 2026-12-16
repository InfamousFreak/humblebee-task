import RNFS from 'react-native-fs';
import {CONFIG} from '../config';
import * as repo from '../db/repo';
import {newId} from '../utils/id';
import type {OutboxRow} from '../db/types';

let running: Promise<SyncReport> | null = null;
export interface SyncReport {synced: number; conflicts: number; failed: number; skipped: number; offline?: boolean}

async function fetchT(url: string, init: RequestInit, ms = 20000): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, {...init, signal: ctl.signal}); } finally { clearTimeout(t); }
}

/**
 * Upload ONLY media that is not already SYNCED. Photo #1 stays SYNCED after a mid-batch drop,
 * so a retry resumes at photo #2. The server also dedupes by media id (PUT is idempotent).
 */
async function uploadMedia(parentType: string, parentId: string): Promise<boolean> {
  const items = await repo.mediaFor(parentType, parentId);
  for (const m of items) {
    if (m.sync_state === 'SYNCED') continue;
    await repo.setMedia(m.id, 'UPLOADING_MEDIA');
    try {
      if (!(await RNFS.exists(m.local_path))) throw new Error('file missing');
      const form = new FormData();
      form.append('file', {uri: `file://${m.local_path}`, name: `${m.id}.jpg`, type: m.mime} as any);
      form.append('parent_type', parentType);
      form.append('parent_id', parentId);
      const r = await fetchT(`${CONFIG.API_BASE_URL}/api/media/${m.id}`, {
        method: 'PUT', body: form, headers: {'X-Agent-Id': CONFIG.AGENT_ID}}, 60000);
      if (!r.ok) throw new Error(`upload ${r.status}`);
      const j = await r.json();
      await repo.setMedia(m.id, 'SYNCED', {remote_url: j.url});
    } catch (e: any) {
      await repo.setMedia(m.id, 'FAILED', {error: String(e?.message ?? e)});
      return false; // stop this parent; later photos stay PENDING for the next run
    }
  }
  return true;
}

/** Stable per-install id: the server uses it to tell this phone's own edits from another phone's. */
async function deviceId(): Promise<string> {
  const path = `${RNFS.DocumentDirectoryPath}/device_id`;
  if (await RNFS.exists(path)) return RNFS.readFile(path, 'utf8');
  const id = newId();
  await RNFS.writeFile(path, id, 'utf8');
  return id;
}

function toWire(o: OutboxRow) {
  return {client_tx_id: o.client_tx_id, op: o.op, entity: o.entity, entity_id: o.entity_id,
    base_version: o.base_version, payload: o.payload, client_timestamp: o.client_timestamp,
    gps: o.lat != null && o.lng != null ? {lat: o.lat, lng: o.lng} : undefined};
}

async function runOnce(): Promise<SyncReport> {
  const rep: SyncReport = {synced: 0, conflicts: 0, failed: 0, skipped: 0};
  for (;;) {
    const rows = await repo.pendingOutbox(CONFIG.BATCH_SIZE);
    if (!rows.length) return rep;

    // 1) media first, per record
    const ready: OutboxRow[] = [];
    for (const o of rows) {
      // photos travel with the record's creation only; later edits and deletes never re-upload
      if (o.op === 'MOVE_HIVES' || (o.op === 'CREATE' && o.entity === 'inspection')) {
        await repo.setOutbox(o.client_tx_id, 'UPLOADING_MEDIA');
        await repo.setEntitySync(o.entity, o.entity_id, 'UPLOADING_MEDIA');
        const ok = await uploadMedia(o.entity, o.entity_id);
        if (!ok) {
          await repo.setOutbox(o.client_tx_id, 'FAILED', 'media upload failed');
          await repo.setEntitySync(o.entity, o.entity_id, 'FAILED');
          rep.failed++;
          continue;
        }
      }
      ready.push(o);
    }
    if (!ready.length) return rep; // nothing sendable; avoid hot loop

    // 2) one idempotent batch request
    let results: any[];
    try {
      const r = await fetchT(`${CONFIG.API_BASE_URL}/api/sync/batch`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({device_id: await deviceId(), agent_id: CONFIG.AGENT_ID, operations: ready.map(toWire)}),
      });
      if (!r.ok) throw new Error(`batch ${r.status}`);
      results = (await r.json()).results;
    } catch (e: any) {
      // Timeout / network drop: leave PENDING. Same client_tx_ids are replayed safely (server idempotent).
      for (const o of ready) {
        // stays PENDING: being offline must never use up an item's retry attempts
        await repo.setOutbox(o.client_tx_id, 'PENDING', String(e?.message ?? e));
        await repo.setEntitySync(o.entity, o.entity_id, 'PENDING');
      }
      rep.offline = true;
      rep.failed += ready.length;
      return rep;
    }

    // 3) per-item outcomes; one bad item never affects the others
    const byId = new Map(results.map(x => [x.client_tx_id, x]));
    for (const o of ready) {
      const res = byId.get(o.client_tx_id);
      if (!res) { await repo.setOutbox(o.client_tx_id, 'FAILED', 'no result'); rep.failed++; continue; }
      if (res.status === 200) {
        await repo.setOutbox(o.client_tx_id, 'SYNCED', null, res);
        await repo.setEntitySync(o.entity, o.entity_id, 'SYNCED');
        await repo.applyServerResult(o.entity, o.entity_id, res.version, res.brief);
        rep.synced++;
      } else if (res.status === 409) {
        await repo.setOutbox(o.client_tx_id, 'CONFLICT', res.message ?? 'conflict', res);
        await repo.setEntitySync(o.entity, o.entity_id, 'CONFLICT');
        rep.conflicts++;
      } else {
        // 422: park as FAILED, unless the server says a dependency has simply not arrived yet
        await repo.setOutbox(o.client_tx_id, 'FAILED', res.message ?? 'validation error', res);
        await repo.setEntitySync(o.entity, o.entity_id, 'FAILED');
        rep.failed++;
        if (!res.retryable) await repo.parkPermanent(o.client_tx_id, CONFIG.MAX_ATTEMPTS);
      }
    }
  }
}

/** Single-flight: concurrent triggers (netinfo + foreground + background task) share one run. */
export function syncNow(): Promise<SyncReport> {
  if (!running) running = runOnce().finally(() => { running = null; });
  return running;
}
