const express = require('express');
const router = express.Router();
const universities = require('../data/universities.json');

// GET /api/universities?country=UK&q=oxford&limit=6
router.get('/', (req, res) => {
  const { country, q, limit = 10 } = req.query;
  if (!country) return res.status(400).json({ ok: false, message: 'country is required' });

  const list = universities[country] || [];
  let result = list;

  if (q && q.trim()) {
    const s = q.trim().toLowerCase();
    result = list.filter(u => u.toLowerCase().includes(s));
  }
  res.json({ ok: true, total: result.length, data: result.slice(0, Number(limit)) });
});

module.exports = router;
