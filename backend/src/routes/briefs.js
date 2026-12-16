const router = require('express').Router();
const {generateBrief} = require('../services/brief');

router.post('/generate', async (req, res, next) => {
  try {
    const {apiary_id, from, to, as_of} = req.body || {};
    if (!apiary_id) return res.status(422).json({error: 'apiary_id required'});
    if ([from, to, as_of].some(d => d != null && Number.isNaN(Date.parse(d)))) return res.status(422).json({error: 'from, to and as_of must be ISO-8601 dates'});
    const b = await generateBrief({apiary_id, from, to, as_of});
    if (!b) return res.status(404).json({error: 'apiary not found'});
    res.json(b);
  } catch (e) { next(e); }
});
module.exports = router;
