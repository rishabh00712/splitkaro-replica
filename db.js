const { Pool } = require('pg');

const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,                       // connections per server instance
  idleTimeoutMillis: 30000,      // close unused connections after 30s
  connectionTimeoutMillis: 10000 // fail instead of waiting forever
});

db.on('error', (err) => console.error('DB error:', err));

module.exports = db;