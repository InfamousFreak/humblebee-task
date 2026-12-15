const R = 6371.0088;
const rad = d => (d * Math.PI) / 180;

/** Great-circle distance in km. */
function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const TZ = /(Z|[+-]\d{2}:?\d{2})$/i;
/**
 * Strict timestamp parse: an explicit offset or Z is REQUIRED. A bare "2026-06-01T10:00:00" would be
 * interpreted in the server's local zone and silently drift, so it is rejected instead.
 * Always returns a Date (an absolute instant = UTC internally).
 */
function parseTs(s) {
  if (typeof s !== 'string' || !TZ.test(s.trim())) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

const validLat = v => typeof v === 'number' && v >= -90 && v <= 90;
const validLng = v => typeof v === 'number' && v >= -180 && v <= 180;

/** Run fn over items with at most `limit` in flight (no unbounded Promise.all). */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); }
  };
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return out;
}

module.exports = {haversineKm, parseTs, validLat, validLng, mapLimit};
