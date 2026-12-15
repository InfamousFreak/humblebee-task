const h = require('./helpers');
const {Hive, Inspection, ProcessedTx} = require('../src/models');
let api;
beforeAll(async () => { api = await h.start(); });
afterAll(h.stop);
beforeEach(h.reset);

test('(a) duplicate client_tx_id replays never double-count honey or hives', async () => {
  const {A, hiveIds} = await h.seed(api, {hives: 2});
  const insp = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(hiveIds[0], A, {honey_kg_harvested: 5}), 1);
  const upd = h.op('UPDATE', 'hive', hiveIds[1], {fields: {honey_kg: 7}}, 1);

  const first = await h.batch(api, 'agent-1', [insp, upd]);
  expect(first.body.results.map(r => r.status)).toEqual([200, 200]);

  // "Network retry storm": identical payload replayed 3 times, sequentially...
  for (let i = 0; i < 3; i++) {
    const r = await h.batch(api, 'agent-1', [insp, upd]);
    expect(r.body.results.map(x => x.status)).toEqual([200, 200]);
    expect(r.body.results.every(x => x.replayed)).toBe(true);
  }
  // ...and 3 times concurrently (double-tap / parallel timeouts)
  await Promise.all([0, 1, 2].map(() => h.batch(api, 'agent-1', [insp, upd])));

  expect(await Hive.countDocuments()).toBe(2);
  expect(await Inspection.countDocuments()).toBe(1);
  const hive2 = await Hive.findById(hiveIds[1]).lean();
  expect(hive2.honey_kg).toBe(7);
  expect(hive2.version).toBe(2); // bumped exactly once
  const ledger = await api.get('/api/admin/ledger/harvest');
  expect(ledger.body.grand_total_kg).toBe(5);
  expect(await ProcessedTx.countDocuments({state: 'DONE'})).toBeGreaterThanOrEqual(2);
});

test('media PUT is idempotent (retry of photo #2 does not duplicate)', async () => {
  const id = h.uuid();
  const send = () => api.put(`/api/media/${id}`).field('parent_type', 'inspection').field('parent_id', 'x').attach('file', Buffer.from('jpegbytes'), 'p.jpg');
  const r1 = await send();
  const r2 = await send();
  expect(r1.status).toBe(200);
  expect(r2.body.duplicate).toBe(true);
  expect(r2.body.url).toBe(r1.body.url);
});
