const router = require('express').Router();
const cfg = require('../config');
const {processBatch} = require('../services/sync');
const {inspectionBrief} = require('../services/brief');

router.post('/batch', async (req, res, next) => {
  try {
    const ops = req.body && req.body.operations;
    if (!Array.isArray(ops)) return res.status(422).json({error: 'operations must be an array'});
    if (ops.length > cfg.MAX_BATCH_OPS) return res.status(413).json({error: `max ${cfg.MAX_BATCH_OPS} operations per batch`});
    const results = await processBatch(req.body, {briefFor: inspectionBrief});
    res.json({results}); // always 200 at HTTP level: outcomes are per item
  } catch (e) { next(e); }
});
module.exports = router;
