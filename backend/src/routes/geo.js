const router = require('express').Router();
const sat = require('../services/satellite');
const cfg = require('../config');
const {ValidationError} = require('../services/validate');

router.post('/satellite/ingest', async (req, res, next) => { try { res.json(await sat.ingest(req.body || {})); } catch (e) { next(e); } });
router.post('/drone/ingest', async (req, res, next) => { try { res.status(201).json(await sat.ingestDrone(req.body || {})); } catch (e) { next(e); } });
router.get('/apiaries/:id/nearby', async (req, res, next) => {
  try {
    const r = Number(req.query.radius_km ?? cfg.NEARBY_RADIUS_KM);
    if (!(r > 0 && r <= 50)) throw new ValidationError('radius_km must be in (0, 50]');
    res.json(await sat.nearby(req.params.id, r));
  } catch (e) { next(e); }
});
module.exports = router;
