const mongoose = require('mongoose');
const cfg = require('./config');
const {createApp} = require('./app');

(async () => {
  await mongoose.connect(cfg.MONGODB_URI);
  await Promise.all(Object.values(mongoose.models).map(m => m.init())); // build indexes (incl. 2dsphere)
  createApp().listen(cfg.PORT, () => console.log(`API on :${cfg.PORT}`));
})().catch(e => { console.error(e); process.exit(1); });
