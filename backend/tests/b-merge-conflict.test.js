const h = require('./helpers');
const {Hive, Conflict} = require('../src/models');
let api;
beforeAll(async () => { api = await h.start(); });
afterAll(h.stop);
beforeEach(h.reset);

test('(b) disjoint fields auto-merge: version 1 -> 3, nothing overwritten', async () => {
  const {hiveIds: [id]} = await h.seed(api);
  const a = await h.batch(api, 'agent-A', [h.op('UPDATE', 'hive', id, {fields: {queen_status: 'ABSENT'}}, 1)]);
  const b = await h.batch(api, 'agent-B', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 12.5}}, 1)]); // still based on v1
  expect(a.body.results[0]).toMatchObject({status: 200, version: 2});
  expect(b.body.results[0]).toMatchObject({status: 200, version: 3});
  const hive = await Hive.findById(id).lean();
  expect(hive).toMatchObject({version: 3, queen_status: 'ABSENT', honey_kg: 12.5});
});

test('(b) same-field edit -> 409, server value kept, both values queued for admin', async () => {
  const {hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'agent-A', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 5}}, 1)]);
  const bOp = h.op('UPDATE', 'hive', id, {fields: {honey_kg: 9}}, 1);
  const b = await h.batch(api, 'agent-B', [bOp]);
  expect(b.body.results[0]).toMatchObject({status: 409, outcome: 'CONFLICT'});

  const hive = await Hive.findById(id).lean();
  expect(hive.honey_kg).toBe(5);   // no silent last-write-wins
  expect(hive.version).toBe(2);

  const q = await api.get('/api/admin/conflicts');
  expect(q.body).toHaveLength(1);
  expect(q.body[0].fields[0]).toMatchObject({field: 'honey_kg', server_value: 5, client_value: 9, server_agent_id: 'agent-A'});
  expect(q.body[0].agent_id).toBe('agent-B');

  // replaying the rejected tx must not create a second conflict
  const retry = await h.batch(api, 'agent-B', [bOp]);
  expect(retry.body.results[0]).toMatchObject({status: 409, replayed: true});
  expect(await Conflict.countDocuments()).toBe(1);
});

test('(b) admin resolve: Accept Incoming bumps version atomically, and only once', async () => {
  const {hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'agent-A', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 5}}, 1)]);
  const bOp = h.op('UPDATE', 'hive', id, {fields: {honey_kg: 9}}, 1);
  await h.batch(api, 'agent-B', [bOp]);
  await h.batch(api, 'agent-B', [bOp]); // replay -> still one conflict
  expect(await Conflict.countDocuments()).toBe(1);

  const cid = (await api.get('/api/admin/conflicts')).body[0]._id;
  const [r1, r2] = await Promise.all([
    api.post(`/api/admin/conflicts/${cid}/resolve`).send({action: 'ACCEPT_INCOMING'}),
    api.post(`/api/admin/conflicts/${cid}/resolve`).send({action: 'KEEP_SERVER'}),
  ]);
  expect([r1.status, r2.status].sort()).toEqual([200, 409]); // exactly one admin action wins
  const hive = await Hive.findById(id).lean();
  if (r1.status === 200) expect(hive).toMatchObject({honey_kg: 9, version: 3}); else expect(hive).toMatchObject({honey_kg: 5, version: 2});
});

test('(b) custom merge writes the merged value and increments version', async () => {
  const {hiveIds: [id]} = await h.seed(api);
  await h.batch(api, 'agent-A', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 5}}, 1)]);
  await h.batch(api, 'agent-B', [h.op('UPDATE', 'hive', id, {fields: {honey_kg: 9}}, 1)]);
  const cid = (await api.get('/api/admin/conflicts')).body[0]._id;
  const r = await api.post(`/api/admin/conflicts/${cid}/resolve`).send({action: 'CUSTOM_MERGE', merged: {honey_kg: 7}});
  expect(r.body).toMatchObject({ok: true, version: 3});
  expect((await Hive.findById(id).lean()).honey_kg).toBe(7);
  const bad = await api.post(`/api/admin/conflicts/${cid}/resolve`).send({action: 'ACCEPT_INCOMING'});
  expect(bad.status).toBe(409);
});

test('one phone editing the same field twice offline is not a conflict', async () => {
  const {hiveIds: [id]} = await h.seed(api);
  const first = h.op('UPDATE', 'hive', id, {fields: {pest_flags: ['VARROA']}}, 1, h.iso(Date.now() - 2000));
  const second = h.op('UPDATE', 'hive', id, {fields: {pest_flags: []}}, 1, h.iso(Date.now() - 1000));
  const r = await h.batch(api, 'agent-A', [first, second]);
  expect(r.body.results.map(x => x.status)).toEqual([200, 200]);
  expect((await Hive.findById(id).lean()).pest_flags).toEqual([]);
  expect(await Conflict.countDocuments()).toBe(0);
  // another phone, still based on version 1, does conflict
  const other = await h.batch(api, 'agent-B', [h.op('UPDATE', 'hive', id, {fields: {pest_flags: ['SHB']}}, 1)]);
  expect(other.body.results[0].status).toBe(409);
});
