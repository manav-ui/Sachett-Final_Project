const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const express = require('express');
const { after, before, test } = require('node:test');
const path = require('node:path');
const { createAuthRouter } = require('../src/auth-routes');
const { createDatabase } = require('../src/database');
const { createTrackingRouter } = require('../src/tracking-routes');
const { createVoiceRoutes } = require('../src/voice-routes');

const database = createDatabase(':memory:');
const app = express();
const spawnedProcesses = [];
const voiceRoutes = createVoiceRoutes(database, {
  detectorDirectory: path.dirname(__filename),
  pythonPath: process.execPath,
  scriptPath: __filename,
  spawnProcess: (executable, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, {
      exitCode: null,
      signalCode: null,
      killed: false,
      kill() {
        this.killed = true;
        this.exitCode = 0;
        this.signalCode = 'SIGTERM';
        this.emit('exit', 0, 'SIGTERM');
        return true;
      }
    });
    process.nextTick(() => child.emit('spawn'));
    spawnedProcesses.push({ executable, args, options, child });
    return child;
  }
});
const { router: authRouter, requireUser } = createAuthRouter(database, {
  onAccountDeleted: voiceRoutes.stopForUser
});

app.use(express.json());
app.use('/api', authRouter);
app.use(createTrackingRouter(database, path.join(__dirname, '..', 'public')));
app.use('/api', voiceRoutes.webhookRouter);
app.use('/api', requireUser);
app.use('/api', voiceRoutes.router);

let server;
let baseUrl;
let sessionCookie = '';
const originalFetch = global.fetch;
const smsRequests = [];

global.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname === 'www.fast2sms.com') {
    smsRequests.push({ url, options });
    return new Response(JSON.stringify({ return: true, request_id: 'voice-request' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  return originalFetch(input, options);
};

before(async () => {
  process.env.FAST2SMS_API_KEY = 'voice-test-key';
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  database.close();
  global.fetch = originalFetch;
  delete process.env.FAST2SMS_API_KEY;
});

async function request(pathname, options = {}) {
  const response = await originalFetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(sessionCookie ? { Cookie: sessionCookie } : {}),
      ...options.headers
    }
  });
  return {
    response,
    headers: response.headers,
    body: response.status === 204 ? null : await response.json()
  };
}

test('voice detection can be canceled or escalated with saved locations and SMS', async () => {
  const unauthenticated = await request('/api/sos/pending-voice-alert');
  assert.equal(unauthenticated.response.status, 401);

  const account = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Voice user',
      email: 'voice@example.com',
      password: 'secure-voice-password'
    })
  });
  assert.equal(account.response.status, 201);
  sessionCookie = account.response.headers.get('set-cookie').split(';', 1)[0];
  database.prepare(
    'INSERT INTO contacts (user_id, name, phone, created_at) VALUES (?, ?, ?, ?)'
  ).run(account.body.user.id, 'Trusted contact', '9876543210', new Date().toISOString());

  const started = await request('/api/voice-monitor/start', { method: 'POST', body: '{}' });
  assert.equal(started.response.status, 202);
  assert.equal(started.body.status, 'listening');
  assert.equal(spawnedProcesses.length, 1);
  assert.equal(spawnedProcesses[0].executable, process.execPath);
  assert.deepEqual(spawnedProcesses[0].args, [__filename]);
  assert.equal(spawnedProcesses[0].options.cwd, path.dirname(__filename));
  assert.match(spawnedProcesses[0].options.env.SACHETT_WEBHOOK_URL, /\/api\/sos\/voice-alert$/);

  const webhook = {
    phrase: 'help me',
    matched_text: 'help me',
    score: 0.94,
    alert: 'English help phrase detected',
    last_sentence: 'Please help me now',
    sms_preview: "I need help! Last heard: 'Please help me now'",
    timestamp: new Date().toISOString()
  };
  const invalidWebhook = await request('/api/sos/voice-alert', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify({ ...webhook, score: 2 })
  });
  assert.equal(invalidWebhook.response.status, 400);

  const received = await request('/api/sos/voice-alert', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify(webhook)
  });
  assert.equal(received.response.status, 201);
  const pending = await request('/api/sos/pending-voice-alert');
  assert.equal(pending.body.pendingAlert.phrase, 'help me');
  assert.equal(pending.body.pendingAlert.lastSentence, 'Please help me now');

  const canceled = await request('/api/sos/cancel', {
    method: 'POST',
    body: JSON.stringify({ id: received.body.id })
  });
  assert.equal(canceled.body.status, 'canceled');
  assert.equal(
    database.prepare('SELECT status FROM voice_alerts WHERE id = ?').get(received.body.id).status,
    'canceled'
  );
  assert.equal(smsRequests.length, 0);

  const nextAlert = await request('/api/sos/voice-alert', {
    method: 'POST',
    headers: { Cookie: '' },
    body: JSON.stringify(webhook)
  });
  assert.equal(nextAlert.response.status, 201);
  const escalated = await request('/api/sos/escalate', {
    method: 'POST',
    body: JSON.stringify({ id: nextAlert.body.id })
  });
  assert.equal(escalated.response.status, 201);
  assert.equal(escalated.body.deliveries[0].status, 'sent');
  const sms = smsRequests[0].url.searchParams.get('message');
  assert.match(sms, /^EMERGENCY SOS from Voice user: I need help! Last heard: 'Please help me now'\. Track live location: http:\/\/127\.0\.0\.1:/);
  assert.match(sms, /\/track\/[a-f0-9]{48}$/);

  const locationTimestamp = '2026-11-26T12:00:00.000Z';
  const location = await request('/api/sos/location', {
    method: 'POST',
    body: JSON.stringify({
      emergencyId: escalated.body.emergency.id,
      latitude: 19.076,
      longitude: 72.8777,
      accuracy: 6,
      timestamp: locationTimestamp
    })
  });
  assert.equal(location.response.status, 200);
  const savedLocation = database.prepare(
    'SELECT latitude, longitude, accuracy, timestamp FROM voice_locations WHERE emergency_id = ?'
  ).get(escalated.body.emergency.id);
  assert.deepEqual({ ...savedLocation }, {
    latitude: 19.076,
    longitude: 72.8777,
    accuracy: 6,
    timestamp: locationTimestamp
  });

  const token = escalated.body.emergency.trackingUrl.split('/').at(-1);
  const tracking = await request(`/api/tracking/${token}`, { headers: { Cookie: '' } });
  assert.equal(tracking.body.alert.latitude, 19.076);
  assert.equal(tracking.body.alert.longitude, 72.8777);

  const ended = await request('/api/sos/end', {
    method: 'POST',
    body: JSON.stringify({ emergencyId: escalated.body.emergency.id })
  });
  assert.equal(ended.body.status, 'resolved');
  const incorrectPassword = await request('/api/auth/delete-account', {
    method: 'POST',
    body: JSON.stringify({ password: 'incorrect-password' })
  });
  assert.equal(incorrectPassword.response.status, 401);
  assert.ok(database.prepare('SELECT id FROM users WHERE id = ?').get(account.body.user.id));
  assert.equal(spawnedProcesses[0].child.killed, false);

  const deleted = await request('/api/auth/delete-account', {
    method: 'POST',
    body: JSON.stringify({ password: 'secure-voice-password' })
  });
  assert.equal(deleted.response.status, 204);
  assert.match(deleted.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(spawnedProcesses[0].child.killed, true);
  for (const table of ['users', 'sessions', 'contacts', 'voice_alerts', 'voice_emergencies', 'voice_locations', 'voice_deliveries']) {
    assert.equal(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, table);
  }
});
