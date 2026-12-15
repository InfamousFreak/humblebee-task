const h = require('./helpers');
const {haversineKm} = require('../src/services/geo');
const {Telemetry} = require('../src/models');
let api;
beforeAll(async () => { api = await h.start(); });
afterAll(h.stop);
beforeEach(h.reset);

const flagsOf = async id => (await Telemetry.findOne({record_id: id}).lean()).flags;
const insp = (hive, A, t, lat, lng) => h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(hive, A, {captured_at: h.iso(t), lat, lng}), 1, h.iso(t));

test('(d) haversine matches known distances', () => {
  expect(haversineKm({lat: 0, lng: 0}, {lat: 1, lng: 0})).toBeCloseTo(111.19, 1);
  expect(haversineKm({lat: 28.6139, lng: 77.209}, {lat: 26.9124, lng: 75.7873})).toBeGreaterThan(230); // Delhi-Jaipur
  expect(haversineKm({lat: 10, lng: 10}, {lat: 10, lng: 10})).toBe(0);
});

test('(d) >80 km in <15 min is flagged IMPOSSIBLE_TRAVEL_SPEED, data kept', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const t = Date.now() - 3600e3;
  const o1 = insp(id, A, t, 28.6, 77.2), o2 = insp(id, A, t + 10 * 60e3, 29.6, 77.2); // ~111 km, 10 min
  const r = await h.batch(api, 'agent-T', [o1, o2]);
  expect(r.body.results.map(x => x.status)).toEqual([200, 200]); // not dropped
  expect(await flagsOf(o1.entity_id)).toEqual([]);
  expect(await flagsOf(o2.entity_id)).toContain('IMPOSSIBLE_TRAVEL_SPEED');
  const an = await api.get('/api/admin/anomalies?flag=IMPOSSIBLE_TRAVEL_SPEED');
  expect(an.body.map(x => x.record_id)).toEqual([o2.entity_id]);
});

test('(d) same distance over a plausible time, or <80 km, is NOT flagged', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const t = Date.now() - 7200e3;
  const slow = [insp(id, A, t, 28.6, 77.2), insp(id, A, t + 60 * 60e3, 29.6, 77.2)];   // 111 km in 60 min
  const near = [insp(id, A, t, 28.0, 77.2), insp(id, A, t + 5 * 60e3, 28.3, 77.2)];    // 33 km in 5 min
  await h.batch(api, 'agent-slow', slow);
  await h.batch(api, 'agent-near', near);
  for (const o of [...slow, ...near]) expect(await flagsOf(o.entity_id)).toEqual([]);
});

test('(d) out-of-order delivery still flags the later record (uses client_timestamp)', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const t = Date.now() - 3600e3;
  const early = insp(id, A, t, 28.6, 77.2), late = insp(id, A, t + 5 * 60e3, 29.7, 77.2);
  await h.batch(api, 'agent-O', [late]);   // later event arrives first
  await h.batch(api, 'agent-O', [early]);
  expect(await flagsOf(late.entity_id)).toContain('IMPOSSIBLE_TRAVEL_SPEED');
  expect(await flagsOf(early.entity_id)).toEqual([]);
});

test('(d) 48h-delayed sync produces no false CLOCK_SKEW / travel flags; future clock does', async () => {
  const {A, hiveIds: [id]} = await h.seed(api);
  const t = Date.now() - 48 * 3600e3;
  const a = insp(id, A, t, 28.6, 77.2), b = insp(id, A, t + 3 * 3600e3, 28.7, 77.3); // 3 h apart, ~14 km
  await h.batch(api, 'agent-D', [a, b]); // synced 2 days later; server_received_at is "now"
  expect(await flagsOf(a.entity_id)).toEqual([]);
  expect(await flagsOf(b.entity_id)).toEqual([]);

  const future = insp(id, A, Date.now() + 3600e3, 28.6, 77.2);
  await h.batch(api, 'agent-F', [future]);
  expect(await flagsOf(future.entity_id)).toContain('CLOCK_SKEW');
});
