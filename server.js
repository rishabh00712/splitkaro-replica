try {
  process.loadEnvFile(__dirname + '/.env'); // must stay first
} catch (err) {
  if (err.code !== 'ENOENT') throw err; // no .env file on Render
}

const express = require('express');
const db = require('./db');
const { requireLogin } = require('./middleware');

for (const key of ['DATABASE_URL', 'BREVO_API_KEY', 'SENDER_EMAIL', 'OTP_SECRET']) {
  if (!process.env[key]) {
    console.error(`Missing environment variable: ${key}`);
    process.exit(1);
  }
}

const app = express();
app.use(express.json());

app.get('/', (req, res) => res.json({ message: 'Server is running' }));
app.use('/auth', require('./routes/auth'));
app.use('/home', requireLogin, require('./routes/home'));
app.use('/friends', requireLogin, require('./routes/friends'));
app.use('/groups', requireLogin, require('./routes/groups'));           // groups.js
app.use('/groups/:groupId', requireLogin, require('./routes/group'));   // group.js

app.use((err, req, res, next) => {
  console.error('ERROR on', req.method, req.originalUrl, err);
  res.status(500).json({ message: 'Server error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Server running on port', PORT);

  // Keep-alive: ping ourselves every 10 minutes
  const url = process.env.RENDER_EXTERNAL_URL; // set by Render automatically
  if (url) {
    setInterval(() => {
      fetch(url).catch((err) => console.error('Keep-alive failed:', err.message));
    }, 10 * 60 * 1000);
  }
});

db.query('SELECT 1').catch((err) => console.error('Database failed:', err));