const router = require('express').Router();
const db = require('../db');

router.get('/users', async (req, res) => {
  const search = String(req.query.search || '').trim();
  const { rows } = await db.query(
    `SELECT u.id, u.name,
       CASE
         WHEN f.status = 'accepted' THEN 'friend'
         WHEN f.status = 'pending' AND f.sender_id = $1 THEN 'sent'
         WHEN f.status = 'pending' THEN 'received'
         ELSE 'none'
       END AS status
     FROM users u
     LEFT JOIN friendships f
       ON (f.sender_id = u.id AND f.receiver_id = $1)
       OR (f.receiver_id = u.id AND f.sender_id = $1)
     WHERE u.id <> $1 AND u.name IS NOT NULL
       AND (($2 = '' AND f.status IN ('accepted', 'pending')) OR u.id::text = $2)
     ORDER BY u.name`,
    [req.userId, search]
  );
  res.json({ users: rows });
});

// send request
router.post('/:userId', async (req, res) => {
  const other = Number(req.params.userId);
  if (!Number.isInteger(other) || other === req.userId) {
    return res.status(400).json({ message: 'Invalid user' });
  }
  await db.query(
    `INSERT INTO friendships (sender_id, receiver_id) VALUES ($1, $2)
     ON CONFLICT ((LEAST(sender_id, receiver_id)), (GREATEST(sender_id, receiver_id)))
     DO UPDATE SET sender_id = EXCLUDED.sender_id, receiver_id = EXCLUDED.receiver_id,
       status = 'pending', created_at = now()
     WHERE friendships.status = 'rejected'`,
    [req.userId, other]
  );
  res.json({ message: 'Request sent' });
});

router.put('/:userId/accept', async (req, res) => {
  await db.query(
    `UPDATE friendships SET status = 'accepted'
     WHERE sender_id = $1 AND receiver_id = $2 AND status = 'pending'`,
    [Number(req.params.userId), req.userId]
  );
  res.json({ message: 'Accepted' });
});

// unfriend, reject or cancel
router.delete('/:userId', async (req, res) => {
  await db.query(
    `DELETE FROM friendships
     WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)`,
    [req.userId, Number(req.params.userId)]
  );
  res.json({ message: 'Removed' });
});

module.exports = router;