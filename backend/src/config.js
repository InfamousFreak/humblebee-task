require('dotenv').config();
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
module.exports = {
  PORT: num(process.env.PORT, 4000),
  MONGODB_URI: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/apiary',
  UPLOAD_DIR: process.env.UPLOAD_DIR || './uploads',
  CLOCK_SKEW_TOLERANCE_MS: num(process.env.CLOCK_SKEW_TOLERANCE_MS, 5 * 60 * 1000),
  SYNC_CONCURRENCY: num(process.env.SYNC_CONCURRENCY, 4),
  MAX_BATCH_OPS: num(process.env.MAX_BATCH_OPS, 100),
  STALE_DAYS: num(process.env.STALE_DAYS, 10),
  NEARBY_RADIUS_KM: num(process.env.NEARBY_RADIUS_KM, 3),
  FAIL_MEDIA_UPLOAD: num(process.env.FAIL_MEDIA_UPLOAD, 0),
  TRAVEL_MAX_KM: 80,
  TRAVEL_WINDOW_MS: 15 * 60 * 1000,
  IN_PROGRESS_STALE_MS: 30 * 1000,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || '',
  ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
};
