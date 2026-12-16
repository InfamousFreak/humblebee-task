const h = require('./helpers');
let api;
beforeAll(async () => { api = await h.start(); });
afterAll(h.stop);
beforeEach(h.reset);

const NOW = Date.parse('2026-06-20T12:00:00Z');
const poly = {type: 'Polygon', coordinates: [[[77.205, 28.605], [77.215, 28.605], [77.215, 28.615], [77.205, 28.615], [77.205, 28.605]]]};
const cropWords = /NDVI|NDWI|VV|crop|spray|pesticide|bloom|फसल|कीटनाशक/i;

async function setup() {
  const {A, hiveIds: [id]} = await h.seed(api);
  const i = h.op('CREATE', 'inspection', h.uuid(), h.inspPayload(id, A, {captured_at: h.iso(NOW - 86400e3), honey_kg_harvested: 3}), 1);
  await h.batch(api, 'agent-1', [i]);
  return {A, id, inspId: i.entity_id};
}
const brief = A => api.post('/api/briefs/generate').send({apiary_id: A, from: h.iso(NOW - 3 * 86400e3), to: h.iso(NOW), as_of: h.iso(NOW)});

test('(e) missing Sentinel + drone data -> explicit data_gaps, no crop/spray claims invented', async () => {
  const {A, inspId} = await setup();
  const r = await brief(A);
  expect(r.status).toBe(200);
  expect(r.body.data_gaps.map(g => [g.layer, g.reason]).sort()).toEqual([['DRONE', 'MISSING'], ['SENTINEL_1', 'MISSING'], ['SENTINEL_2', 'MISSING']]);
  // the only claims are grounded in real records and carry dates
  expect(r.body.claims.length).toBeGreaterThan(0);
  for (const c of r.body.claims) {
    expect(c.sources.length).toBeGreaterThan(0);
    c.sources.forEach(s => { expect(s.id).toBeTruthy(); expect(Date.parse(s.observed_at)).not.toBeNaN(); });
    expect(c.text_en).not.toMatch(cropWords);
  }
  expect(r.body.claims[0].sources[0].id).toBe(inspId);
  // bilingual, and the gap warning is present in both languages
  expect(r.body.summary_en).toMatch(/missing/i);
  expect(r.body.summary_hi).toMatch(/उपलब्ध नहीं/);
  expect(r.body.summary_hi).toMatch(/[ऀ-ॿ]/);
});

test('(e) stale (>10 days) satellite data -> STALE gap, values not reported', async () => {
  const {A} = await setup();
  await api.post('/api/satellite/ingest').send({polygons: [{id: 'p1', crop: 'mustard', geometry: poly}],
    observations: [{id: 'o1', polygon_id: 'p1', sensor: 'S2', acquired_at: h.iso(NOW - 20 * 86400e3), ndvi: 0.8, ndwi: 0.2}]});
  const r = await brief(A);
  const s2 = r.body.data_gaps.find(g => g.layer === 'SENTINEL_2');
  expect(s2).toMatchObject({reason: 'STALE'});
  expect(s2.last_observed_at.slice(0, 10)).toBe(h.iso(NOW - 20 * 86400e3).slice(0, 10));
  expect(r.body.summary_en).not.toMatch(/NDVI 0\.8/);
});

test('(e) fresh data is cited with record id + observation date and clears the gap', async () => {
  const {A} = await setup();
  await api.post('/api/satellite/ingest').send({polygons: [{id: 'p1', crop: 'mustard', geometry: poly}],
    observations: [
      {id: 'o0', polygon_id: 'p1', sensor: 'S2', acquired_at: h.iso(NOW - 9 * 86400e3), ndvi: 0.45, ndwi: 0.1},
      {id: 'o1', polygon_id: 'p1', sensor: 'S2', acquired_at: h.iso(NOW - 2 * 86400e3), ndvi: 0.72, ndwi: 0.2}]});
  const r = await brief(A);
  expect(r.body.data_gaps.find(g => g.layer === 'SENTINEL_2')).toBeUndefined();
  expect(r.body.data_gaps.find(g => g.layer === 'SENTINEL_1')).toMatchObject({reason: 'MISSING'}); // still honest about S1
  const c = r.body.claims.find(x => x.sources[0].type === 'sat_obs');
  expect(c.sources[0]).toMatchObject({id: expect.stringMatching(/^o[01]$/)});
  expect(c.text_en).toMatch(/2026-06-1\d|2026-06-18/);
  const bloom = r.body.claims.find(x => /BLOOM_LIKELY/.test(x.text_en));
  expect(Object.fromEntries(bloom.sources.map(s => [s.id, s.observed_at.slice(0, 10)]))).toEqual({o1: h.iso(NOW - 2 * 86400e3).slice(0, 10), o0: h.iso(NOW - 9 * 86400e3).slice(0, 10)});
});

test('(e) ungrounded claims are dropped by the guardrail', () => {
  const {enforceGrounding} = require('../src/services/brief');
  const known = new Set(['inspection:i1']);
  const {kept, dropped} = enforceGrounding([
    {id: 'a', sources: [{type: 'inspection', id: 'i1', observed_at: '2026-06-01T00:00:00Z'}]},
    {id: 'b', sources: [{type: 'inspection', id: 'ghost', observed_at: '2026-06-01T00:00:00Z'}]},
    {id: 'c', sources: []}, {id: 'd', sources: [{type: 'inspection', id: 'i1'}]}], known);
  expect(kept.map(c => c.id)).toEqual(['a']);
  expect(dropped).toHaveLength(3);
});

test('satellite timestamps: offsets are normalised to UTC, bare local times are rejected', async () => {
  await api.post('/api/satellite/ingest').send({polygons: [{id: 'p1', crop: 'x', geometry: poly}], observations: []});
  const r = await api.post('/api/satellite/ingest').send({observations: [
    {id: 'ok', polygon_id: 'p1', sensor: 'S2', acquired_at: '2026-06-18T16:30:00+05:30', ndvi: 0.6},
    {id: 'bad', polygon_id: 'p1', sensor: 'S2', acquired_at: '2026-06-18T16:30:00', ndvi: 0.6}]});
  expect(r.body.observations).toBe(1);
  expect(r.body.rejected[0].id).toBe('bad');
  const {SatObs} = require('../src/models');
  expect((await SatObs.findById('ok').lean()).acquired_at.toISOString()).toBe('2026-06-18T11:00:00.000Z');
});

test('nearby query respects radius; drone overlap is computed spatially', async () => {
  const {A} = await setup();
  const far = {type: 'Polygon', coordinates: [[[78.5, 29.5], [78.6, 29.5], [78.6, 29.6], [78.5, 29.6], [78.5, 29.5]]]};
  await api.post('/api/satellite/ingest').send({polygons: [{id: 'near', crop: 'mustard', geometry: poly, flowering_hint: true}, {id: 'far', crop: 'wheat', geometry: far}]});
  const n = await api.get(`/api/apiaries/${A}/nearby?radius_km=3`);
  expect(n.body.polygons.map(p => p.id)).toEqual(['near']);
  const d = await api.post('/api/drone/ingest').send({id: 'd1', captured_at: h.iso(NOW), altitude_m: 80, gsd_cm: 2.1,
    bbox: {type: 'Polygon', coordinates: [[[77.19, 28.595], [77.22, 28.595], [77.22, 28.62], [77.19, 28.62], [77.19, 28.595]]]}});
  expect(d.status).toBe(201);
  expect(d.body.overlaps.map(o => o.kind).sort()).toEqual(['APIARY', 'FLOWERING_CROP']);
  expect(d.body.forage_overlap).toBe(true);
});

test('LLM text is used only when it keeps every citation', async () => {
  const cfg = require('../src/config');
  const {A, inspId} = await setup();
  const date = h.iso(NOW - 86400e3).slice(0, 10);
  const reply = summary => ({ok: true, json: async () => ({candidates: [{content: {parts: [{text: JSON.stringify({summary_en: summary, summary_hi: summary})}]}}]})});
  const spy = jest.spyOn(global, 'fetch');
  cfg.GEMINI_API_KEY = 'test-key';
  try {
    spy.mockResolvedValue(reply(`Inspection ${inspId} on ${date}: fine.`));
    const good = await brief(A);
    expect(good.body.generator).toBe(cfg.GEMINI_MODEL);
    expect(good.body.summary_en).toMatch(/fine/);
    expect(good.body.summary_en).toMatch(/missing/i); // data gaps are still appended
    spy.mockResolvedValue(reply('Mustard is flowering nearby.'));
    const bad = await brief(A);
    expect(bad.body.generator).toBe('template');
    expect(bad.body.summary_en).not.toMatch(/flowering nearby/);
  } finally {
    cfg.GEMINI_API_KEY = '';
    spy.mockRestore();
  }
});
