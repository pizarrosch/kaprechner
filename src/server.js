// KAPrechner – kleiner Node-Server ohne Framework.
// Liefert die statische Website aus und nimmt Wartelisten-Einträge an.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MAX_BODY_BYTES = 4 * 1024;

// Text der Einwilligung, wie er beim Eintragen auf der Seite stand (Nachweis).
const CONSENT_TEXT =
  'Ich möchte per E-Mail informiert werden, sobald KAPrechner startet. Abmeldung jederzeit möglich. (v2, 2026-12)';

const TRADE_BUCKETS = new Set(['', 'lt20', '20-100', '100-500', 'gt500']);
const INSTRUMENTS = new Set(['aktien', 'etfs', 'optionen', 'anleihen', 'devisen']);
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const store = createStore();

// --- Einfaches Rate-Limit pro IP (im Speicher, IP wird nicht gespeichert) ---
const hits = new Map();
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 20;
function rateLimited(ip) {
  const now = Date.now();
  const key = crypto.createHash('sha256').update(ip || '').digest('hex');
  const list = (hits.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  list.push(now);
  hits.set(key, list);
  return list.length > RATE_MAX;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) {
    if (list.every((t) => now - t >= RATE_WINDOW_MS)) hits.delete(k);
  }
}, RATE_WINDOW_MS).unref();

function clientIp(req) {
  // Hinter dem Coolify-Proxy (Traefik/Caddy) steht die echte IP in X-Forwarded-For.
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true; // weiterlesen, aber verwerfen, damit wir sauber 413 antworten können
        if (size > 256 * 1024) req.destroy(); // absurd große Anfragen hart abbrechen
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('too large'), { status: 413 }));
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

async function handleWaitlist(req, res) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
    return sendJson(res, 415, { error: 'Ungültige Anfrage.' });
  }
  if (rateLimited(clientIp(req))) {
    return sendJson(res, 429, { error: 'Zu viele Versuche. Bitte warte ein paar Minuten.' });
  }

  let data;
  try {
    data = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, e.status || 400, { error: 'Ungültige Anfrage.' });
  }
  if (!data || typeof data !== 'object') return sendJson(res, 400, { error: 'Ungültige Anfrage.' });

  // Honeypot: Bots füllen das versteckte Feld aus -> so tun, als ob alles geklappt hätte.
  if (typeof data.website === 'string' && data.website.trim() !== '') {
    return sendJson(res, 200, { ok: true });
  }

  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 254) {
    return sendJson(res, 400, { error: 'Bitte gib eine gültige E-Mail-Adresse ein.' });
  }
  if (data.consent !== true) {
    return sendJson(res, 400, { error: 'Bitte bestätige die Einwilligung.' });
  }
  const trades = typeof data.trades === 'string' && TRADE_BUCKETS.has(data.trades) ? data.trades : '';
  const instruments = Array.isArray(data.instruments)
    ? [...new Set(data.instruments.filter((i) => typeof i === 'string' && INSTRUMENTS.has(i)))]
    : [];

  try {
    await store.add({ email, trades: trades || null, instruments, consentText: CONSENT_TEXT });
  } catch (e) {
    console.error('waitlist insert failed:', e.message);
    return sendJson(res, 500, { error: 'Da ist etwas schiefgelaufen. Bitte versuche es später erneut.' });
  }
  // Gleiche Antwort für neue und bereits eingetragene Adressen (verrät nicht, wer drauf steht).
  return sendJson(res, 200, { ok: true });
}

function checkAdmin(req) {
  if (!ADMIN_PASSWORD) return false; // Ohne Passwort ist der Admin-Bereich gesperrt.
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const [user, ...rest] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
  const pass = rest.join(':');
  const a = Buffer.from(`${user}:${pass}`);
  const b = Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function csvCell(v) {
  let s = v == null ? '' : Array.isArray(v) ? v.join('|') : v instanceof Date ? v.toISOString() : String(v);
  // Schutz vor Formel-Injection beim Öffnen in Excel
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

async function handleAdminExport(req, res) {
  if (!checkAdmin(req)) {
    return send(res, 401, 'Login erforderlich', {
      'WWW-Authenticate': 'Basic realm="KAPrechner Admin", charset="UTF-8"',
      'Content-Type': 'text/plain; charset=utf-8',
    });
  }
  const rows = await store.all();
  const header = ['email', 'trades', 'instruments', 'consent_text', 'created_at'];
  const lines = [header.join(',')].concat(rows.map((r) => header.map((h) => csvCell(r[h])).join(',')));
  send(res, 200, '﻿' + lines.join('\r\n'), {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="warteliste.csv"',
    'Cache-Control': 'no-store',
  });
}

async function handleAdminStats(req, res) {
  if (!checkAdmin(req)) {
    return send(res, 401, 'Login erforderlich', {
      'WWW-Authenticate': 'Basic realm="KAPrechner Admin", charset="UTF-8"',
      'Content-Type': 'text/plain; charset=utf-8',
    });
  }
  const rows = await store.all();
  const byTrades = {};
  const byInstrument = {};
  for (const r of rows) {
    const t = r.trades || 'keine Angabe';
    byTrades[t] = (byTrades[t] || 0) + 1;
    for (const i of r.instruments || []) byInstrument[i] = (byInstrument[i] || 0) + 1;
  }
  sendJson(res, 200, { total: rows.length, byTrades, byInstrument });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, 'Bad request');
  }
  if (rel.includes('\0')) return send(res, 400, 'Bad request');
  if (rel.endsWith('/')) rel += 'index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return send(res, 404, '<!doctype html><meta charset="utf-8"><title>Nicht gefunden</title><p>Seite nicht gefunden. <a href="/">Zur Startseite</a></p>', {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }
    const ext = path.extname(filePath).toLowerCase();
    const isHtml = ext === '.html';
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/healthz') {
      try {
        await store.ping();
        return sendJson(res, 200, { ok: true, store: store.kind });
      } catch (e) {
        return sendJson(res, 503, { ok: false });
      }
    }
    if (pathname === '/api/waitlist') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      return await handleWaitlist(req, res);
    }
    if (pathname === '/admin/warteliste.csv' && req.method === 'GET') return await handleAdminExport(req, res);
    if (pathname === '/admin/stats' && req.method === 'GET') return await handleAdminStats(req, res);

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, pathname);
  } catch (e) {
    console.error('request failed:', e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Interner Fehler' });
    else res.end();
  }
});

async function start() {
  // Datenbank kann beim Container-Start kurz noch nicht bereit sein -> ein paar Versuche.
  for (let attempt = 1; ; attempt++) {
    try {
      await store.init();
      break;
    } catch (e) {
      if (attempt >= 10) throw e;
      console.warn(`DB noch nicht bereit (Versuch ${attempt}/10): ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (store.kind === 'memory') {
    console.warn('WARNUNG: Keine DATABASE_URL gesetzt – Einträge werden nur im Speicher gehalten.');
  }
  if (!ADMIN_PASSWORD) console.warn('Hinweis: ADMIN_PASSWORD nicht gesetzt – Admin-Export ist deaktiviert.');
  server.listen(PORT, () => console.log(`KAPrechner läuft auf Port ${PORT} (Speicher: ${store.kind})`));
}

function shutdown() {
  server.close(() => store.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start().catch((e) => {
  console.error('Start fehlgeschlagen:', e);
  process.exit(1);
});
