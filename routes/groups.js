const router = require('express').Router();
const db = require('../db');

router.get('/', async (req, res) => {
  const { rows } = await db.query(
    `SELECT g.id, g.name, g.type, g.created_by,
       string_agg(u.name, ', ' ORDER BY u.name) AS members
     FROM expense_groups g
     JOIN group_members mine ON mine.group_id = g.id AND mine.user_id = $1
     JOIN group_members m ON m.group_id = g.id
     JOIN users u ON u.id = m.user_id
     GROUP BY g.id
     ORDER BY g.id DESC`,
    [req.userId]
  );
  res.json({ groups: rows });
});

router.post('/', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const type = ['trip', 'home', 'couple', 'other'].includes(req.body?.type) ? req.body.type : 'other';
  const ids = [...new Set((req.body?.memberIds || []).map(Number))]
    .filter((id) => id !== req.userId);
  if (!name) return res.status(400).json({ message: 'Group name is required' });

  const check = await db.query(
    `SELECT count(*) FROM friendships WHERE status = 'accepted'
     AND ((sender_id = $1 AND receiver_id = ANY($2::int[]))
       OR (receiver_id = $1 AND sender_id = ANY($2::int[])))`,
    [req.userId, ids]
  );
  if (Number(check.rows[0].count) !== ids.length) {
    return res.status(400).json({ message: 'You can add only your friends' });
  }

  const { rows } = await db.query(
    `WITH g AS (
       INSERT INTO expense_groups (name, type, created_by) VALUES ($1, $2, $3) RETURNING id
     )
     INSERT INTO group_members (group_id, user_id)
     SELECT g.id, unnest($4::int[]) FROM g
     RETURNING group_id`,
    [name, type, req.userId, [req.userId, ...ids]]
  );
  res.json({ id: rows[0].group_id });
});

router.delete('/:groupId', async (req, res) => {
  const groupId = Number(req.params.groupId);
  const group = await db.query(
    'SELECT 1 FROM expense_groups WHERE id = $1 AND created_by = $2',
    [groupId, req.userId]
  );
  if (!group.rows.length) {
    return res.status(403).json({ message: 'Only the creator can delete' });
  }

  const pending = await db.query(
    `SELECT user_id FROM (
       SELECT p.user_id, p.amount_paise AS amount
       FROM expense_payers p JOIN expenses e ON e.id = p.expense_id WHERE e.group_id = $1
       UNION ALL
       SELECT s.user_id, -s.amount_paise
       FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.group_id = $1
       UNION ALL
       SELECT from_user, amount_paise FROM payments
       WHERE group_id = $1 AND status <> 'rejected'
       UNION ALL
       SELECT to_user, -amount_paise FROM payments
       WHERE group_id = $1 AND status <> 'rejected'
     ) t
     GROUP BY user_id HAVING SUM(amount) <> 0`,
    [groupId]
  );
  if (pending.rows.length) {
    return res.status(400).json({ message: 'Settle all payments first' });
  }

  await db.query('DELETE FROM expense_groups WHERE id = $1', [groupId]);
  res.json({ message: 'Group deleted' });
});

module.exports = router;