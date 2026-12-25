const router = require('express').Router();
const crypto = require('crypto');
const db = require('../db');
const { hash } = require('../middleware');

const cleanEmail = (email) => String(email || '').trim().toLowerCase();

async function sendOtpEmail(email, otp) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'Split Bill', email: process.env.SENDER_EMAIL },
      to: [{ email }],
      subject: 'Your Split Bill OTP',
      textContent: `Your OTP is ${otp}. It is valid for 5 minutes.`,
    }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}

router.post('/send-otp', async (req, res) => {
  const email = cleanEmail(req.body?.email);
  if (!email.includes('@')) return res.status(400).json({ message: 'Enter a valid email' });

  // one OTP per minute
  const recent = await db.query(
    "SELECT 1 FROM otps WHERE email = $1 AND expires_at > now() + interval '4 minutes'",
    [email]
  );
  if (recent.rows.length) {
    return res.status(429).json({ message: 'Wait 1 minute, then try again' });
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  await db.query(
    `INSERT INTO otps (email, otp_hash, expires_at)
     VALUES ($1, $2, now() + interval '5 minutes')
     ON CONFLICT (email) DO UPDATE
     SET otp_hash = EXCLUDED.otp_hash, expires_at = EXCLUDED.expires_at`,
    [email, hash(email + otp)]
  );

  try {
    await sendOtpEmail(email, otp);
  } catch (err) {
    await db.query('DELETE FROM otps WHERE email = $1', [email]);
    throw err;
  }
  res.json({ message: 'OTP sent' });
});

router.post('/verify-otp', async (req, res) => {
  const email = cleanEmail(req.body?.email);
  const otp = String(req.body?.otp || '');

  // delete on success, so an OTP works only once
  const match = await db.query(
    'DELETE FROM otps WHERE email = $1 AND otp_hash = $2 AND expires_at > now() RETURNING email',
    [email, hash(email + otp)]
  );
  if (!match.rows.length) return res.status(400).json({ message: 'Wrong or expired OTP' });

  // existing email: same user. new email: new user id
  const { rows } = await db.query(
    `INSERT INTO users (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id, name, email`,
    [email]
  );
  const user = rows[0];

  const token = crypto.randomBytes(32).toString('hex');
  await db.query(
    "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '30 days')",
    [user.id, hash(token)]
  );
  res.json({ token, user });
});

module.exports = router;