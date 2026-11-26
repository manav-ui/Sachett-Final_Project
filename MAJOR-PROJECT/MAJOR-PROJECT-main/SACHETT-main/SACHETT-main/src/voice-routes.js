const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');
const { parseCoordinates } = require('./validation');
const { getFast2SmsConfiguration, sendSms } = require('./sms');

function isLoopbackAddress(address = '') {
  return address === '::1'
    || address === '127.0.0.1'
    || address.startsWith('127.')
    || address.startsWith('::ffff:127.');
}

function readVoiceAlert(body) {
  const textFields = ['phrase', 'matched_text', 'alert', 'last_sentence', 'sms_preview'];
  if (
    !body
    || textFields.some((field) => typeof body[field] !== 'string' || !body[field].trim())
    || body.phrase.length > 200
    || body.matched_text.length > 500
    || body.alert.length > 500
    || body.last_sentence.length > 1000
    || body.sms_preview.length > 1000
    || typeof body.score !== 'number'
    || !Number.isFinite(body.score)
    || body.score < 0
    || body.score > 1
    || typeof body.timestamp !== 'string'
    || Number.isNaN(Date.parse(body.timestamp))
  ) {
    return null;
  }

  return {
    phrase: body.phrase.trim(),
    matchedText: body.matched_text.trim(),
    score: body.score,
    alertMessage: body.alert.trim(),
    lastSentence: body.last_sentence.trim(),
    smsPreview: body.sms_preview.trim(),
    voiceTimestamp: new Date(body.timestamp).toISOString()
  };
}

function createVoiceRoutes(database, options = {}) {
  const workspaceRoot = path.resolve(__dirname, '..', '..', '..', '..', '..');
  const detectorDirectory = options.detectorDirectory
    || process.env.DESTRESS_SIGNAL_DIR
    || path.join(workspaceRoot, 'destress_signal');
  const pythonPath = options.pythonPath
    || process.env.SACHETT_PYTHON_PATH
    || path.join(workspaceRoot, '.venv', 'Scripts', 'python.exe');
  const scriptPath = options.scriptPath || path.join(detectorDirectory, 'run_sos.py');
  const spawnProcess = options.spawnProcess || spawn;
  const monitor = { child: null, userId: null };
  const webhookRouter = express.Router();
  const router = express.Router();

  function getMonitorStatus() {
    if (!monitor.child || monitor.child.exitCode !== null || monitor.child.signalCode !== null) {
      return 'stopped';
    }
    return monitor.child.killed ? 'stopping' : 'listening';
  }

  function stopForUser(userId) {
    if (monitor.child && monitor.userId === userId && !monitor.child.killed) {
      monitor.child.kill();
    }
  }

  function getTrackingUrl(request, token) {
    const configuredBaseUrl = process.env.APP_BASE_URL?.replace(/\/+$/, '');
    const baseUrl = configuredBaseUrl || `${request.protocol}://${request.get('host')}`;
    return `${baseUrl}/track/${token}`;
  }

  webhookRouter.post('/sos/voice-alert', (request, response) => {
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      return response.status(403).json({ error: 'Voice alerts are accepted only from this computer.' });
    }
    if (getMonitorStatus() !== 'listening' || !monitor.userId) {
      return response.status(409).json({ error: 'No active voice monitor is associated with this alert.' });
    }

    const voiceAlert = readVoiceAlert(request.body);
    if (!voiceAlert) {
      return response.status(400).json({ error: 'The voice-alert payload is invalid.' });
    }
    const activeEmergency = database.prepare(`
      SELECT id FROM voice_emergencies WHERE user_id = ? AND status = 'active'
    `).get(monitor.userId);
    if (activeEmergency) {
      return response.status(409).json({ error: 'A voice emergency is already active.' });
    }
    const pendingAlert = database.prepare(`
      SELECT id FROM voice_alerts WHERE user_id = ? AND status = 'pending'
    `).get(monitor.userId);
    if (pendingAlert) {
      return response.status(409).json({ error: 'A voice alert is already awaiting confirmation.' });
    }

    const createdAt = new Date().toISOString();
    const result = database.prepare(`
      INSERT INTO voice_alerts (
        user_id, phrase, matched_text, score, alert_message, last_sentence,
        sms_preview, voice_timestamp, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      monitor.userId,
      voiceAlert.phrase,
      voiceAlert.matchedText,
      voiceAlert.score,
      voiceAlert.alertMessage,
      voiceAlert.lastSentence,
      voiceAlert.smsPreview,
      voiceAlert.voiceTimestamp,
      createdAt
    );
    response.status(201).json({ id: Number(result.lastInsertRowid), status: 'pending', createdAt });
  });

  router.get('/voice-monitor/status', (request, response) => {
    response.json({ status: getMonitorStatus() });
  });

  router.post('/voice-monitor/start', (request, response) => {
    const status = getMonitorStatus();
    if (status !== 'stopped') {
      if (monitor.userId !== request.user.id) {
        return response.status(409).json({ error: 'Voice recording is already being used by another account.' });
      }
      return response.json({ status });
    }
    if (!fs.existsSync(pythonPath)) {
      return response.status(503).json({ error: `Python executable not found: ${pythonPath}` });
    }
    if (!fs.existsSync(scriptPath)) {
      return response.status(503).json({ error: `Voice distress script not found: ${scriptPath}` });
    }

    const port = Number(process.env.PORT) || 3000;
    let child;
    try {
      child = spawnProcess(pythonPath, [scriptPath], {
        cwd: detectorDirectory,
        env: {
          ...process.env,
          SACHETT_WEBHOOK_URL: `http://127.0.0.1:${port}/api/sos/voice-alert`
        },
        stdio: 'inherit',
        windowsHide: true
      });
    } catch (error) {
      console.error('Could not start the voice distress monitor:', error);
      return response.status(500).json({ error: 'The voice distress monitor could not be started.' });
    }

    monitor.child = child;
    monitor.userId = request.user.id;
    child.once('error', (error) => {
      console.error('Voice distress monitor process failed:', error);
      if (monitor.child === child) {
        monitor.child = null;
        monitor.userId = null;
      }
      if (!response.headersSent && !response.destroyed) {
        response.status(500).json({ error: 'The voice distress monitor could not be started.' });
      }
    });
    child.once('spawn', () => {
      if (!response.headersSent && !response.destroyed) {
        response.status(202).json({ status: 'listening' });
      }
    });
    child.once('exit', (code, signal) => {
      if (code !== 0 && code !== null) {
        console.error(`Voice distress monitor exited with code ${code}.`);
      } else if (signal && signal !== 'SIGTERM') {
        console.warn(`Voice distress monitor stopped by signal ${signal}.`);
      }
      if (monitor.child === child) {
        monitor.child = null;
        monitor.userId = null;
      }
    });
  });

  router.post('/voice-monitor/stop', (request, response) => {
    if (!monitor.child || getMonitorStatus() === 'stopped') {
      return response.json({ status: 'stopped' });
    }
    if (monitor.userId !== request.user.id) {
      return response.status(404).json({ error: 'No voice recording is running for this account.' });
    }
    if (!monitor.child.killed) {
      monitor.child.kill();
    }
    response.json({ status: 'stopping' });
  });

  router.get('/sos/pending-voice-alert', (request, response) => {
    const pendingAlert = database.prepare(`
      SELECT id, phrase, matched_text AS matchedText, score,
        alert_message AS alert, last_sentence AS lastSentence,
        created_at AS createdAt
      FROM voice_alerts
      WHERE user_id = ? AND status = 'pending'
      ORDER BY id DESC
      LIMIT 1
    `).get(request.user.id) || null;
    response.set('Cache-Control', 'no-store');
    response.json({ pendingAlert });
  });

  router.post('/sos/cancel', (request, response) => {
    const id = Number(request.body.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return response.status(400).json({ error: 'Voice alert ID must be a positive integer.' });
    }
    const canceledAt = new Date().toISOString();
    const result = database.prepare(`
      UPDATE voice_alerts
      SET status = 'canceled', canceled_at = ?
      WHERE id = ? AND user_id = ? AND status = 'pending'
    `).run(canceledAt, id, request.user.id);
    if (result.changes === 0) {
      return response.status(409).json({ error: 'This voice alert is no longer awaiting confirmation.' });
    }
    response.json({ status: 'canceled', canceledAt });
  });

  router.get('/sos/voice-emergency', (request, response) => {
    const emergency = database.prepare(`
      SELECT e.id, e.status, e.tracking_token AS trackingToken,
        e.created_at AS createdAt, e.updated_at AS updatedAt,
        a.last_sentence AS lastSentence
      FROM voice_emergencies e
      JOIN voice_alerts a ON a.id = e.voice_alert_id
      WHERE e.user_id = ? AND e.status = 'active'
      ORDER BY e.id DESC
      LIMIT 1
    `).get(request.user.id);
    response.set('Cache-Control', 'no-store');
    response.json({
      emergency: emergency
        ? { ...emergency, trackingUrl: `/track/${emergency.trackingToken}` }
        : null
    });
  });

  router.post('/sos/escalate', async (request, response) => {
    const voiceAlertId = Number(request.body.id);
    if (!Number.isSafeInteger(voiceAlertId) || voiceAlertId < 1) {
      return response.status(400).json({ error: 'Voice alert ID must be a positive integer.' });
    }
    const voiceAlert = database.prepare(`
      SELECT id, last_sentence AS lastSentence
      FROM voice_alerts
      WHERE id = ? AND user_id = ? AND status = 'pending'
    `).get(voiceAlertId, request.user.id);
    if (!voiceAlert) {
      return response.status(409).json({ error: 'This voice alert is no longer awaiting confirmation.' });
    }
    const contacts = database.prepare(
      'SELECT name, phone FROM contacts WHERE user_id = ? ORDER BY id'
    ).all(request.user.id);
    if (contacts.length === 0) {
      return response.status(409).json({ error: 'Add an emergency contact before an alert can send SMS.' });
    }

    const trackingToken = crypto.randomBytes(24).toString('hex');
    const createdAt = new Date().toISOString();
    let emergencyId;
    database.exec('BEGIN IMMEDIATE');
    try {
      const update = database.prepare(`
        UPDATE voice_alerts
        SET status = 'escalated', escalated_at = ?
        WHERE id = ? AND user_id = ? AND status = 'pending'
      `).run(createdAt, voiceAlertId, request.user.id);
      if (update.changes === 0) {
        database.exec('ROLLBACK');
        return response.status(409).json({ error: 'This voice alert is no longer awaiting confirmation.' });
      }
      const insert = database.prepare(`
        INSERT INTO voice_emergencies (
          voice_alert_id, user_id, tracking_token, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'active', ?, ?)
      `).run(voiceAlertId, request.user.id, trackingToken, createdAt, createdAt);
      emergencyId = Number(insert.lastInsertRowid);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }

    const trackingUrl = getTrackingUrl(request, trackingToken);
    const smsBody = `EMERGENCY SOS from ${request.user.name}: I need help! Last heard: '${voiceAlert.lastSentence}'. Track live location: ${trackingUrl}`;
    const configuration = getFast2SmsConfiguration();
    const saveDelivery = database.prepare(`
      INSERT INTO voice_deliveries (
        emergency_id, contact_name, phone, status, details, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    const deliveries = await Promise.all(contacts.map(async (contact) => {
      let delivery;
      if (!configuration) {
        delivery = {
          status: 'not_configured',
          details: 'Fast2SMS is not configured. Set FAST2SMS_API_KEY to send emergency SMS.'
        };
      } else {
        try {
          delivery = await sendSms(configuration, contact.phone, smsBody);
        } catch (error) {
          console.error(`Fast2SMS delivery failed for voice emergency ${emergencyId}:`, error.message);
          delivery = {
            status: 'failed',
            details: 'SMS delivery failed. Check the server logs, API key, account balance, and SMS route.'
          };
        }
      }
      saveDelivery.run(
        emergencyId,
        contact.name,
        contact.phone,
        delivery.status,
        delivery.details,
        new Date().toISOString()
      );
      return { name: contact.name, phone: contact.phone, ...delivery };
    }));

    response.status(201).json({
      emergency: {
        id: emergencyId,
        status: 'active',
        lastSentence: voiceAlert.lastSentence,
        createdAt,
        trackingUrl: `/track/${trackingToken}`,
        publicTrackingUrl: trackingUrl
      },
      deliveries
    });
  });

  router.post('/sos/location', (request, response) => {
    const emergencyId = Number(request.body.emergencyId);
    if (!Number.isSafeInteger(emergencyId) || emergencyId < 1) {
      return response.status(400).json({ error: 'Emergency ID must be a positive integer.' });
    }
    if (!Object.prototype.hasOwnProperty.call(request.body, 'accuracy')) {
      return response.status(400).json({ error: 'Location accuracy is required.' });
    }
    const coordinates = parseCoordinates(request.body);
    if (!coordinates) {
      return response.status(400).json({ error: 'A valid GPS location and non-negative accuracy are required.' });
    }
    const timestampValue = request.body.timestamp;
    if (
      (typeof timestampValue !== 'number' && typeof timestampValue !== 'string')
      || (typeof timestampValue === 'string' && !timestampValue.trim())
      || (typeof timestampValue === 'number' && !Number.isFinite(timestampValue))
    ) {
      return response.status(400).json({ error: 'A valid location timestamp is required.' });
    }
    const timestamp = new Date(timestampValue);
    if (!Number.isFinite(timestamp.getTime())) {
      return response.status(400).json({ error: 'A valid location timestamp is required.' });
    }

    const updatedAt = new Date().toISOString();
    const emergency = database.prepare(`
      SELECT id FROM voice_emergencies
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).get(emergencyId, request.user.id);
    if (!emergency) {
      return response.status(404).json({ error: 'Active voice emergency not found.' });
    }
    database.prepare(`
      INSERT INTO voice_locations (emergency_id, latitude, longitude, accuracy, timestamp)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      emergencyId,
      coordinates.latitude,
      coordinates.longitude,
      coordinates.accuracy,
      timestamp.toISOString()
    );
    database.prepare(`
      UPDATE voice_emergencies SET updated_at = ?
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).run(updatedAt, emergencyId, request.user.id);
    response.json({ updatedAt });
  });

  router.post('/sos/end', (request, response) => {
    const emergencyId = Number(request.body.emergencyId);
    if (!Number.isSafeInteger(emergencyId) || emergencyId < 1) {
      return response.status(400).json({ error: 'Emergency ID must be a positive integer.' });
    }
    const resolvedAt = new Date().toISOString();
    const result = database.prepare(`
      UPDATE voice_emergencies
      SET status = 'resolved', resolved_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).run(resolvedAt, resolvedAt, emergencyId, request.user.id);
    if (result.changes === 0) {
      return response.status(404).json({ error: 'Active voice emergency not found.' });
    }
    response.json({ status: 'resolved', resolvedAt });
  });

  return { webhookRouter, router, stopForUser };
}

module.exports = { createVoiceRoutes };
