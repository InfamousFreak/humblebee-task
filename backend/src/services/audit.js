const cfg = require('../config');
const {Telemetry, Inspection, Movement} = require('../models');
const {haversineKm} = require('./geo');

const ENTITY = {inspection: Inspection, movement: Movement};

function travelSuspicious(a, b) {
  // a is earlier than b by client_timestamp. Only client clocks are compared, never received_at.
  const dt = b.client_timestamp - a.client_timestamp;
  if (dt < 0 || dt >= cfg.TRAVEL_WINDOW_MS) return false;
  return haversineKm(a, b) > cfg.TRAVEL_MAX_KM;
}

async function flag(log, f, details) {
  await Telemetry.updateOne({_id: log._id}, {$addToSet: {flags: f}, $set: {[`details.${f}`]: details}});
  const M = ENTITY[log.record_type];
  if (M) await M.updateOne({_id: log.record_id}, {$addToSet: {flags: f}});
}

/**
 * Flags (never drops) suspicious telemetry.
 *  CLOCK_SKEW: client_timestamp is in the future beyond tolerance relative to server time.
 *  IMPOSSIBLE_TRAVEL_SPEED: >80 km in <15 min between consecutive logs of one technician.
 * Delayed sync is safe: a 48h-old timestamp is in the past (no skew) and neighbours are found by
 * client_timestamp, so out-of-order delivery is checked against both the previous AND next log.
 */
async function auditTelemetry({agent_id, record_type, record_id, client_timestamp, lat, lng, now = new Date()}) {
  const hasGps = typeof lat === 'number' && typeof lng === 'number';
  const log = await Telemetry.findOneAndUpdate(
    {_id: `${record_type}:${record_id}`},
    {$setOnInsert: {agent_id, record_type, record_id, client_timestamp, received_at: now, lat: hasGps ? lat : undefined, lng: hasGps ? lng : undefined, flags: []}},
    {upsert: true, returnDocument: 'after', setDefaultsOnInsert: true}).lean();

  const flags = [];
  if (client_timestamp.getTime() - now.getTime() > cfg.CLOCK_SKEW_TOLERANCE_MS) {
    await flag(log, 'CLOCK_SKEW', {client_timestamp, server_time: now, tolerance_ms: cfg.CLOCK_SKEW_TOLERANCE_MS});
    flags.push('CLOCK_SKEW');
  }
  if (hasGps) {
    const geo = {lat: {$type: 'number'}, lng: {$type: 'number'}, _id: {$ne: log._id}};
    const prev = await Telemetry.findOne({agent_id, ...geo, client_timestamp: {$lte: client_timestamp}}).sort({client_timestamp: -1}).lean();
    const next = await Telemetry.findOne({agent_id, ...geo, client_timestamp: {$gt: client_timestamp}}).sort({client_timestamp: 1}).lean();
    if (prev && travelSuspicious(prev, log)) {
      await flag(log, 'IMPOSSIBLE_TRAVEL_SPEED', {from: prev._id, km: haversineKm(prev, log), minutes: (client_timestamp - prev.client_timestamp) / 60000});
      flags.push('IMPOSSIBLE_TRAVEL_SPEED');
    }
    if (next && travelSuspicious(log, next)) {
      await flag(next, 'IMPOSSIBLE_TRAVEL_SPEED', {from: log._id, km: haversineKm(log, next), minutes: (next.client_timestamp - client_timestamp) / 60000});
    }
  }
  return flags;
}

/** Surface sync-level flags (MOVED_DURING_SYNC, COUNT_MISMATCH) in the same audit log. */
async function addFlags(record_type, record_id, flags) {
  if (flags.length) await Telemetry.updateOne({_id: `${record_type}:${record_id}`}, {$addToSet: {flags: {$each: flags}}});
}

module.exports = {auditTelemetry, addFlags};
