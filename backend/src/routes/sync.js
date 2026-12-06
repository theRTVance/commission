const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { stampsFor } = require('../utils/syncStamps');

const router = express.Router();

// GET /api/sync/stamps — {"<userId>": "<ISO>"}; compare per user, reload only on change.
// No DB query. Express adds a weak ETag to res.json and answers If-None-Match with 304.
router.get('/stamps', requireAuth, (req, res) => {
  res.set('Cache-Control', 'private, no-cache');
  res.json(stampsFor(req.user));
});

module.exports = router;
