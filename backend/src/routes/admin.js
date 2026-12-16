const router = require('express').Router();
const {Apiary, Hive, Inspection, Movement, Conflict, Telemetry, CropPolygon, Drone} = require('../models');
const {validateHiveFields} = require('../services/validate');

router.get('/apiaries', async (req, res) => {
  const apiaries = await Apiary.find({deleted: {$ne: true}}).lean();
  const counts = await Hive.aggregate([{$match: {deleted: {$ne: true}}}, {$group: {_id: '$apiary_id', hives: {$sum: 1}}}]);
  const c = Object.fromEntries(counts.map(x => [x._id, x.hives]));
  res.json(apiaries.map(a => ({...a, hive_count: c[a._id] || 0}))); // derived, never stored
});
router.get('/hives', async (req, res) => res.json(await Hive.find({...(req.query.apiary_id && {apiary_id: req.query.apiary_id}), deleted: {$ne: true}}).lean()));

// ---- conflicts
router.get('/conflicts', async (req, res) => res.json(await Conflict.find({status: req.query.status || 'OPEN'}).sort({created_at: 1}).lean()));

async function applyToHive(hiveId, values, agent) {
  validateHiveFields(values, {partial: true});
  for (let i = 0; i < 5; i++) {
    const h = await Hive.findById(hiveId).lean();
    if (!h) throw Object.assign(new Error('hive not found'), {status: 404});
    const nv = h.version + 1, $set = {...values, updated_at: new Date()};
    for (const f of Object.keys(values)) $set[`field_meta.${f}`] = {v: nv, agent_id: agent, at: new Date()};
    const u = await Hive.findOneAndUpdate({_id: hiveId, version: h.version}, {$set, $inc: {version: 1}}, {returnDocument: 'after'}).lean(); // atomic version guard
    if (u) return u;
  }
  throw Object.assign(new Error('contention, retry'), {status: 409});
}

router.post('/conflicts/:id/resolve', async (req, res, next) => {
  try {
    const {action, merged} = req.body || {};
    if (!['KEEP_SERVER', 'ACCEPT_INCOMING', 'CUSTOM_MERGE'].includes(action)) return res.status(422).json({error: 'invalid action'});
    const pending = await Conflict.findById(req.params.id).lean();
    // A rejected movement has nothing to write back: the hives already left the source apiary.
    if (pending && pending.entity !== 'hive' && action !== 'KEEP_SERVER') return res.status(422).json({error: 'only KEEP_SERVER applies to this conflict'});
    // Atomic claim: only one admin action can ever win a conflict.
    const c = await Conflict.findOneAndUpdate({_id: req.params.id, status: 'OPEN'}, {$set: {status: 'RESOLVING'}}, {returnDocument: 'after'}).lean();
    if (!c) return res.status(409).json({error: 'conflict already resolved or not found'});
    try {
      let hive = null;
      if (c.entity === 'hive' && action !== 'KEEP_SERVER') {
        let values;
        if (action === 'ACCEPT_INCOMING') values = c.client_patch;
        else { values = merged; if (!values || !Object.keys(values).length) throw Object.assign(new Error('merged values required'), {status: 422}); }
        hive = await applyToHive(c.entity_id, values, 'admin');
      }
      await Conflict.updateOne({_id: c._id}, {$set: {status: 'RESOLVED', resolution: {action, merged: action === 'CUSTOM_MERGE' ? merged : undefined, at: new Date(), new_version: hive && hive.version}}});
      res.json({ok: true, action, version: hive && hive.version});
    } catch (e) {
      await Conflict.updateOne({_id: c._id, status: 'RESOLVING'}, {$set: {status: 'OPEN'}}); // release on failure
      throw e;
    }
  } catch (e) { if (e.status) return res.status(e.status).json({error: e.message}); if (e.code === 'VALIDATION_ERROR') return res.status(422).json({error: e.message}); next(e); }
});

// ---- anomalies + harvest ledger
router.get('/anomalies', async (req, res) => {
  const q = {flags: req.query.flag ? req.query.flag : {$exists: true, $not: {$size: 0}}};
  if (req.query.agent_id) q.agent_id = req.query.agent_id;
  res.json(await Telemetry.find(q).sort({client_timestamp: -1}).limit(500).lean());
});
router.get('/ledger/harvest', async (req, res) => {
  // Derived from per-inspection rows keyed by unique _id: replays/duplicates cannot change the totals.
  const rows = await Inspection.aggregate([
    {$match: {deleted: {$ne: true}}},
    {$group: {_id: {apiary_id: '$apiary_id', agent_id: '$agent_id'}, total_honey_kg: {$sum: '$honey_kg_harvested'}, inspections: {$sum: 1},
      suspicious: {$sum: {$cond: [{$gt: [{$size: {$ifNull: ['$flags', []]}}, 0]}, 1, 0]}}}},
    {$sort: {'_id.apiary_id': 1, '_id.agent_id': 1}},
    {$project: {_id: 0, apiary_id: '$_id.apiary_id', agent_id: '$_id.agent_id', total_honey_kg: {$round: ['$total_honey_kg', 3]}, inspections: 1, suspicious: 1}},
  ]);
  res.json({rows, grand_total_kg: Math.round(rows.reduce((s, r) => s + r.total_honey_kg, 0) * 1000) / 1000});
});

// ---- map layers
router.get('/map', async (req, res) => {
  const [apiaries, movements, polygons, drones] = await Promise.all([Apiary.find({deleted: {$ne: true}}).lean(), Movement.find().lean(), CropPolygon.find().lean(), Drone.find().lean()]);
  const loc = Object.fromEntries(apiaries.filter(a => a.location).map(a => [a._id, a.location.coordinates]));
  res.json({
    apiaries: apiaries.map(a => ({id: a._id, name: a.name, location: a.location})),
    trails: movements.map(m => ({id: m._id, from: m.source_apiary_id, to: m.target_apiary_id, flags: m.flags, dep_at: m.dep_at,
      path: [m.dep_lng != null ? [m.dep_lng, m.dep_lat] : loc[m.source_apiary_id], m.arr_lng != null ? [m.arr_lng, m.arr_lat] : loc[m.target_apiary_id]].filter(Boolean)})),
    crop_polygons: polygons.map(p => ({id: p._id, crop: p.crop, geometry: p.geometry})),
    drone_footprints: drones.map(d => ({id: d._id, captured_at: d.captured_at, geometry: d.bbox, overlaps: d.overlaps})),
  });
});
module.exports = router;
