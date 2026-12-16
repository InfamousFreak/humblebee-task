const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// Keep the mongod binary + data inside the project (avoids filling the system temp drive).
process.env.MONGOMS_DOWNLOAD_DIR = process.env.MONGOMS_DOWNLOAD_DIR || path.join(__dirname, '..', '.mongo-cache');
process.env.UPLOAD_DIR = path.join(__dirname, '..', '.mongo-data', 'uploads');
// Tests never call a real LLM, whatever is in .env.
process.env.GEMINI_API_KEY = '';
process.env.ANTHROPIC_API_KEY = '';
const {MongoMemoryServer} = require('mongodb-memory-server');
const mongoose = require('mongoose');
const request = require('supertest');

let mongod;
async function start() {
  const dbPath = path.join(__dirname, '..', '.mongo-data', crypto.randomUUID());
  fs.mkdirSync(dbPath, {recursive: true});
  mongod = await MongoMemoryServer.create({instance: {dbPath, storageEngine: 'wiredTiger'}});
  // The driver loads `os` with a dynamic import(), which Jest's sandbox rejects (leaving an empty
  // handshake that newer mongod versions refuse). Hand it the module directly.
  await mongoose.connect(mongod.getUri(), {runtimeAdapters: {os: require('os')}});
  const models = require('../src/models');
  await Promise.all(Object.values(models).map(m => m.init()));
  return request(require('../src/app').createApp());
}
async function stop() { await mongoose.disconnect(); if (mongod) await mongod.stop({doCleanup: true}); }
async function reset() { const c = mongoose.connection.collections; for (const k of Object.keys(c)) await c[k].deleteMany({}); }

const uuid = () => crypto.randomUUID();
const iso = ms => new Date(ms).toISOString();

const op = (o, entity, entity_id, payload, base_version = 0, client_timestamp = new Date().toISOString()) =>
  ({client_tx_id: uuid(), op: o, entity, entity_id, base_version, payload, client_timestamp});

const hivePayload = (apiary_id, over = {}) => ({apiary_id, label: 'Hive', queen_status: 'PRESENT', frame_count: 8, brood_score: 6, pest_flags: [], honey_kg: 0, ...over});
const inspPayload = (hive_id, apiary_id, over = {}) => ({hive_id, apiary_id, captured_at: new Date().toISOString(), queen_status: 'PRESENT',
  frame_count: 8, brood_score: 6, pest_flags: [], honey_kg_harvested: 0, ...over});

const batch = (api, agent_id, operations) => api.post('/api/sync/batch').send({agent_id, device_id: `dev-${agent_id}`, operations});

/** Seeds apiary A (+B) and hives through the real sync endpoint. */
async function seed(api, {hives = 1, withB = false} = {}) {
  const A = uuid(), B = uuid();
  const ops = [op('CREATE', 'apiary', A, {name: 'A', lat: 28.6, lng: 77.2})];
  if (withB) ops.push(op('CREATE', 'apiary', B, {name: 'B', lat: 28.7, lng: 77.3}));
  const hiveIds = [];
  for (let i = 0; i < hives; i++) { const id = uuid(); hiveIds.push(id); ops.push(op('CREATE', 'hive', id, hivePayload(A, {label: `Hive #${i + 1}`}), 0)); }
  const r = await batch(api, 'seed', ops);
  r.body.results.forEach(x => expect(x.status).toBe(200));
  return {A, B, hiveIds};
}

module.exports = {start, stop, reset, uuid, iso, op, hivePayload, inspPayload, batch, seed};
