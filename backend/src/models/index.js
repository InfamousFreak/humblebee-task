const mongoose = require('mongoose');
const {Schema} = mongoose;
const opts = {versionKey: false, minimize: false};
const S = (def, o = {}) => new Schema({_id: String, ...def}, {...opts, ...o});

// Sub-schemas with no default: an absent geometry must stay absent. A plain nested object would be
// auto-filled with {coordinates: []}, which is invalid GeoJSON and breaks the 2dsphere index.
const geom = (kind, coordinates) => ({
  type: new Schema({type: {type: String, enum: [kind], required: true}, coordinates}, {_id: false}),
  default: undefined,
});
const Point = geom('Point', {type: [Number], required: true, default: undefined});
const Poly = geom('Polygon', {type: [[[Number]]], required: true, default: undefined});

const Apiary = S({
  name: String, location: Point, boundary: Poly, version: {type: Number, default: 1},
  agent_id: String, deleted: Boolean, edited_at: Date, created_at: {type: Date, default: Date.now},
});
Apiary.index({location: '2dsphere'});

// field_meta[f] = {v, agent_id, at}: version at which field f last changed. This is what lets
// disjoint concurrent edits auto-merge while same-field edits are detected as conflicts.
const Hive = S({
  apiary_id: String, label: String, queen_status: String, frame_count: Number, brood_score: Number,
  pest_flags: [String], honey_kg: Number, version: {type: Number, default: 1}, deleted: Boolean,
  field_meta: {type: Object, default: {}}, applied_txs: [String], agent_id: String,
  updated_at: {type: Date, default: Date.now},
});
Hive.index({apiary_id: 1});

const Inspection = S({
  hive_id: String, apiary_id: String, agent_id: String, notes: String, queen_status: String,
  frame_count: Number, brood_score: Number, pest_flags: [String], honey_kg_harvested: {type: Number, default: 0},
  lat: Number, lng: Number, gps_accuracy: Number, captured_at: Date, received_at: Date,
  media_ids: [String], drone_ref: Object, flags: [String], brief: Object, deleted: Boolean, edited_at: Date, version: {type: Number, default: 1},
});
Inspection.index({apiary_id: 1, captured_at: 1});

const Movement = S({
  agent_id: String, source_apiary_id: String, target_apiary_id: String, hive_ids: [String],
  moved_hive_ids: [String], skipped_hive_ids: [String], expected_count: Number, arrived_count: Number,
  dep_lat: Number, dep_lng: Number, dep_at: Date, arr_lat: Number, arr_lng: Number, arr_at: Date,
  transit_notes: String, vehicle: String, drone_ref: Object, media_ids: [String], flags: [String], received_at: Date,
});

// Idempotency ledger. _id = client_tx_id, so the unique index IS the dedupe mechanism.
const ProcessedTx = S({
  state: {type: String, enum: ['IN_PROGRESS', 'DONE']}, claimed_at: Date, result: Object, agent_id: String,
  created_at: {type: Date, default: Date.now},
});

const Conflict = S({
  entity: String, entity_id: String, status: {type: String, default: 'OPEN'},
  fields: [{field: String, server_value: Object, client_value: Object, server_version: Number, server_agent_id: String, server_at: Date}],
  client_patch: Object, base_version: Number, server_version: Number, agent_id: String, client_timestamp: Date,
  created_at: {type: Date, default: Date.now}, resolution: Object,
});
Conflict.index({status: 1, created_at: 1});

// One row per geo-tagged record, used for travel-speed and clock-skew auditing.
const Telemetry = S({
  agent_id: String, record_type: String, record_id: String, client_timestamp: Date, received_at: Date,
  lat: Number, lng: Number, flags: [String], details: Object,
});
Telemetry.index({agent_id: 1, client_timestamp: 1});

const Media = S({parent_type: String, parent_id: String, agent_id: String, path: String, url: String, size: Number, mime: String,
  created_at: {type: Date, default: Date.now}});

const CropPolygon = S({crop: String, geometry: Poly, centroid: Point, flowering_hint: Boolean});
CropPolygon.index({centroid: '2dsphere'});
CropPolygon.index({geometry: '2dsphere'});

// acquired_at is ALWAYS stored as a UTC Date.
const SatObs = S({
  polygon_id: String, sensor: {type: String, enum: ['S1', 'S2']}, acquired_at: Date, ndvi: Number, ndwi: Number,
  vv_db: Number, vh_db: Number, spray_event: Object, source_scene: String,
});
SatObs.index({polygon_id: 1, sensor: 1, acquired_at: -1});

const Drone = S({
  captured_at: Date, altitude_m: Number, gsd_cm: Number, bbox: Poly, ortho_url: String,
  overlaps: [{kind: String, id: String, area_m2: Number}],
});
Drone.index({bbox: '2dsphere'});

const m = (n, s) => mongoose.models[n] || mongoose.model(n, s);
module.exports = {
  Apiary: m('Apiary', Apiary), Hive: m('Hive', Hive), Inspection: m('Inspection', Inspection),
  Movement: m('Movement', Movement), ProcessedTx: m('ProcessedTx', ProcessedTx), Conflict: m('Conflict', Conflict),
  Telemetry: m('Telemetry', Telemetry), Media: m('Media', Media), CropPolygon: m('CropPolygon', CropPolygon),
  SatObs: m('SatObs', SatObs), Drone: m('Drone', Drone),
};
