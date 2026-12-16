// Loads clearly-labelled DEMO data through the public API, so conflicts, flags and briefs are
// produced by the real sync engine rather than inserted by hand. Run with the API already up.
const crypto = require('crypto');
const API = process.env.API_URL || 'http://localhost:4000';
const id = () => crypto.randomUUID();
const ago = h => new Date(Date.now() - h * 3600e3).toISOString();

async function post(url, body) {
  const r = await fetch(API + url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  if (!r.ok) throw new Error(`${url} -> ${r.status} ${await r.text()}`);
  return r.json();
}
const op = (o, entity, entity_id, payload, base_version = 0, at = ago(0)) => ({client_tx_id: id(), op: o, entity, entity_id, base_version, payload, client_timestamp: at});
const sync = (agent_id, operations) => post('/api/sync/batch', {agent_id, device_id: `demo-${agent_id}`, operations});
const box = (lng, lat, d) => ({type: 'Polygon', coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]]});

(async () => {
  const north = id(), south = id();
  const hives = Array.from({length: 6}, () => id());
  const hive = (apiary_id, n) => ({apiary_id, label: `Demo Hive #${n}`, queen_status: 'PRESENT', frame_count: 8, brood_score: 6, pest_flags: [], honey_kg: 0});
  await sync('asha', [
    op('CREATE', 'apiary', north, {name: 'Demo: North mustard yard', lat: 28.612, lng: 77.208}),
    op('CREATE', 'apiary', south, {name: 'Demo: South orchard yard', lat: 28.548, lng: 77.262}),
    ...hives.map((h, i) => op('CREATE', 'hive', h, hive(north, i + 1))),
  ]);

  await post('/api/satellite/ingest', {
    polygons: [{id: 'demo-mustard', crop: 'mustard', geometry: box(77.222, 28.62, 0.007)}, {id: 'demo-orchard', crop: 'guava', geometry: box(77.27, 28.54, 0.006)}],
    observations: [
      {id: 'demo-s2-old', polygon_id: 'demo-mustard', sensor: 'S2', acquired_at: ago(24 * 8), ndvi: 0.48, ndwi: 0.08},
      {id: 'demo-s2-new', polygon_id: 'demo-mustard', sensor: 'S2', acquired_at: ago(48), ndvi: 0.71, ndwi: 0.19},
      {id: 'demo-s1-stale', polygon_id: 'demo-orchard', sensor: 'S1', acquired_at: ago(24 * 23), vv_db: -11.2, vh_db: -17.4},
    ],
  });
  await post('/api/drone/ingest', {id: 'demo-drone-1', captured_at: ago(30), altitude_m: 90, gsd_cm: 2.4, bbox: box(77.214, 28.616, 0.009)});

  const insp = (h, apiary, hours, lat, lng, extra = {}) => op('CREATE', 'inspection', id(), {hive_id: h, apiary_id: apiary, captured_at: ago(hours),
    queen_status: 'PRESENT', frame_count: 8, brood_score: 7, pest_flags: [], honey_kg_harvested: 0, lat, lng, ...extra}, 1, ago(hours));

  await sync('asha', [insp(hives[0], north, 30, 28.612, 77.208, {honey_kg_harvested: 6.5}), insp(hives[1], north, 29.7, 28.6121, 77.2081, {honey_kg_harvested: 4.2, pest_flags: ['VARROA']})]);
  // Impossible travel: ~110 km in 8 minutes.
  await sync('ravi', [insp(hives[2], north, 20, 28.612, 77.208, {honey_kg_harvested: 3}), insp(hives[3], north, 20 - 8 / 60, 29.6, 77.208, {honey_kg_harvested: 5})]);

  // Same-field conflict on hive #1, and a disjoint edit that auto-merges on hive #2.
  await sync('asha', [op('UPDATE', 'hive', hives[0], {fields: {honey_kg: 12}}, 1), op('UPDATE', 'hive', hives[1], {fields: {queen_status: 'VIRGIN'}}, 1)]);
  await sync('ravi', [op('UPDATE', 'hive', hives[0], {fields: {honey_kg: 9.5, brood_score: 8}}, 1), op('UPDATE', 'hive', hives[1], {fields: {honey_kg: 3}}, 1)]);

  // Movement with a count mismatch, then a late inspection from the old apiary.
  await sync('meera', [op('MOVE_HIVES', 'movement', id(), {source_apiary_id: north, target_apiary_id: south, hive_ids: [hives[4], hives[5]], arrived_count: 1,
    dep_at: ago(6), arr_at: ago(5), dep_lat: 28.612, dep_lng: 77.208, arr_lat: 28.548, arr_lng: 77.262, vehicle: 'Demo pickup'})]);
  await sync('ravi', [insp(hives[4], north, 7, 28.612, 77.208, {honey_kg_harvested: 2})]);
  console.log('Demo data loaded.');
})().catch(e => { console.error(e.message); process.exit(1); });
