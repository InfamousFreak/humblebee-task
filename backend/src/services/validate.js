const {parseTs, validLat, validLng} = require('./geo');

const QUEEN = ['PRESENT', 'ABSENT', 'VIRGIN', 'SWARMED', 'UNKNOWN'];
const PESTS = ['VARROA', 'SHB', 'WAX_MOTH', 'NOSEMA', 'FOULBROOD'];
const HIVE_FIELDS = {
  label: v => typeof v === 'string' && v.trim().length > 0,
  queen_status: v => QUEEN.includes(v),
  frame_count: v => Number.isInteger(v) && v >= 0 && v <= 50,
  brood_score: v => Number.isInteger(v) && v >= 0 && v <= 10,
  pest_flags: v => Array.isArray(v) && v.every(p => PESTS.includes(p)),
  honey_kg: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 500,
};

class ValidationError extends Error {
  constructor(message, code = 'VALIDATION_ERROR', retryable = false) { super(message); this.code = code; this.retryable = retryable; }
}
const need = (c, msg) => { if (!c) throw new ValidationError(msg); };

function validateHiveFields(fields, {partial}) {
  need(fields && typeof fields === 'object' && !Array.isArray(fields), 'fields must be an object');
  const keys = Object.keys(fields);
  need(!partial || keys.length > 0, 'no fields to update');
  for (const k of keys) {
    need(HIVE_FIELDS[k], `unknown or immutable field: ${k}`);
    need(HIVE_FIELDS[k](fields[k]), `invalid value for ${k}`);
  }
  if (!partial) for (const k of Object.keys(HIVE_FIELDS)) need(k in fields, `missing ${k}`);
}

function validateGps(lat, lng) {
  if (lat == null && lng == null) return;
  need(validLat(lat) && validLng(lng), 'invalid GPS coordinates');
}

function validateInspection(p) {
  need(p.hive_id && p.apiary_id, 'hive_id and apiary_id required');
  need(parseTs(p.captured_at), 'captured_at must be ISO-8601 with explicit timezone (Z or +hh:mm)');
  if (p.queen_status != null) need(QUEEN.includes(p.queen_status), 'invalid queen_status');
  if (p.brood_score != null) need(Number.isInteger(p.brood_score) && p.brood_score >= 0 && p.brood_score <= 10, 'brood_score 0-10');
  if (p.frame_count != null) need(Number.isInteger(p.frame_count) && p.frame_count >= 0, 'frame_count must be >= 0');
  if (p.pest_flags != null) need(Array.isArray(p.pest_flags) && p.pest_flags.every(x => PESTS.includes(x)), 'invalid pest_flags');
  const h = p.honey_kg_harvested ?? 0;
  need(typeof h === 'number' && Number.isFinite(h) && h >= 0 && h <= 500, 'honey_kg_harvested must be 0-500');
  validateGps(p.lat ?? null, p.lng ?? null);
  need(!p.media_ids || (Array.isArray(p.media_ids) && p.media_ids.length <= 3), 'max 3 media per record');
  validateDroneRef(p.drone_ref);
}

/** Optional drone orthomosaic / flight reference attached to an inspection or movement. */
function validateDroneRef(d) {
  if (d == null) return;
  need(typeof d === 'object' && typeof d.mission_id === 'string' && d.mission_id.trim(), 'drone_ref.mission_id required');
  for (const k of ['altitude_m', 'gsd_cm']) if (d[k] != null) need(typeof d[k] === 'number' && d[k] > 0, `drone_ref.${k} must be > 0`);
  if (d.captured_at != null) need(parseTs(d.captured_at), 'drone_ref.captured_at must include a timezone');
  if (d.ortho_url != null) need(typeof d.ortho_url === 'string' && d.ortho_url.length <= 2000, 'invalid drone_ref.ortho_url');
}

function validateMovement(p) {
  need(p.source_apiary_id && p.target_apiary_id, 'source and target apiary required');
  need(p.source_apiary_id !== p.target_apiary_id, 'source and target must differ');
  need(Array.isArray(p.hive_ids) && p.hive_ids.length > 0 && p.hive_ids.length <= 500, 'hive_ids required (1-500)');
  need(new Set(p.hive_ids).size === p.hive_ids.length, 'duplicate hive_ids');
  need(parseTs(p.dep_at), 'dep_at must be ISO-8601 with explicit timezone');
  if (p.arr_at != null) need(parseTs(p.arr_at), 'arr_at must be ISO-8601 with explicit timezone');
  need(Number.isInteger(p.arrived_count) && p.arrived_count >= 0, 'arrived_count must be >= 0');
  validateGps(p.dep_lat ?? null, p.dep_lng ?? null);
  validateGps(p.arr_lat ?? null, p.arr_lng ?? null);
  validateDroneRef(p.drone_ref);
  need(!p.media_ids || p.media_ids.length <= 3, 'max 3 media per record');
}

/** Closed GeoJSON Polygon rings with in-range [lng, lat] pairs. */
const isPolygon = g => !!g && g.type === 'Polygon' && Array.isArray(g.coordinates) && g.coordinates.length > 0 &&
  g.coordinates.every(r => Array.isArray(r) && r.length >= 4 && r.every(c => Array.isArray(c) && validLng(c[0]) && validLat(c[1])) &&
    r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]);

/** Editable inspection fields. Capture time, GPS, hive and photos are evidence and cannot be changed. */
function validateInspectionEdit(f) {
  const allowed = ['notes', 'queen_status', 'frame_count', 'brood_score', 'pest_flags', 'honey_kg_harvested', 'drone_ref'];
  need(f && typeof f === 'object' && Object.keys(f).length > 0, 'no fields to update');
  for (const k of Object.keys(f)) need(allowed.includes(k), `unknown or immutable field: ${k}`);
  // reuse the create rules on top of placeholder identifiers
  validateInspection({hive_id: 'x', apiary_id: 'x', captured_at: '2000-01-01T00:00:00Z', ...f});
}

module.exports = {validateInspectionEdit, validateDroneRef, isPolygon, ValidationError, validateHiveFields, validateInspection, validateMovement, validateGps, QUEEN, PESTS};
