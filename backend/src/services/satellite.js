const turf = require('@turf/turf');
const cfg = require('../config');
const {Apiary, CropPolygon, SatObs, Drone} = require('../models');
const {parseTs} = require('./geo');
const {ValidationError, isPolygon} = require('./validate');

/** Ingest polygons + observations. Timestamps need an explicit offset and are stored as UTC instants. */
async function ingest({polygons = [], observations = []}) {
  const out = {polygons: 0, observations: 0, rejected: []};
  for (const p of polygons) {
    if (!p.id || !isPolygon(p.geometry)) { out.rejected.push({id: p.id, reason: 'polygon geometry required'}); continue; }
    const c = turf.centroid(p.geometry).geometry;
    await CropPolygon.updateOne({_id: p.id}, {$set: {crop: p.crop, geometry: p.geometry, centroid: c, flowering_hint: !!p.flowering_hint}}, {upsert: true});
    out.polygons++;
  }
  for (const o of observations) {
    const at = parseTs(o.acquired_at);
    if (!o.id || !o.polygon_id || !['S1', 'S2'].includes(o.sensor)) { out.rejected.push({id: o.id, reason: 'id, polygon_id, sensor(S1|S2) required'}); continue; }
    if (!at) { out.rejected.push({id: o.id, reason: 'acquired_at needs explicit timezone (Z or +hh:mm); Sentinel times are UTC'}); continue; }
    await SatObs.updateOne({_id: o.id}, {$set: {polygon_id: o.polygon_id, sensor: o.sensor, acquired_at: at, ndvi: o.ndvi, ndwi: o.ndwi,
      vv_db: o.vv_db, vh_db: o.vh_db, spray_event: o.spray_event, source_scene: o.source_scene}}, {upsert: true});
    out.observations++;
  }
  return out;
}

/** Deterministic, threshold-based indicators; each carries the observation ids it came from. */
function deriveAlerts(polyId, obs) {
  const alerts = [];
  const s2 = obs.filter(o => o.sensor === 'S2' && o.ndvi != null).sort((a, b) => b.acquired_at - a.acquired_at);
  const s1 = obs.filter(o => o.sensor === 'S1' && o.vv_db != null).sort((a, b) => b.acquired_at - a.acquired_at);
  if (s2[0]) {
    const rising = s2[1] ? s2[0].ndvi - s2[1].ndvi >= 0.1 : false;
    if (s2[0].ndvi >= 0.5 && (rising || s2[0].ndwi == null || s2[0].ndwi >= 0))
      alerts.push({type: 'BLOOM_LIKELY', polygon_id: polyId, basis: 'S2 NDVI', value: s2[0].ndvi, observation_ids: [s2[0]._id, s2[1] && s2[1]._id].filter(Boolean), observed_at: s2[0].acquired_at});
  }
  if (s1[0] && s1[1]) {
    const dVV = s1[0].vv_db - s1[1].vv_db;
    if (dVV <= -3) alerts.push({type: 'HARVEST_OR_TILLAGE', polygon_id: polyId, basis: 'S1 VV drop (dB)', value: dVV, observation_ids: [s1[0]._id, s1[1]._id], observed_at: s1[0].acquired_at});
  }
  const spray = obs.filter(o => o.spray_event).sort((a, b) => b.acquired_at - a.acquired_at)[0];
  if (spray) alerts.push({type: 'SPRAY_REPORTED', polygon_id: polyId, basis: 'source-reported spray_event', value: spray.spray_event, observation_ids: [spray._id], observed_at: spray.acquired_at});
  return alerts;
}

/** Crop polygons within radius of an apiary + their latest observations and derived alerts. */
async function nearby(apiaryId, radiusKm = cfg.NEARBY_RADIUS_KM) {
  const a = await Apiary.findById(apiaryId).lean();
  if (!a) throw new ValidationError('apiary not found', 'NOT_FOUND');
  if (!a.location) throw new ValidationError('apiary has no GPS location', 'NO_LOCATION');
  const polys = await CropPolygon.find({centroid: {$geoWithin: {$centerSphere: [a.location.coordinates, radiusKm / 6371.0088]}}}).lean();
  const ids = polys.map(p => p._id);
  const obs = ids.length ? await SatObs.find({polygon_id: {$in: ids}}).sort({acquired_at: -1}).lean() : [];
  const by = {};
  obs.forEach(o => (by[o.polygon_id] = by[o.polygon_id] || []).push(o));
  return {
    apiary_id: apiaryId, radius_km: radiusKm,
    polygons: polys.map(p => ({id: p._id, crop: p.crop, geometry: p.geometry,
      distance_km: turf.distance(a.location.coordinates, p.centroid.coordinates),
      latest: (by[p._id] || []).slice(0, 4).map(o => ({id: o._id, sensor: o.sensor, acquired_at_utc: o.acquired_at.toISOString(), ndvi: o.ndvi, ndwi: o.ndwi, vv_db: o.vv_db, vh_db: o.vh_db})),
      // every cited observation travels with its own acquisition date
      alerts: deriveAlerts(p._id, by[p._id] || []).map(al => ({...al, observations: al.observation_ids.map(id => ({id,
        acquired_at_utc: by[p._id].find(o => o._id === id).acquired_at.toISOString()}))}))})),
  };
}

async function floweringZones() {
  const polys = await CropPolygon.find().lean();
  const out = [];
  for (const p of polys) {
    const last = await SatObs.findOne({polygon_id: p._id, sensor: 'S2', ndvi: {$ne: null}}).sort({acquired_at: -1}).lean();
    if ((last && last.ndvi >= 0.5) || p.flowering_hint) out.push(p);
  }
  return out;
}

/** Drone mission ingest + spatial intersection against apiary boundaries/areas and flowering crop zones. */
async function ingestDrone(m) {
  const at = parseTs(m.captured_at);
  if (!m.id || !at) throw new ValidationError('id and captured_at (with timezone) required');
  if (!isPolygon(m.bbox)) throw new ValidationError('bbox must be a closed GeoJSON Polygon');
  if (!(m.altitude_m > 0) || !(m.gsd_cm > 0)) throw new ValidationError('altitude_m and gsd_cm must be > 0');
  const overlaps = [];
  const apiaries = await Apiary.find({deleted: {$ne: true}, $or: [{boundary: {$geoIntersects: {$geometry: m.bbox}}}, {location: {$geoWithin: {$geometry: m.bbox}}}]}).lean();
  for (const a of apiaries) {
    // apiary footprint = its boundary, or a 100 m circle around its GPS point
    const shape = a.boundary || turf.circle(a.location.coordinates, 0.1, {units: 'kilometers'}).geometry;
    const inter = turf.intersect(turf.featureCollection([turf.feature(m.bbox), turf.feature(shape)]));
    if (inter) overlaps.push({kind: 'APIARY', id: a._id, area_m2: Math.round(turf.area(inter))});
  }
  for (const p of await floweringZones()) {
    const inter = turf.intersect(turf.featureCollection([turf.feature(m.bbox), turf.feature(p.geometry)]));
    if (inter) overlaps.push({kind: 'FLOWERING_CROP', id: p._id, area_m2: Math.round(turf.area(inter))});
  }
  await Drone.updateOne({_id: m.id}, {$set: {captured_at: at, altitude_m: m.altitude_m, gsd_cm: m.gsd_cm, bbox: m.bbox, ortho_url: m.ortho_url, overlaps}}, {upsert: true});
  return {id: m.id, captured_at_utc: at.toISOString(), overlaps, forage_overlap: overlaps.some(o => o.kind === 'FLOWERING_CROP') && overlaps.some(o => o.kind === 'APIARY')};
}

module.exports = {ingest, nearby, ingestDrone, deriveAlerts};
