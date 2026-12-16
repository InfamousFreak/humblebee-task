const h = require('./helpers');
const {Hive, Inspection, Movement} = require('../src/models');
let api;
beforeAll(async () => { api = await h.start(); });
afterAll(h.stop);
beforeEach(h.reset);

test('(c) one invalid item never aborts valid items in the same batch', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const good1 = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {honey_kg_harvested: 2}), 1);
  const bad = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {brood_score: 99}), 1);       // 422
  const badTime = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {captured_at: '2026-06-01T10:00:00'}), 1); // no tz -> 422
  const good2 = h.op('UPDATE', 'hive', id, {fields: {frame_count: 10}}, 1);
  const malformed = {nonsense: true};
  const r = await h.batch(api, 'agent-1', [good1, bad, badTime, good2, malformed]);
  expect(r.status).toBe(200);
  expect(r.body.results.map(x => x.status)).toEqual([200, 422, 422, 200, 422]);
  expect(r.body.results[1].outcome).toBe('VALIDATION_ERROR');
  expect(r.body.results[0].client_tx_id).toBe(good1.client_tx_id); // results map 1:1 to input

  expect(await Inspection.countDocuments()).toBe(1);
  expect((await Hive.findById(id).lean()).frame_count).toBe(10);
});

test('(c) a conflict in the batch does not block the rest', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'agent-A', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 5}}, 1)]);
  const r = await h.batch(api, 'agent-B', [
    h.op('UPDATE', 'hive', id, {fields: {honey_kg: 9}}, 1),
    h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A), 2),
  ]);
  expect(r.body.results.map(x => x.status)).toEqual([409, 200]);
});

test('oversized batch is refused (bounded work)', async () => {
  const ops = Array.from({length: 101}, () => h.op('CREATE', 'apiary', h.uuid(), {name: 'x'}));
  const r = await h.batch(api, 'a', ops);
  expect(r.status).toBe(413);
});

test('large valid batch completes with bounded concurrency', async () => {
  const A = h.uuid();
  const ops = [h.op('CREATE', 'apiary', A, {name: 'A', lat: 28.6, lng: 77.2})];
  for (let i = 0; i < 60; i++) ops.push(h.op('CREATE', 'hive', h.uuid(), h.hivePayload(A, {label: `H${i}`}), 0));
  const r = await h.batch(api, 'a', ops);
  expect(r.body.results.every(x => x.status === 200)).toBe(true);
  expect(await Hive.countDocuments()).toBe(60);
});

test('hive movement race: late inspection on old apiary is flagged MOVED_DURING_SYNC, counts stay consistent', async () => {
  const {A, B, hiveIds} = await h.seed(api, {hives: 2, withB: true});
  const t = Date.now();
  const move = h.op('MOVE_HIVES', 'movement', h.uuid(), {source_apiary_id: A, target_apiary_id: B, hive_ids: [hiveIds[0]],
    dep_at: h.iso(t), dep_lat: 28.6, dep_lng: 77.2, arrived_count: 1}, 0);
  const m = await h.batch(api, 'agent-M', [move]);
  expect(m.body.results[0]).toMatchObject({status: 200, moved: 1});
  // offline inspection of that hive, taken on apiary A before the move, arrives late
  const late = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(hiveIds[0], A, {captured_at: h.iso(t - 3600e3)}), 1);
  const r = await h.batch(api, 'agent-X', [late]);
  expect(r.body.results[0].status).toBe(200);
  expect(r.body.results[0].flags).toContain('MOVED_DURING_SYNC');
  expect((await Inspection.findById(late.entity_id).lean()).flags).toContain('MOVED_DURING_SYNC');

  const log = await api.get('/api/admin/anomalies?flag=MOVED_DURING_SYNC');
  expect(log.body.map(x => x.record_id)).toEqual([late.entity_id]);

  // replay the move 3x: totals unchanged, hive in exactly one apiary
  for (let i = 0; i < 3; i++) await h.batch(api, 'agent-M', [move]);
  expect(await Movement.countDocuments()).toBe(1);
  const apiaries = (await api.get('/api/admin/apiaries')).body;
  expect(Object.fromEntries(apiaries.map(a => [a._id, a.hive_count]))).toEqual({[A]: 1, [B]: 1});

  // a second move of the same hive from A is a conflict, not a duplicate
  const again = await h.batch(api, 'agent-M', [h.op('MOVE_HIVES', 'movement', h.uuid(), {source_apiary_id: A, target_apiary_id: B,
    hive_ids: [hiveIds[0]], dep_at: h.iso(t + 1000), arrived_count: 1}, 0)]);
  expect(again.body.results[0].status).toBe(409);
  const [c] = (await api.get('/api/admin/conflicts')).body;
  const bad = await api.post(`/api/admin/conflicts/${c._id}/resolve`).send({action: 'ACCEPT_INCOMING'});
  expect(bad.status).toBe(422);
});

test('movement count mismatch is recorded', async () => {
  const {A, B, hiveIds} = await h.seed(api, {hives: 3, withB: true});
  const r = await h.batch(api, 'agent-M', [h.op('MOVE_HIVES', 'movement', h.uuid(), {source_apiary_id: A, target_apiary_id: B,
    hive_ids: hiveIds, dep_at: new Date().toISOString(), arrived_count: 2}, 0)]);
  expect(r.body.results[0].flags).toContain('COUNT_MISMATCH');
});

test('apiary created without GPS saves cleanly (no empty geometry)', async () => {
  const A = h.uuid();
  const r = await h.batch(api, 'a', [h.op('CREATE', 'apiary', A, {name: 'no gps'})]);
  expect(r.body.results[0].status).toBe(200);
  const [a] = (await api.get('/api/admin/apiaries')).body;
  expect(a.location).toBeUndefined();
  expect(a.boundary).toBeUndefined();
});

test('move then inspect at the destination in one batch is not flagged', async () => {
  const {A, B, hiveIds: [id]} = await h.seed(api, {withB: true});
  const t = Date.now();
  const move = h.op('MOVE_HIVES', 'movement', h.uuid(), {source_apiary_id: A, target_apiary_id: B, hive_ids: [id], dep_at: h.iso(t - 60000), arrived_count: 1}, 0);
  const after = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, B, {captured_at: h.iso(t)}), 1);
  const r = await h.batch(api, 'agent-M', [move, after]);
  expect(r.body.results.map(x => x.status)).toEqual([200, 200]);
  expect(r.body.results[1].flags).toEqual([]);
});

test('bad input is rejected with 4xx, not 500', async () => {
  const ring = {type: 'Polygon', coordinates: [[[1, 1], [2, 2]]]};
  const json = await api.post('/api/sync/batch').set('content-type', 'application/json').send('{bad');
  expect(json.status).toBe(400);
  expect((await api.post('/api/briefs/generate').send({apiary_id: 'x', from: 'abc'})).status).toBe(422);
  expect((await api.post('/api/drone/ingest').send({id: 'd', captured_at: new Date().toISOString(), altitude_m: 1, gsd_cm: 1, bbox: ring})).status).toBe(422);
  const sat = await api.post('/api/satellite/ingest').send({polygons: [{id: 'z', geometry: ring}]});
  expect(sat.body.rejected.map(x => x.id)).toEqual(['z']);
  const r = await h.batch(api, 'a', [h.op('CREATE', 'apiary', h.uuid(), {name: 'bad', lat: 999, lng: 0})]);
  expect(r.body.results[0].status).toBe(422);
});

test('delete hive then apiary: hidden from the portal, history kept, replay safe', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'a', [h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {honey_kg_harvested: 3}), 1)]);
  const early = await h.batch(api, 'a', [h.op('DELETE', 'apiary', A, {})]);
  expect(early.body.results[0].status).toBe(409); // still has a hive
  const ops = [h.op('DELETE', 'hive', id, {}, 1), h.op('DELETE', 'apiary', A, {})];
  const r = await h.batch(api, 'a', ops);
  expect(r.body.results.map(x => x.status)).toEqual([200, 200]);
  await h.batch(api, 'a', ops);
  expect((await api.get('/api/admin/hives')).body).toEqual([]);
  expect((await api.get('/api/admin/apiaries')).body).toEqual([]);
  expect((await api.get('/api/admin/ledger/harvest')).body.grand_total_kg).toBe(3);
  const late = await h.batch(api, 'b', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 1}}, 1)]);
  expect(late.body.results[0].status).toBe(409);
});

test("delete does not discard another phone's newer edit", async () => {
  const {hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'agent-B', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 4}}, 1)]);
  const r = await h.batch(api, 'agent-A', [h.op('DELETE', 'hive', id, {}, 1)]);
  expect(r.body.results[0].status).toBe(409);
  expect((await Hive.findById(id).lean()).deleted).toBeFalsy();
});

test('inspection edit and delete change the ledger once; only the author may change it', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const insp = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {honey_kg_harvested: 3}), 1);
  await h.batch(api, 'a', [insp]);
  const total = async () => (await api.get('/api/admin/ledger/harvest')).body.grand_total_kg;
  const edit = h.op('UPDATE', 'inspection', insp.entity_id, {hive_id: id, fields: {honey_kg_harvested: 5}}, 0);
  await h.batch(api, 'a', [edit]);
  await h.batch(api, 'a', [edit]);
  expect(await total()).toBe(5);
  const other = await h.batch(api, 'b', [h.op('UPDATE', 'inspection', insp.entity_id, {hive_id: id, fields: {honey_kg_harvested: 99}}, 0)]);
  expect(other.body.results[0].status).toBe(409);
  const older = h.op('UPDATE', 'inspection', insp.entity_id, {hive_id: id, fields: {honey_kg_harvested: 1}}, 0, h.iso(Date.now() - 3600e3));
  await h.batch(api, 'a', [older]);
  expect(await total()).toBe(5); // a late, older edit is ignored
  await h.batch(api, 'a', [h.op('DELETE', 'inspection', insp.entity_id, {hive_id: id}, 0)]);
  expect(await total()).toBe(0);
});

test('apiary rename and drone reference on a movement', async () => {
  const {A, B, hiveIds: [id]} = await h.seed(api, {withB: true});
  await h.batch(api, 'seed', [h.op('UPDATE', 'apiary', A, {name: 'Renamed'}, 1)]);
  expect((await api.get('/api/admin/apiaries')).body.find(a => a._id === A).name).toBe('Renamed');
  const move = h.op('MOVE_HIVES', 'movement', h.uuid(), {source_apiary_id: A, target_apiary_id: B, hive_ids: [id], dep_at: new Date().toISOString(),
    arrived_count: 1, drone_ref: {mission_id: 'm1', altitude_m: 80, gsd_cm: 2}}, 0);
  expect((await h.batch(api, 'seed', [move])).body.results[0].status).toBe(200);
  const {Movement} = require('../src/models');
  expect((await Movement.findById(move.entity_id).lean()).drone_ref.mission_id).toBe('m1');
});
