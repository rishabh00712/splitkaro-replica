const crypto = require('crypto');
const db = require('./db');

const hash = (text) =>
  crypto.createHmac('sha256', process.env.OTP_SECRET).update(text).digest('hex');

async function requireLogin(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const { rows } = await db.query(
    'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()',
    [hash(token)]
  );
  if (!rows.length) return res.status(401).json({ message: 'Please login again' });
  req.userId = rows[0].user_id;
  next();
}

module.exports = { hash, requireLogin };