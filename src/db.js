// Speicher für die Warteliste.
// Mit DATABASE_URL -> PostgreSQL (Produktion, z. B. Coolify-Postgres).
// Ohne DATABASE_URL -> In-Memory (nur für lokale Tests, Daten gehen beim Neustart verloren).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS waitlist (
  id           BIGSERIAL PRIMARY KEY,
  email        TEXT NOT NULL UNIQUE,
  trades       TEXT,
  instruments  TEXT[] NOT NULL DEFAULT '{}',
  consent_text TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

function createPostgresStore(url) {
  // Wird erst im Container installiert (npm install), daher hier geladen.
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: url, max: 5 });

  return {
    kind: 'postgres',
    async init() {
      await pool.query(SCHEMA);
    },
    // Gibt true zurück, wenn neu eingetragen; false, wenn die E-Mail schon existierte.
    async add(entry) {
      const res = await pool.query(
        `INSERT INTO waitlist (email, trades, instruments, consent_text)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO NOTHING`,
        [entry.email, entry.trades, entry.instruments, entry.consentText]
      );
      return res.rowCount === 1;
    },
    async all() {
      const res = await pool.query(
        `SELECT email, trades, instruments, consent_text, created_at
         FROM waitlist ORDER BY created_at ASC`
      );
      return res.rows;
    },
    async count() {
      const res = await pool.query('SELECT count(*)::int AS n FROM waitlist');
      return res.rows[0].n;
    },
    async ping() {
      await pool.query('SELECT 1');
    },
    async close() {
      await pool.end();
    },
  };
}

function createMemoryStore() {
  const rows = new Map();
  return {
    kind: 'memory',
    async init() {},
    async add(entry) {
      if (rows.has(entry.email)) return false;
      rows.set(entry.email, {
        email: entry.email,
        trades: entry.trades,
        instruments: entry.instruments,
        consent_text: entry.consentText,
        created_at: new Date(),
      });
      return true;
    },
    async all() {
      return Array.from(rows.values());
    },
    async count() {
      return rows.size;
    },
    async ping() {},
    async close() {},
  };
}

function createStore() {
  const url = process.env.DATABASE_URL;
  return url ? createPostgresStore(url) : createMemoryStore();
}

module.exports = { createStore };
