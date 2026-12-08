import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { db } from './db/database.js';

const scryptAsync = promisify(scrypt);
const cookieName = 'mm_admin_session';
const idleTimeoutMs = 30 * 60 * 1000;
const absoluteSessionMs = 8 * 60 * 60 * 1000;
const loginWindowMs = 15 * 60 * 1000;
const maxLoginAttempts = 5;
const sha256 = value => createHash('sha256').update(value).digest('hex');

export async function hashAdminPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('Use a password with at least 12 characters and no more than 72 UTF-8 bytes.');
  }
  return bcrypt.hash(password, 12);
}

async function passwordMatches(password, encoded) {
  const stored = String(encoded || '');
  if (/^\$2[aby]\$12\$/.test(stored)) {
    if (Buffer.byteLength(password, 'utf8') > 72) return false;
    return bcrypt.compare(password, stored);
  }

  // Existing Stage 3 scrypt accounts are accepted once and upgraded to bcrypt after login.
  const [algorithm, n, r, p, saltHex, expectedHex] = stored.split('$');
  if (algorithm !== 'scrypt' || n !== '16384' || r !== '8' || p !== '1' ||
      !/^[\da-f]{32}$/i.test(saltHex) || !/^[\da-f]{128}$/i.test(expectedHex)) return false;
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), 64, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
  });
  return timingSafeEqual(actual, Buffer.from(expectedHex, 'hex'));
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: absoluteSessionMs
  };
}

function readSessionCookie(header = '') {
  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === cookieName) return value.join('=');
  }
  return '';
}

function loginAttemptKey(req) {
  return sha256(req.ip || req.socket?.remoteAddress || 'unknown');
}

function checkLoginLimits(ipHash, accountHash, now) {
  const ip = db.prepare('SELECT locked_until AS lockedUntil FROM admin_login_attempts WHERE ip_hash = ?').get(ipHash);
  const account = db.prepare('SELECT locked_until AS lockedUntil FROM admin_account_login_attempts WHERE account_hash = ?').get(accountHash);
  return Boolean((ip?.lockedUntil && ip.lockedUntil > now) || (account?.lockedUntil && account.lockedUntil > now));
}

function recordFailedLogin(ipHash, accountHash, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const record = (table, keyColumn, keyValue) => {
      const current = db.prepare(`SELECT attempts, window_started_at AS windowStartedAt FROM ${table} WHERE ${keyColumn} = ?`).get(keyValue);
      const freshWindow = !current || now - current.windowStartedAt > loginWindowMs;
      const windowStartedAt = freshWindow ? now : current.windowStartedAt;
      const attempts = freshWindow ? 1 : current.attempts + 1;
      const lockedUntil = attempts >= maxLoginAttempts ? now + loginWindowMs : null;
      const statement = table === 'admin_login_attempts'
        ? `INSERT INTO admin_login_attempts (ip_hash, attempts, window_started_at, locked_until, updated_at)
           VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(ip_hash) DO UPDATE SET attempts=excluded.attempts, window_started_at=excluded.window_started_at,
             locked_until=excluded.locked_until, updated_at=CURRENT_TIMESTAMP`
        : `INSERT INTO admin_account_login_attempts (account_hash, attempts, window_started_at, locked_until, updated_at)
           VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(account_hash) DO UPDATE SET attempts=excluded.attempts, window_started_at=excluded.window_started_at,
             locked_until=excluded.locked_until, updated_at=CURRENT_TIMESTAMP`;
      db.prepare(statement).run(keyValue, attempts, windowStartedAt, lockedUntil);
      return attempts >= maxLoginAttempts;
    };
    const ipLimited = record('admin_login_attempts', 'ip_hash', ipHash);
    const accountLimited = record('admin_account_login_attempts', 'account_hash', accountHash);
    db.prepare('DELETE FROM admin_login_attempts WHERE window_started_at < ?').run(now - 24 * 60 * 60 * 1000);
    db.prepare('DELETE FROM admin_account_login_attempts WHERE window_started_at < ?').run(now - 24 * 60 * 60 * 1000);
    db.exec('COMMIT');
    return ipLimited || accountLimited;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Shared session creation point for password login and a future verified passkey provider. */
export function createAdminSession(res, admin) {
  const sessionToken = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  const now = Date.now();
  const idleExpiry = new Date(now + idleTimeoutMs).toISOString();
  const absoluteExpiry = new Date(now + absoluteSessionMs).toISOString();
  const sessionHash = sha256(sessionToken);
  db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ? OR absolute_expires_at IS NULL OR absolute_expires_at <= ?').run(new Date(now).toISOString(), new Date(now).toISOString());
  db.prepare(`
    INSERT INTO admin_sessions (session_token_hash, admin_id, csrf_token_hash, expires_at, absolute_expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(sessionHash, admin.id, sha256(csrfToken), idleExpiry, absoluteExpiry);
  res.cookie(cookieName, sessionToken, cookieOptions());
  res.set('Cache-Control', 'no-store');
  return { admin: { id: admin.id, email: admin.email, role: admin.role }, csrfToken };
}

export async function adminLogin(req, res) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 254) : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const ipHash = loginAttemptKey(req);
  const accountHash = sha256(email.toLocaleLowerCase('en-US'));
  const now = Date.now();
  if (checkLoginLimits(ipHash, accountHash, now)) return res.status(429).json({ error: 'Too many login attempts. Wait 15 minutes and try again.' });

  const admin = email && password.length <= 256
    ? db.prepare('SELECT id, email, role, password_hash FROM admin_accounts WHERE email = ? COLLATE NOCASE AND is_active = 1').get(email)
    : null;
  const matches = admin ? await passwordMatches(password, admin.password_hash) : false;
  if (!matches) {
    const limited = recordFailedLogin(ipHash, accountHash, now);
    return res.status(limited ? 429 : 401).json({ error: limited ? 'Too many login attempts. Wait 15 minutes and try again.' : 'Email or password is incorrect.' });
  }

  if (checkLoginLimits(ipHash, accountHash, Date.now())) {
    return res.status(429).json({ error: 'Too many login attempts. Wait 15 minutes and try again.' });
  }
  db.prepare('DELETE FROM admin_login_attempts WHERE ip_hash = ?').run(ipHash);
  db.prepare('DELETE FROM admin_account_login_attempts WHERE account_hash = ?').run(accountHash);
  if (admin.password_hash.startsWith('scrypt$') && Buffer.byteLength(password, 'utf8') <= 72) {
    db.prepare('UPDATE admin_accounts SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(await hashAdminPassword(password), admin.id);
  }
  res.json(createAdminSession(res, admin));
}

function readAndTouchSession(req) {
  const token = readSessionCookie(req.headers.cookie);
  if (!/^[\w-]{40,60}$/.test(token)) return null;
  const sessionTokenHash = sha256(token);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const row = db.prepare(`
    SELECT s.csrf_token_hash AS csrfTokenHash, s.absolute_expires_at AS absoluteExpiresAt,
      a.id, a.email, a.role
    FROM admin_sessions s JOIN admin_accounts a ON a.id = s.admin_id
    WHERE s.session_token_hash = ? AND s.expires_at > ? AND s.absolute_expires_at > ? AND a.is_active = 1
  `).get(sessionTokenHash, nowIso, nowIso);
  if (!row) {
    db.prepare('DELETE FROM admin_sessions WHERE session_token_hash = ?').run(sessionTokenHash);
    return null;
  }
  const absoluteExpiry = Date.parse(row.absoluteExpiresAt);
  const nextExpiry = new Date(Math.min(now + idleTimeoutMs, absoluteExpiry)).toISOString();
  db.prepare('UPDATE admin_sessions SET expires_at = ? WHERE session_token_hash = ?').run(nextExpiry, sessionTokenHash);
  return { sessionTokenHash, row };
}

function attachAdminSession(req, session) {
  req.admin = { id: session.row.id, email: session.row.email, role: session.row.role };
  req.adminSessionHash = session.sessionTokenHash;
  req.adminCsrfHash = session.row.csrfTokenHash;
}

export function requireAdmin(req, res, next) {
  const session = readAndTouchSession(req);
  if (!session) return res.status(401).json({ error: 'Admin session expired. Please log in again.', code: 'admin_auth_required' });
  attachAdminSession(req, session);
  next();
}

export function requireAdminPage(req, res, next) {
  const session = readAndTouchSession(req);
  if (!session) return res.redirect(303, '/admin/login');
  attachAdminSession(req, session);
  res.set('Cache-Control', 'no-store');
  next();
}

export function requireAdminCsrf(req, res, next) {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin admin request rejected.' });
    } catch {
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
  }
  const token = req.get('x-csrf-token') || '';
  const submitted = Buffer.from(sha256(token));
  const expected = Buffer.from(req.adminCsrfHash);
  if (submitted.length !== expected.length || !timingSafeEqual(submitted, expected)) {
    return res.status(403).json({ error: 'Admin security token is missing or expired. Refresh the dashboard.' });
  }
  next();
}

export function refreshAdminCsrf(req, res) {
  const csrfToken = randomBytes(32).toString('base64url');
  db.prepare('UPDATE admin_sessions SET csrf_token_hash = ? WHERE session_token_hash = ?').run(sha256(csrfToken), req.adminSessionHash);
  res.set('Cache-Control', 'no-store');
  res.json({ admin: req.admin, csrfToken });
}

export function adminLogout(req, res) {
  db.prepare('DELETE FROM admin_sessions WHERE session_token_hash = ?').run(req.adminSessionHash);
  res.clearCookie(cookieName, cookieOptions());
  res.status(204).end();
}
