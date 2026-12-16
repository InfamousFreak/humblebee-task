const express = require('express');
const cors = require('cors');
const path = require('path');
const cfg = require('./config');

function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({limit: '5mb'}));
  app.use('/uploads', express.static(path.resolve(cfg.UPLOAD_DIR)));
  app.get('/health', (req, res) => res.json({ok: true}));
  app.use('/api/sync', require('./routes/sync'));
  app.use('/api/media', require('./routes/media'));
  app.use('/api/briefs', require('./routes/briefs'));
  app.use('/api/admin', require('./routes/admin'));
  app.use('/api', require('./routes/geo'));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err && err.code === 'VALIDATION_ERROR') return res.status(422).json({error: err.message});
    if (err && err.code === 'NOT_FOUND') return res.status(404).json({error: err.message});
    if (err && err.code === 'NO_LOCATION') return res.status(422).json({error: err.message});
    if (err && err.status >= 400 && err.status < 500) return res.status(err.status).json({error: 'invalid request body'});
    console.error(err);
    res.status(500).json({error: 'internal error'});
  });
  return app;
}
module.exports = {createApp};
