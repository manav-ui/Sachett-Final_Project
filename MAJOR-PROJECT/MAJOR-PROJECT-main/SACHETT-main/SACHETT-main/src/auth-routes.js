const crypto = require('node:crypto');
const { promisify } = require('node:util');
const express = require('express');

const sessionCookieName = 'sachet_session';
const sessionDurationMs = 30 * 24 * 60 * 60 * 1000;
const scrypt = promisify(crypto.scrypt);

function getSessionToken(request) {
  const cookies = request.headers.cookie?.split(';') ?? [];
  const sessionCookie = cookies
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${sessionCookieName}=`));
  return sessionCookie ? sessionCookie.slice(sessionCookieName.length + 1) : null;
}

function setSessionCookie(response, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.set(
    'Set-Cookie',
    `${sessionCookieName}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${sessionDurationMs / 1000}${secure}`
  );
}

function clearSessionCookie(response) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.set(
    'Set-Cookie',
    `${sessionCookieName}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`
  );
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createAuthRouter(database, options = {}) {
  const router = express.Router();

  function getRequestUser(request) {
    const token = getSessionToken(request);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
      return null;
    }
    const session = database.prepare(`
      SELECT users.id, users.email, users.display_name AS displayName,
        sessions.expires_at AS expiresAt
      FROM sessions
      JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ?
    `).get(hashSessionToken(token));
    if (!session) {
      return null;
    }
    if (session.expiresAt <= new Date().toISOString()) {
      database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token));
      return null;
    }
    return {
      id: session.id,
      email: session.email,
      name: session.displayName.trim() || session.email.split('@')[0]
    };
  }

  async function createSession(userId, response) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + sessionDurationMs).toISOString();
    database.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
    ).run(hashSessionToken(token), userId, expiresAt);
    setSessionCookie(response, token);
  }

  router.get('/auth/me', (request, response) => {
    const user = getRequestUser(request);
    if (!user) {
      return response.status(401).json({ error: 'Please sign in to continue.' });
    }
    response.json({ user: { id: user.id, email: user.email, name: user.name } });
  });

  router.post('/auth/register', async (request, response) => {
    const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
    const email = typeof request.body.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';

    if (!name || name.length > 80) {
      return response.status(400).json({ error: 'Name must be between 1 and 80 characters.' });
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return response.status(400).json({ error: 'Enter a valid email address.' });
    }
    if (password.length < 8 || password.length > 128) {
      return response.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    }
    if (database.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return response.status(409).json({ error: 'An account with that email already exists.' });
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = await scrypt(password, salt, 64);
    const createdAt = new Date().toISOString();
    let userId;

    database.exec('BEGIN IMMEDIATE');
    try {
      const result = database.prepare(`
        INSERT INTO users (email, password_hash, password_salt, created_at, display_name)
        VALUES (?, ?, ?, ?, ?)
      `).run(email, passwordHash.toString('hex'), salt, createdAt, name);
      userId = Number(result.lastInsertRowid);

      const userCount = database.prepare('SELECT COUNT(*) AS count FROM users').get().count;
      if (userCount === 1) {
        database.prepare('UPDATE contacts SET user_id = ? WHERE user_id IS NULL').run(userId);
        database.prepare('UPDATE alerts SET user_id = ? WHERE user_id IS NULL').run(userId);
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + sessionDurationMs).toISOString();
      database.prepare(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'
      ).run(hashSessionToken(token), userId, expiresAt);
      database.exec('COMMIT');
      setSessionCookie(response, token);
    } catch (error) {
      database.exec('ROLLBACK');
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') {
        return response.status(409).json({ error: 'An account with that email already exists.' });
      }
      throw error;
    }

    response.status(201).json({ user: { id: userId, email, name } });
  });

  router.post('/auth/login', async (request, response) => {
    const email = typeof request.body.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    const user = database.prepare(`
      SELECT id, email, display_name AS displayName,
        password_hash AS passwordHash, password_salt AS passwordSalt
      FROM users WHERE email = ?
    `).get(email);
    const salt = user?.passwordSalt ?? 'sachet-invalid-login-salt';
    const passwordHash = await scrypt(password, salt, 64);
    const expectedHash = user
      ? Buffer.from(user.passwordHash, 'hex')
      : Buffer.alloc(passwordHash.length);
    if (!user || passwordHash.length !== expectedHash.length || !crypto.timingSafeEqual(passwordHash, expectedHash)) {
      return response.status(401).json({ error: 'Email or password is incorrect.' });
    }

    await createSession(user.id, response);
    response.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.displayName.trim() || user.email.split('@')[0]
      }
    });
  });

  router.post('/auth/logout', (request, response) => {
    const token = getSessionToken(request);
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token));
    }
    clearSessionCookie(response);
    response.status(204).end();
  });

  router.post('/auth/delete-account', async (request, response) => {
    const user = getRequestUser(request);
    if (!user) {
      return response.status(401).json({ error: 'Please sign in to continue.' });
    }

    const password = typeof request.body.password === 'string' ? request.body.password : '';
    if (!password || password.length > 128) {
      return response.status(400).json({ error: 'Enter your password to delete your account.' });
    }

    const account = database.prepare(`
      SELECT password_hash AS passwordHash, password_salt AS passwordSalt
      FROM users
      WHERE id = ?
    `).get(user.id);
    const passwordHash = await scrypt(password, account.passwordSalt, 64);
    const expectedHash = Buffer.from(account.passwordHash, 'hex');
    if (passwordHash.length !== expectedHash.length || !crypto.timingSafeEqual(passwordHash, expectedHash)) {
      return response.status(401).json({ error: 'Password is incorrect. Your account was not deleted.' });
    }

    if (options.onAccountDeleted) {
      options.onAccountDeleted(user.id);
    }

    database.exec('BEGIN IMMEDIATE');
    try {
      database.prepare('DELETE FROM users WHERE id = ?').run(user.id);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }

    clearSessionCookie(response);
    response.status(204).end();
  });

  function requireUser(request, response, next) {
    if (request.path.startsWith('/tracking/')) {
      return next();
    }
    const user = getRequestUser(request);
    if (!user) {
      return response.status(401).json({ error: 'Please sign in to continue.' });
    }
    request.user = user;
    next();
  }

  return { router, requireUser };
}

module.exports = { createAuthRouter };
