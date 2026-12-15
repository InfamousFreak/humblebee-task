const fs = require('fs');
const path = require('path');
const router = require('express').Router();
const multer = require('multer');
const cfg = require('../config');
const {Media} = require('../models');

const dir = path.resolve(cfg.UPLOAD_DIR);
fs.mkdirSync(dir, {recursive: true});
const upload = multer({dest: dir, limits: {fileSize: 8 * 1024 * 1024, files: 1}});

/** PUT is idempotent: the same media id always yields the same stored file (retries never duplicate). */
router.put('/:id', upload.single('file'), async (req, res, next) => {
  try {
    const id = req.params.id;
    const existing = await Media.findById(id).lean();
    if (existing) { if (req.file) fs.unlink(req.file.path, () => {}); return res.json({url: existing.url, duplicate: true}); }
    if (!req.file) return res.status(422).json({error: 'file required'});
    const ext = (req.file.mimetype || '').includes('png') ? '.png' : '.jpg';
    const final = path.join(dir, `${id.replace(/[^a-zA-Z0-9-]/g, '')}${ext}`);
    fs.renameSync(req.file.path, final);
    const url = `/uploads/${path.basename(final)}`;
    try {
      await Media.create({_id: id, parent_type: req.body.parent_type, parent_id: req.body.parent_id,
        agent_id: req.get('X-Agent-Id'), path: final, url, size: req.file.size, mime: req.file.mimetype});
    } catch (e) { if (e.code !== 11000) throw e; }
    res.json({url});
  } catch (e) { next(e); }
});
module.exports = router;
