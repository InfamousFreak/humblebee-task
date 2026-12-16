const cfg = require('../config');
const {Apiary, Hive, Inspection, Movement, Drone} = require('../models');
const sat = require('./satellite');

const DAY = 86400000;
const iso = d => (d ? new Date(d).toISOString() : null);
const day = d => (d ? iso(d).slice(0, 10) : null);

/**
 * Collect ONLY stored facts. Missing/stale layers become data_gaps; nothing about crops or
 * pesticides is ever written unless a fresh observation record backs it.
 */
async function buildContext({apiary_id, from, to, as_of}) {
  const asOf = as_of ? new Date(as_of) : new Date();
  const fromD = from ? new Date(from) : new Date(asOf.getTime() - 7 * DAY);
  const toD = to ? new Date(to) : asOf;
  const apiary = await Apiary.findById(apiary_id).lean();
  if (!apiary) return null;
  const hives = await Hive.find({apiary_id, deleted: {$ne: true}}).lean();
  const inspections = await Inspection.find({apiary_id, deleted: {$ne: true}, captured_at: {$gte: fromD, $lte: toD}}).sort({captured_at: 1}).lean();
  const movements = await Movement.find({$or: [{source_apiary_id: apiary_id}, {target_apiary_id: apiary_id}], dep_at: {$gte: fromD, $lte: toD}}).sort({dep_at: 1}).lean();
  let nearby = null;
  if (apiary.location) nearby = await sat.nearby(apiary_id);
  const drones = apiary.location ? await Drone.find({'overlaps.id': apiary_id}).sort({captured_at: -1}).limit(3).lean() : [];
  return {asOf, fromD, toD, apiary, hives, inspections, movements, nearby, drones};
}

function freshness(layer, items, asOf) {
  const latest = items.reduce((m, o) => (!m || o > m ? o : m), null);
  if (!latest) return {layer, reason: 'MISSING', last_observed_at: null};
  if (asOf - latest > cfg.STALE_DAYS * DAY) return {layer, reason: 'STALE', last_observed_at: iso(latest)};
  return null;
}

const GAP_TEXT = {
  SENTINEL_2: ['Sentinel-2 crop/bloom data', 'सेंटिनल-2 फसल/फूल डेटा'],
  SENTINEL_1: ['Sentinel-1 harvest/tillage data', 'सेंटिनल-1 कटाई/जुताई डेटा'],
  DRONE: ['Drone survey data', 'ड्रोन सर्वेक्षण डेटा'],
};
function gapEntry(g) {
  const [en, hi] = GAP_TEXT[g.layer];
  const when = g.last_observed_at ? g.last_observed_at.slice(0, 10) : null;
  return {...g,
    message_en: g.reason === 'MISSING' ? `${en} is missing; no crop or spray conditions are stated.` : `${en} is stale (last ${when}, > ${cfg.STALE_DAYS} days); no crop or spray conditions are stated.`,
    message_hi: g.reason === 'MISSING' ? `${hi} उपलब्ध नहीं है; फसल या कीटनाशक की स्थिति नहीं बताई गई है।` : `${hi} पुराना है (अंतिम ${when}, ${cfg.STALE_DAYS} दिन से अधिक); फसल या कीटनाशक की स्थिति नहीं बताई गई है।`};
}

/** Deterministic claim builder. Every claim carries sources [{type,id,observed_at}]. */
function templateClaims(ctx) {
  const claims = [], gaps = [];
  let n = 0;
  const add = (en, hi, sources) => claims.push({id: `c${++n}`, text_en: en, text_hi: hi, sources});

  for (const i of ctx.inspections) {
    const pests = i.pest_flags && i.pest_flags.length ? i.pest_flags.join(', ') : 'none';
    add(`Inspection ${i._id} on ${day(i.captured_at)}: hive ${i.hive_id}, queen ${i.queen_status}, ${i.frame_count} frames, brood ${i.brood_score}/10, pests ${pests}, harvested ${i.honey_kg_harvested} kg.${i.flags && i.flags.length ? ` Flags: ${i.flags.join(', ')}.` : ''}`,
      `निरीक्षण ${i._id} (${day(i.captured_at)}): छत्ता ${i.hive_id}, रानी ${i.queen_status}, ${i.frame_count} फ्रेम, ब्रूड ${i.brood_score}/10, कीट ${pests === 'none' ? 'कोई नहीं' : pests}, शहद ${i.honey_kg_harvested} किग्रा।`,
      [{type: 'inspection', id: i._id, observed_at: iso(i.captured_at)}]);
  }
  for (const m of ctx.movements) {
    add(`Movement ${m._id} on ${day(m.dep_at)}: ${m.moved_hive_ids.length} of ${m.expected_count} hives moved ${m.source_apiary_id} -> ${m.target_apiary_id}; ${m.arrived_count} counted on arrival.${m.flags.length ? ` Flags: ${m.flags.join(', ')}.` : ''}`,
      `स्थानांतरण ${m._id} (${day(m.dep_at)}): ${m.expected_count} में से ${m.moved_hive_ids.length} छत्ते ${m.source_apiary_id} से ${m.target_apiary_id} भेजे गए; पहुंचने पर ${m.arrived_count} गिने गए।`,
      [{type: 'movement', id: m._id, observed_at: iso(m.dep_at)}]);
  }

  const polys = ctx.nearby ? ctx.nearby.polygons : [];
  const latestOf = sensor => polys.flatMap(p => p.latest.filter(o => o.sensor === sensor).map(o => new Date(o.acquired_at_utc)));
  for (const [sensor, layer] of [['S2', 'SENTINEL_2'], ['S1', 'SENTINEL_1']]) {
    const g = freshness(layer, latestOf(sensor), ctx.asOf);
    if (g) { gaps.push(gapEntry(g)); continue; }
    for (const p of polys) {
      const o = p.latest.find(x => x.sensor === sensor);
      if (!o || ctx.asOf - new Date(o.acquired_at_utc) > cfg.STALE_DAYS * DAY) continue;
      if (sensor === 'S2') add(`Crop polygon ${p.id} (${p.crop}, ${p.distance_km.toFixed(1)} km away): Sentinel-2 NDVI ${o.ndvi} on ${o.acquired_at_utc.slice(0, 10)} (obs ${o.id}).`,
        `फसल क्षेत्र ${p.id} (${p.crop}, ${p.distance_km.toFixed(1)} किमी दूर): सेंटिनल-2 NDVI ${o.ndvi}, ${o.acquired_at_utc.slice(0, 10)} (अवलोकन ${o.id})।`, [{type: 'sat_obs', id: o.id, observed_at: o.acquired_at_utc}]);
      else add(`Crop polygon ${p.id}: Sentinel-1 VV ${o.vv_db} dB on ${o.acquired_at_utc.slice(0, 10)} (obs ${o.id}).`,
        `फसल क्षेत्र ${p.id}: सेंटिनल-1 VV ${o.vv_db} dB, ${o.acquired_at_utc.slice(0, 10)} (अवलोकन ${o.id})।`, [{type: 'sat_obs', id: o.id, observed_at: o.acquired_at_utc}]);
    }
    for (const p of polys) for (const a of p.alerts) {
      if (ctx.asOf - new Date(a.observed_at) > cfg.STALE_DAYS * DAY) continue;
      add(`Alert ${a.type} for polygon ${p.id} (${a.basis}: ${typeof a.value === 'number' ? a.value.toFixed(2) : JSON.stringify(a.value)}) observed ${day(a.observed_at)}.`,
        `अलर्ट ${a.type}, क्षेत्र ${p.id} (${a.basis}), दिनांक ${day(a.observed_at)}।`, a.observations.map(o => ({type: 'sat_obs', id: o.id, observed_at: o.acquired_at_utc})));
    }
  }
  const dg = freshness('DRONE', ctx.drones.map(d => d.captured_at), ctx.asOf);
  if (dg) gaps.push(gapEntry(dg));
  else for (const d of ctx.drones) {
    if (ctx.asOf - d.captured_at > cfg.STALE_DAYS * DAY) continue;
    const forage = d.overlaps.filter(o => o.kind === 'FLOWERING_CROP');
    add(`Drone mission ${d._id} on ${day(d.captured_at)} (GSD ${d.gsd_cm} cm) covers this apiary${forage.length ? ` and flowering crop zone(s) ${forage.map(f => f.id).join(', ')}` : ''}.`,
      `ड्रोन मिशन ${d._id} (${day(d.captured_at)}, GSD ${d.gsd_cm} सेमी) इस मधुमक्खी-स्थल को कवर करता है${forage.length ? ` और फूलों वाले क्षेत्र ${forage.map(f => f.id).join(', ')}` : ''}।`,
      [{type: 'drone', id: d._id, observed_at: iso(d.captured_at)}]);
  }
  return {claims, data_gaps: gaps};
}

/** Reject any claim whose cited records are not real, or that lacks an observation date. */
function enforceGrounding(claims, known) {
  const kept = [], dropped = [];
  for (const c of claims) {
    const good = Array.isArray(c.sources) && c.sources.length > 0 &&
      c.sources.every(s => s && known.has(`${s.type}:${s.id}`) && s.observed_at && !Number.isNaN(Date.parse(s.observed_at)));
    (good ? kept : dropped).push(c);
  }
  return {kept, dropped};
}

const SYSTEM = 'You write beekeeping shift briefs. Use ONLY the supplied claims. Reply with JSON {"summary_en":string,"summary_hi":string} ' +
  '(English and Hindi). Write one short plain-language sentence per claim that STATES ITS FACTS (hive condition, pests, honey, movement ' +
  'counts, satellite or drone findings) and ends with a citation in the form [record ID, YYYY-MM-DD], copying the ID and date exactly ' +
  'from that claim\'s sources. Never reply with only a list of IDs. Never add crop, weather or pesticide facts that are not in the claims.';

// Free-tier models are often briefly overloaded (503) or rate limited (429): try the next one.
const GEMINI_BACKUPS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];

async function askGemini(user, ms) {
  const deadline = Date.now() + ms;
  let busy;
  for (const model of [...new Set([cfg.GEMINI_MODEL, ...GEMINI_BACKUPS])]) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    // cap each attempt so one hung model cannot use up the whole budget
    const signal = AbortSignal.timeout(Math.min(left, Math.ceil(ms * 0.6)));
    try {
      return {model, text: await callGemini(model, user, signal)};
    } catch (e) {
      if (e.status !== 503 && e.status !== 429 && e.name !== 'TimeoutError') throw e;
      busy = e;
    }
  }
  throw busy;
}

async function callGemini(model, user, signal) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', signal, headers: {'x-goog-api-key': cfg.GEMINI_API_KEY, 'content-type': 'application/json'},
    body: JSON.stringify({systemInstruction: {parts: [{text: SYSTEM}]}, contents: [{role: 'user', parts: [{text: user}]}],
      generationConfig: {responseMimeType: 'application/json', temperature: 0}}),
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(`Gemini ${r.status} (${model}): ${j.error && j.error.message}`), {status: r.status});
  return j.candidates[0].content.parts.map(p => p.text || '').join('');
}

async function askClaude(user, ms) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal: AbortSignal.timeout(ms), headers: {'x-api-key': cfg.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
    body: JSON.stringify({model: cfg.ANTHROPIC_MODEL, max_tokens: 4000, system: SYSTEM, messages: [{role: 'user', content: user}]}),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Claude ${r.status}: ${j.error && j.error.message}`);
  return {model: cfg.ANTHROPIC_MODEL, text: j.content.map(c => c.text || '').join('')};
}

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** The LLM text is accepted only if it keeps every claim's citation and introduces no unknown ID. */
function keepsCitations(text, claims) {
  const allowed = new Set(claims.flatMap(c => [...c.text_en.match(UUIDS) || [], ...c.sources.map(s => s.id)]));
  return claims.every(c => c.sources.some(s => text.includes(s.id) && text.includes(s.observed_at.slice(0, 10)))) &&
    (text.match(UUIDS) || []).every(id => allowed.has(id));
}

/** Returns null (template is used) when no key is set, the call fails, or the text loses its grounding. */
async function llmSummary(base, ms) {
  if (!(cfg.GEMINI_API_KEY || cfg.ANTHROPIC_API_KEY) || !base.claims.length) return null;
  try {
    const {model, text: t} = await (cfg.GEMINI_API_KEY ? askGemini : askClaude)(JSON.stringify(base), ms);
    const out = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
    if (typeof out.summary_en !== 'string' || typeof out.summary_hi !== 'string') throw new Error('missing summary fields');
    if (!keepsCitations(out.summary_en, base.claims) || !keepsCitations(out.summary_hi, base.claims)) throw new Error('summary dropped or invented citations');
    return {...out, model};
  } catch (e) {
    console.warn(`LLM brief not used, falling back to template: ${e.message}`);
    return null;
  }
}

async function generateBrief(params, {llmTimeoutMs = 30000} = {}) {
  const ctx = await buildContext(params);
  if (!ctx) return null;
  const base = templateClaims(ctx);
  const known = new Set([
    ...ctx.inspections.map(i => `inspection:${i._id}`), ...ctx.movements.map(m => `movement:${m._id}`), ...ctx.drones.map(d => `drone:${d._id}`),
    ...(ctx.nearby ? ctx.nearby.polygons.flatMap(p => [...p.latest, ...p.alerts.flatMap(a => a.observations)].map(o => `sat_obs:${o.id}`)) : []),
  ]);
  const {kept, dropped} = enforceGrounding(base.claims, known);
  let en = kept.map(c => c.text_en).join('\n'), hi = kept.map(c => c.text_hi).join('\n');
  if (!kept.length) { en = 'No recorded activity in this period.'; hi = 'इस अवधि में कोई दर्ज गतिविधि नहीं।'; }
  const gapsEn = base.data_gaps.map(g => g.message_en).join('\n'), gapsHi = base.data_gaps.map(g => g.message_hi).join('\n');
  let generator = 'template';
  const llm = await llmSummary({claims: kept, data_gaps: base.data_gaps}, llmTimeoutMs);
  if (llm) { en = llm.summary_en; hi = llm.summary_hi; generator = llm.model; }
  return {
    apiary_id: params.apiary_id, period: {from: iso(ctx.fromD), to: iso(ctx.toD)}, as_of: iso(ctx.asOf), generator,
    summary_en: [en, gapsEn].filter(Boolean).join('\n'), summary_hi: [hi, gapsHi].filter(Boolean).join('\n'),
    claims: kept, dropped_ungrounded: dropped.length, data_gaps: base.data_gaps,
  };
}

/** Short brief attached to a freshly-synced inspection. */
async function inspectionBrief(insp) {
  const b = await generateBrief({apiary_id: insp.apiary_id, from: new Date(insp.captured_at.getTime() - 1000), to: new Date(insp.captured_at.getTime() + 1000), as_of: insp.captured_at}, {llmTimeoutMs: 8000}); // the phone is waiting on this sync
  if (!b) return undefined;
  return {text_en: b.summary_en, text_hi: b.summary_hi, data_gaps: b.data_gaps, claim_count: b.claims.length};
}

module.exports = {generateBrief, inspectionBrief, enforceGrounding, templateClaims};
