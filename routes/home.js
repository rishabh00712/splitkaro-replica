const router = require('express').Router();
const db = require('../db');

router.get('/', async (req, res) => {
  const { rows } = await db.query('SELECT id, name, email FROM users WHERE id = $1', [req.userId]);
  res.json({ user: rows[0] });
});

router.put('/', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 100);
  if (!name) return res.status(400).json({ message: 'Name is required' });
  const { rows } = await db.query(
    'UPDATE users SET name = $1 WHERE id = $2 RETURNING id, name, email',
    [name, req.userId]
  );
  res.json({ user: rows[0] });
});

module.exports = router;