const router = require('express').Router({ mergeParams: true });
const db = require('../db');
const { minTransactions, greedy } = require('../settle');

const bad = (res, message) => res.status(400).json({ message });

// only members can use these routes
router.use(async (req, res, next) => {
  const groupId = Number(req.params.groupId);
  if (!Number.isInteger(groupId)) return res.status(404).json({ message: 'Group not found' });
  const { rows } = await db.query(
    `SELECT g.* FROM expense_groups g
     JOIN group_members m ON m.group_id = g.id
     WHERE g.id = $1 AND m.user_id = $2`,
    [groupId, req.userId]
  );
  if (!rows.length) return res.status(404).json({ message: 'Group not found' });
  req.group = rows[0];
  next();
});

async function getBalances(groupId) {
  const { rows } = await db.query(
    `WITH x AS (
       SELECT p.user_id, p.amount_paise AS paid, 0 AS share, 0 AS sent, 0 AS received
       FROM expense_payers p JOIN expenses e ON e.id = p.expense_id WHERE e.group_id = $1
       UNION ALL
       SELECT s.user_id, 0, s.amount_paise, 0, 0
       FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.group_id = $1
       UNION ALL
       SELECT from_user, 0, 0, amount_paise, 0 FROM payments
       WHERE group_id = $1 AND status <> 'rejected'
       UNION ALL
       SELECT to_user, 0, 0, 0, amount_paise FROM payments
       WHERE group_id = $1 AND status <> 'rejected'
     )
     SELECT u.id, u.name,
       COALESCE(SUM(x.paid), 0) AS paid, COALESCE(SUM(x.share), 0) AS share,
       COALESCE(SUM(x.sent), 0) AS sent, COALESCE(SUM(x.received), 0) AS received
     FROM group_members m
     JOIN users u ON u.id = m.user_id
     LEFT JOIN x ON x.user_id = m.user_id
     WHERE m.group_id = $1
     GROUP BY u.id, u.name
     ORDER BY u.name`,
    [groupId]
  );
  return rows.map((r) => {
    const paid = Number(r.paid), share = Number(r.share);
    const sent = Number(r.sent), received = Number(r.received);
    return { id: r.id, name: r.name, paid, share, sent, received,
      balance: paid - share + sent - received };
  });
}

// balances, payments, plan and "my" amount with each member
async function getSheet(group, me) {
  const balances = await getBalances(group.id);

  const payments = await db.query(
    `SELECT p.id, p.amount_paise AS amount, p.created_at, p.status,
       p.from_user, p.to_user, f.name AS paid_by, t.name AS paid_to
     FROM payments p
     JOIN users f ON f.id = p.from_user
     JOIN users t ON t.id = p.to_user
     WHERE p.group_id = $1`,
    [group.id]
  );

  // net amount of each person in each expense
  const nets = await db.query(
    `SELECT x.expense_id, x.user_id, SUM(x.amount) AS net FROM (
       SELECT expense_id, user_id, amount_paise AS amount FROM expense_payers
       UNION ALL
       SELECT expense_id, user_id, -amount_paise FROM expense_shares
     ) x JOIN expenses e ON e.id = x.expense_id
     WHERE e.group_id = $1
     GROUP BY x.expense_id, x.user_id
     ORDER BY x.expense_id, x.user_id`,
    [group.id]
  );

  const byExpense = {};
  for (const r of nets.rows) {
    (byExpense[r.expense_id] ||= []).push({ id: r.user_id, balance: Number(r.net) });
  }
  const direct = Object.values(byExpense).flatMap((list) => greedy(list));
  for (const p of payments.rows) {
    if (p.status !== 'rejected') {
      direct.push({ from: p.to_user, to: p.from_user, amount: Number(p.amount) });
    }
  }

  const myAmounts = (list) => {
    const result = {};
    for (const t of list) {
      if (t.to === me) result[t.from] = (result[t.from] || 0) + t.amount;
      if (t.from === me) result[t.to] = (result[t.to] || 0) - t.amount;
    }
    return result;
  };

  const plan = minTransactions(balances);
  const settled = balances.every((b) => b.balance === 0);
  let mine = settled ? {} : myAmounts(group.settle_on ? plan : direct);

  // safety: the sheet must always add up to my balance
  const myBalance = balances.find((b) => b.id === me).balance;
  const total = balances.reduce((sum, b) => sum + (b.id === me ? 0 : mine[b.id] || 0), 0);
  if (total !== myBalance) mine = myAmounts(plan);

  return { balances, payments: payments.rows, plan, mine };
}

async function areMembers(groupId, ids) {
  const { rows } = await db.query(
    'SELECT count(*) FROM group_members WHERE group_id = $1 AND user_id = ANY($2::int[])',
    [groupId, ids]
  );
  return Number(rows[0].count) === new Set(ids).size;
}

// everything about one group
router.get('/', async (req, res) => {
  const id = req.group.id;
  const { balances, payments, plan, mine } = await getSheet(req.group, req.userId);

  const expenses = await db.query(
    `SELECT e.id, e.title, e.total_paise AS amount, e.created_at, c.name AS added_by,
       (SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'amount', p.amount_paise))
        FROM expense_payers p JOIN users u ON u.id = p.user_id
        WHERE p.expense_id = e.id) AS payers,
       (SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'amount', s.amount_paise))
        FROM expense_shares s JOIN users u ON u.id = s.user_id
        WHERE s.expense_id = e.id) AS shares
     FROM expenses e
     JOIN users c ON c.id = e.created_by
     WHERE e.group_id = $1`,
    [id]
  );

  const feed = [
    ...expenses.rows.map((r) => ({ ...r, type: 'expense' })),
    ...payments.map((r) => ({ ...r, type: 'payment' })),
  ].sort((a, b) => b.created_at - a.created_at);

  res.json({
        group: { id, name: req.group.name, type: req.group.type, createdBy: req.group.created_by,
      settleOn: req.group.settle_on },
    members: balances.map((b) => ({ id: b.id, name: b.name })),
    balances,
    myBalances: balances.filter((b) => b.id !== req.userId)
      .map((b) => ({ id: b.id, name: b.name, amount: mine[b.id] || 0 })),
    plan: req.group.settle_on ? plan : [],
    feed,
  });
});

// any member can add their own friends
router.post('/members', async (req, res) => {
  const ids = [...new Set((req.body?.userIds || []).map(Number))];
  if (!ids.length || !ids.every(Number.isInteger)) return bad(res, 'Select friends');

  const check = await db.query(
    `SELECT count(*) FROM friendships WHERE status = 'accepted'
     AND ((sender_id = $1 AND receiver_id = ANY($2::int[]))
       OR (receiver_id = $1 AND sender_id = ANY($2::int[])))`,
    [req.userId, ids]
  );
  if (Number(check.rows[0].count) !== ids.length) return bad(res, 'You can add only your friends');

  await db.query(
    `INSERT INTO group_members (group_id, user_id)
     SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
    [req.group.id, ids]
  );
  res.json({ message: 'Added' });
});

router.post('/expenses', async (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 150);
  const { total, payers, shares, splitType } = req.body || {};

  const valid = (list, min) =>
    Array.isArray(list) && list.length > 0 &&
    list.every((x) => x && Number.isInteger(x.userId) && Number.isInteger(x.amount) && x.amount >= min) &&
    new Set(list.map((x) => x.userId)).size === list.length &&
    list.reduce((sum, x) => sum + x.amount, 0) === total;

  if (!title || !Number.isInteger(total) || total <= 0) return bad(res, 'Enter title and amount');
  if (!['equal', 'exact'].includes(splitType)) return bad(res, 'Invalid split');
  if (!valid(payers, 1)) return bad(res, 'Paid amounts must match the total');
  if (!valid(shares, 0)) return bad(res, 'Split amounts must match the total');
  if (!(await areMembers(req.group.id, [...payers, ...shares].map((x) => x.userId)))) {
    return bad(res, 'Only group members can be selected');
  }

  // all rows are saved, or none
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO expenses (group_id, title, total_paise, split_type, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [req.group.id, title, total, splitType, req.userId]
    );
    for (const p of payers) {
      await client.query(
        'INSERT INTO expense_payers (expense_id, user_id, amount_paise) VALUES ($1, $2, $3)',
        [rows[0].id, p.userId, p.amount]
      );
    }
    for (const s of shares) {
      await client.query(
        'INSERT INTO expense_shares (expense_id, user_id, amount_paise) VALUES ($1, $2, $3)',
        [rows[0].id, s.userId, s.amount]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  res.json({ message: 'Expense added' });
});

// "I paid": only to someone you owe, and not more than that
router.post('/payments', async (req, res) => {
  const { toUser, amount } = req.body || {};
  if (!Number.isInteger(toUser) || toUser === req.userId) return bad(res, 'Select a member');
  if (!Number.isInteger(amount) || amount <= 0) return bad(res, 'Enter an amount');
  if (!(await areMembers(req.group.id, [toUser]))) return bad(res, 'Not a group member');

  const { mine } = await getSheet(req.group, req.userId);
  const owe = -(mine[toUser] || 0);
  if (owe <= 0) return bad(res, 'Inko tumko kuch nahi dena');
  if (amount > owe) return bad(res, `Max ₹${(owe / 100).toFixed(2)} de sakte ho`);

  await db.query(
    'INSERT INTO payments (group_id, from_user, to_user, amount_paise) VALUES ($1, $2, $3, $4)',
    [req.group.id, req.userId, toUser, amount]
  );
  res.json({ message: 'Payment saved' });
});

// receiver says the money did not arrive
router.put('/payments/:paymentId/reject', async (req, res) => {
  const { rowCount } = await db.query(
    `UPDATE payments p SET status = 'rejected'
     WHERE p.id = $1 AND p.group_id = $2 AND p.to_user = $3
       AND EXISTS (SELECT 1 FROM group_members m
                   WHERE m.group_id = p.group_id AND m.user_id = p.from_user)`,
    [Number(req.params.paymentId), req.group.id, req.userId]
  );
  if (!rowCount) return bad(res, 'Cannot reject this payment');
  res.json({ message: 'Rejected' });
});

// creator turns on the settlement plan for everyone
router.post('/settle', async (req, res) => {
  if (req.group.created_by !== req.userId) {
    return res.status(403).json({ message: 'Only the creator can do this' });
  }
  await db.query('UPDATE expense_groups SET settle_on = true WHERE id = $1', [req.group.id]);
  res.json({ message: 'Plan created' });
});

router.post('/leave', async (req, res) => {
  if (req.group.created_by === req.userId) return bad(res, 'Creator cannot leave. Delete the group');
  const me = (await getBalances(req.group.id)).find((b) => b.id === req.userId);
  if (me.balance !== 0) return bad(res, 'Settle your balance first');
  await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2',
    [req.group.id, req.userId]);
  res.json({ message: 'You left the group' });
});

module.exports = router;