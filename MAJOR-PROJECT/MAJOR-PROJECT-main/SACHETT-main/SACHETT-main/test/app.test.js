const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { after, before, test } = require('node:test');
const { createDatabase } = require('../src/database');

const databasePath = path.join(os.tmpdir(), `sachet-${randomUUID()}.sqlite`);
const legacyDatabasePath = path.join(os.tmpdir(), `sachet-legacy-${randomUUID()}.sqlite`);
process.env.SAFETY_DB_PATH = databasePath;
process.env.FAST2SMS_API_KEY = 'test-fast2sms-key';
delete process.env.APP_BASE_URL;

const app = require('../src/app');
const originalFetch = global.fetch;
let fast2SmsResponse = { return: true, request_id: 'test-request-id' };
const fast2SmsRequests = [];

global.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname === 'www.fast2sms.com') {
    fast2SmsRequests.push({ url, options });
    return new Response(JSON.stringify(fast2SmsResponse), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  return originalFetch(input, options);
};

let server;
let baseUrl;
let sessionCookie = '';
let legacyContactId;
let ashaContactId;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  app.locals.database.close();
  global.fetch = originalFetch;
  for (const basePath of [databasePath, legacyDatabasePath]) {
    for (const suffix of ['', '-shm', '-wal']) {
      const filePath = `${basePath}${suffix}`;
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }
  }
});

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...options.headers
    }
  });
  const contentType = response.headers.get('content-type') || '';
  return {
    response,
    body: response.status === 204
      ? null
      : contentType.startsWith('application/json')
        ? await response.json()
        : await response.arrayBuffer()
  };
}

test('serves the responsive app and health endpoint', async () => {
  const [home, health, appScript, authModule, voiceModule] = await Promise.all([
    fetch(`${baseUrl}/`),
    request('/api/health'),
    fetch(`${baseUrl}/app.js`),
    fetch(`${baseUrl}/js/auth.js`),
    fetch(`${baseUrl}/js/voice-monitor.js`)
  ]);
  assert.equal(home.status, 200);
  const homePage = await home.text();
  assert.match(homePage, /Emergency contacts/);
  assert.match(homePage, /Sachet/);
  assert.match(homePage, /id="profile-trigger"/);
  assert.match(homePage, /id="profile-view"[^>]*hidden/);
  assert.match(homePage, /Delete account permanently/);
  assert.match(homePage, /id="delete-account-password"/);
  assert.match(homePage, /Start Voice Recording/);
  assert.match(homePage, /STOP ALERT \(False Alarm\)/);
  assert.match(homePage, /type="module" src="\/app\.js"/);
  assert.equal(appScript.status, 200);
  assert.match(appScript.headers.get('content-type'), /javascript/);
  assert.equal(authModule.status, 200);
  assert.match(authModule.headers.get('content-type'), /javascript/);
  assert.equal(voiceModule.status, 200);
  assert.match(voiceModule.headers.get('content-type'), /javascript/);
  assert.deepEqual(health.body, { status: 'ok' });

  const unauthenticated = await request('/api/contacts');
  assert.equal(unauthenticated.response.status, 401);

  const legacyContact = app.locals.database.prepare(
    'INSERT INTO contacts (name, phone, created_at) VALUES (?, ?, ?)'
  ).run('Existing contact', '9876543211', new Date().toISOString());
  legacyContactId = Number(legacyContact.lastInsertRowid);
  const legacyAlertTime = new Date().toISOString();
  app.locals.database.prepare(`
    INSERT INTO alerts (
      status, message, latitude, longitude, tracking_token,
      created_at, updated_at, resolved_at
    ) VALUES ('resolved', 'Existing alert', 19.076, 72.8777, ?, ?, ?, ?)
  `).run(randomUUID().replaceAll('-', '').repeat(2), legacyAlertTime, legacyAlertTime, legacyAlertTime);

  const shortPassword = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', email: 'asha@example.com', password: 'short' })
  });
  assert.equal(shortPassword.response.status, 400);

  const missingName = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'no-name@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(missingName.response.status, 400);

  const created = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', email: 'Asha@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(created.response.status, 201);
  assert.match(created.response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(created.response.headers.get('set-cookie'), /SameSite=Lax/);
  sessionCookie = created.response.headers.get('set-cookie').split(';', 1)[0];

  const currentUser = await request('/api/auth/me');
  assert.deepEqual(currentUser.body.user, {
    id: created.body.user.id,
    email: 'asha@example.com',
    name: 'Asha'
  });
  const claimedContacts = await request('/api/contacts');
  assert.equal(claimedContacts.body.contacts.length, 1);
  assert.equal(claimedContacts.body.contacts[0].phone, '9876543211');
  const claimedAlerts = await request('/api/alerts');
  assert.equal(claimedAlerts.body.alerts[0].message, 'Existing alert');

  const duplicate = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', email: 'asha@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(duplicate.response.status, 409);

  const wrongPassword = await request('/api/auth/login', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify({ email: 'asha@example.com', password: 'wrong-password' })
  });
  assert.equal(wrongPassword.response.status, 401);
});

test('profiles can be updated with a validated photo and are returned on next login', async () => {
  const profile = await request('/api/profile');
  assert.deepEqual(profile.body.profile, { name: 'Asha', hasPhoto: false });

  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=';
  const updated = await request('/api/profile', {
    method: 'PUT',
    body: JSON.stringify({ name: 'Asha Sharma', photo: image })
  });
  assert.deepEqual(updated.body.profile, { name: 'Asha Sharma', hasPhoto: true });

  const photo = await request('/api/profile/photo');
  assert.equal(photo.response.status, 200);
  assert.equal(photo.response.headers.get('content-type'), 'image/png');
  assert.equal(photo.response.headers.get('cache-control'), 'no-store');
  assert.ok(photo.body.byteLength > 0);

  const invalidPhoto = await request('/api/profile', {
    method: 'PUT',
    body: JSON.stringify({ name: 'Asha Sharma', photo: 'data:image/svg+xml;base64,PHN2Zy8+' })
  });
  assert.equal(invalidPhoto.response.status, 400);

  const namedUser = await request('/api/auth/me');
  assert.equal(namedUser.body.user.name, 'Asha Sharma');

  const removed = await request('/api/profile', {
    method: 'PUT',
    body: JSON.stringify({ name: 'Asha Sharma', photo: null })
  });
  assert.deepEqual(removed.body.profile, { name: 'Asha Sharma', hasPhoto: false });
  const missingPhoto = await request('/api/profile/photo');
  assert.equal(missingPhoto.response.status, 404);
});

test('contacts are validated and persisted in SQLite', async () => {
  const invalid = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', phone: '5551234' })
  });
  assert.equal(invalid.response.status, 400);

  const nonObject = await request('/api/contacts', {
    method: 'POST',
    body: 'null'
  });
  assert.equal(nonObject.response.status, 400);

  const nonIndian = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', phone: '+14155550123' })
  });
  assert.equal(nonIndian.response.status, 400);

  const invalidIndian = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', phone: '5123456789' })
  });
  assert.equal(invalidIndian.response.status, 400);

  const created = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', phone: '+91 9876543210' })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.contact.name, 'Asha');
  assert.equal(created.body.contact.phone, '9876543210');
  ashaContactId = created.body.contact.id;

  const duplicate = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha Again', phone: '9876543210' })
  });
  assert.equal(duplicate.response.status, 409);

  const listed = await request('/api/contacts');
  assert.equal(listed.body.contacts.length, 2);
  assert.ok(listed.body.contacts.some((contact) => contact.phone === '9876543210'));
  const deletedLegacy = await request(`/api/contacts/${legacyContactId}`, { method: 'DELETE' });
  assert.equal(deletedLegacy.response.status, 204);
  const remaining = await request('/api/contacts');
  assert.equal(remaining.body.contacts.length, 1);
  assert.equal(remaining.body.contacts[0].phone, '9876543210');
});

test('accounts keep contacts separate and cannot manage another account’s contacts', async () => {
  const firstUserContacts = await request('/api/contacts');
  assert.equal(firstUserContacts.body.contacts.length, 1);
  const firstUserContactId = firstUserContacts.body.contacts[0].id;

  const secondAccount = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Meera', email: 'meera@example.com', password: 'another-test-password' })
  });
  assert.equal(secondAccount.response.status, 201);
  const secondUserCookie = secondAccount.response.headers.get('set-cookie').split(';', 1)[0];
  sessionCookie = secondUserCookie;

  const emptyContacts = await request('/api/contacts');
  assert.deepEqual(emptyContacts.body.contacts, []);

  const samePhone = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Meera', phone: '9876543210' })
  });
  assert.equal(samePhone.response.status, 201);

  const forbiddenDelete = await request(`/api/contacts/${firstUserContactId}`, {
    method: 'DELETE'
  });
  assert.equal(forbiddenDelete.response.status, 404);
  await request(`/api/contacts/${samePhone.body.contact.id}`, { method: 'DELETE' });

  const firstUserLogin = await request('/api/auth/login', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify({ email: 'asha@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(firstUserLogin.response.status, 200);
  sessionCookie = firstUserLogin.response.headers.get('set-cookie').split(';', 1)[0];
});

test('SOS sends a Google Maps pin without a public URL and tracks location in the app', async () => {
  const noLocation = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ latitude: 200, longitude: 0 })
  });
  assert.equal(noLocation.response.status, 400);

  const blankCoordinate = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ latitude: '', longitude: 73.8567, accuracy: 10 })
  });
  assert.equal(blankCoordinate.response.status, 400);

  const nullAccuracy = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ latitude: 37.7749, longitude: -122.4194, accuracy: null })
  });
  assert.equal(nullAccuracy.response.status, 400);

  const created = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({
      latitude: 37.7749,
      longitude: -122.4194,
      accuracy: 10,
      message: 'Please help'
    })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.alert.status, 'active');
  assert.match(created.body.alert.trackingUrl, /^\/track\/[a-f0-9]{48}$/);
  assert.equal(created.body.deliveries[0].status, 'sent');
  assert.equal(fast2SmsRequests.length, 1);
  const smsRequest = fast2SmsRequests[0];
  assert.equal(smsRequest.url.pathname, '/dev/bulkV2');
  assert.equal(smsRequest.url.searchParams.get('route'), 'q');
  assert.equal(smsRequest.url.searchParams.get('numbers'), '9876543210');
  assert.match(smsRequest.url.searchParams.get('message'), /https:\/\/maps\.google\.com\/\?q=37\.7749,-122\.4194/);
  assert.doesNotMatch(smsRequest.url.searchParams.get('message'), /\/track\//);
  assert.equal(smsRequest.options.headers.Authorization, 'test-fast2sms-key');

  const token = created.body.alert.trackingUrl.split('/').at(-1);
  const tracking = await request(`/api/tracking/${token}`, { headers: { Cookie: '' } });
  assert.equal(tracking.body.alert.latitude, 37.7749);

  const updated = await request(`/api/alerts/${created.body.alert.id}/location`, {
    method: 'POST',
    body: JSON.stringify({ latitude: 37.775, longitude: -122.419, accuracy: 8 })
  });
  assert.equal(updated.response.status, 200);
  const updatedTracking = await request(`/api/tracking/${token}`);
  assert.equal(updatedTracking.body.alert.latitude, 37.775);

  const resolved = await request(`/api/alerts/${created.body.alert.id}/resolve`, {
    method: 'POST',
    body: '{}'
  });
  assert.equal(resolved.body.status, 'resolved');
  const history = await request('/api/alerts');
  assert.equal(history.body.alerts[0].status, 'resolved');

  const deleted = await request(`/api/contacts/${ashaContactId}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 204);
  const remaining = await request('/api/contacts');
  assert.equal(remaining.body.contacts.length, 0);
});

test('alerts are private to the account that created them', async () => {
  const ownAlerts = await request('/api/alerts');
  assert.ok(ownAlerts.body.alerts.some((alert) => alert.message === 'Please help'));
  const contact = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Asha', phone: '9876543210' })
  });
  assert.equal(contact.response.status, 201);

  const activeAlert = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ latitude: 19.076, longitude: 72.8777 })
  });
  assert.equal(activeAlert.response.status, 201);
  const alertId = activeAlert.body.alert.id;

  const account = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Ravi', email: 'ravi@example.com', password: 'third-test-password' })
  });
  assert.equal(account.response.status, 201);
  sessionCookie = account.response.headers.get('set-cookie').split(';', 1)[0];

  const noAlerts = await request('/api/alerts');
  assert.deepEqual(noAlerts.body.alerts, []);
  const cannotResolve = await request(`/api/alerts/${alertId}/resolve`, {
    method: 'POST',
    body: '{}'
  });
  assert.equal(cannotResolve.response.status, 404);
  const cannotUpdateLocation = await request(`/api/alerts/${alertId}/location`, {
    method: 'POST',
    body: JSON.stringify({ latitude: 19.0761, longitude: 72.8778 })
  });
  assert.equal(cannotUpdateLocation.response.status, 404);

  const firstUserLogin = await request('/api/auth/login', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify({ email: 'asha@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(firstUserLogin.response.status, 200);
  sessionCookie = firstUserLogin.response.headers.get('set-cookie').split(';', 1)[0];
  await request(`/api/alerts/${alertId}/resolve`, { method: 'POST', body: '{}' });
  await request(`/api/contacts/${contact.body.contact.id}`, { method: 'DELETE' });
});

test('reports Fast2SMS provider rejection instead of claiming SMS delivery', async () => {
  const contact = await request('/api/contacts', {
    method: 'POST',
    body: JSON.stringify({ name: 'Meera', phone: '9123456789' })
  });
  assert.equal(contact.response.status, 201);
  fast2SmsResponse = { return: false, message: ['Invalid API key or route'] };

  const alert = await request('/api/alerts', {
    method: 'POST',
    body: JSON.stringify({ latitude: 19.076, longitude: 72.8777 })
  });
  assert.equal(alert.response.status, 201);
  assert.equal(alert.body.deliveries[0].status, 'failed');
  assert.match(alert.body.deliveries[0].details, /Invalid API key or route/);
  assert.doesNotMatch(alert.body.deliveries[0].details, /test-fast2sms-key/);
  assert.match(
    fast2SmsRequests.at(-1).url.searchParams.get('message'),
    /^SOS: Hello Asha Sharma this side, I need help\.\nLocation: https:\/\/maps\.google\.com\/\?q=/
  );

  fast2SmsResponse = { return: true, request_id: 'test-request-id' };
  await request(`/api/alerts/${alert.body.alert.id}/resolve`, {
    method: 'POST',
    body: '{}'
  });
  await request(`/api/contacts/${contact.body.contact.id}`, { method: 'DELETE' });
});

test('normalizes and filters legacy contact data during database migration', () => {
  const legacyDatabase = new DatabaseSync(legacyDatabasePath);
  legacyDatabase.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO users (email, password_hash, password_salt, created_at)
    VALUES ('legacy@example.com', 'legacy-hash', 'legacy-salt', '2026-01-01T00:00:00.000Z');
    CREATE TABLE contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    INSERT INTO contacts (name, phone, created_at) VALUES
      ('Indian number', '+91 9876543211', '2026-01-01T00:00:00.000Z'),
      ('Foreign number', '+14155550123', '2026-01-01T00:00:00.000Z');
  `);
  legacyDatabase.close();

  const migratedDatabase = createDatabase(legacyDatabasePath);
  try {
    const contacts = migratedDatabase.prepare('SELECT phone FROM contacts').all();
    assert.deepEqual(contacts.map((contact) => contact.phone), ['9876543211']);
    const user = migratedDatabase.prepare(`
      SELECT display_name AS name, profile_photo, profile_photo_mime
      FROM users WHERE email = 'legacy@example.com'
    `).get();
    assert.equal(user.name, '');
    assert.equal(user.profile_photo, null);
    assert.equal(user.profile_photo_mime, null);
  } finally {
    migratedDatabase.close();
  }
});

test('logout invalidates the session and login restores access', async () => {
  const logout = await request('/api/auth/logout', {
    method: 'POST',
    body: '{}'
  });
  assert.equal(logout.response.status, 204);
  sessionCookie = logout.response.headers.get('set-cookie').split(';', 1)[0];

  const signedOut = await request('/api/contacts');
  assert.equal(signedOut.response.status, 401);

  const login = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'asha@example.com', password: 'a-secure-test-password' })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.user.name, 'Asha Sharma');
  sessionCookie = login.response.headers.get('set-cookie').split(';', 1)[0];
  const restored = await request('/api/contacts');
  assert.equal(restored.response.status, 200);
  assert.equal(restored.body.contacts.length, 0);
});
