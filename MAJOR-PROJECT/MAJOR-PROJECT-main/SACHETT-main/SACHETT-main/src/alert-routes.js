const crypto = require('node:crypto');
const express = require('express');
const { parseCoordinates } = require('./validation');
const { getFast2SmsConfiguration, sendSms } = require('./sms');

function createAlertRouter(database) {
  const router = express.Router();

  router.get('/alerts', (request, response) => {
    const alerts = database.prepare(`
      SELECT id, status, message, latitude, longitude, accuracy,
        created_at AS createdAt, updated_at AS updatedAt, resolved_at AS resolvedAt
      FROM alerts
      WHERE user_id = ?
      ORDER BY id DESC
      LIMIT 20
    `).all(request.user.id);
    response.json({ alerts });
  });

  router.post('/alerts', async (request, response) => {
    const coordinates = parseCoordinates(request.body);
    if (!coordinates) {
      return response.status(400).json({ error: 'A valid GPS location and non-negative accuracy are required.' });
    }

    const contacts = database.prepare('SELECT name, phone FROM contacts WHERE user_id = ? ORDER BY id').all(request.user.id);
    if (contacts.length === 0) {
      return response.status(409).json({ error: 'Add at least one emergency contact before sending an SOS.' });
    }
    //custom message or default sos
    const message = typeof request.body.message === 'string'
      ? request.body.message.trim().slice(0, 500)
      : '';
    const alertMessage = message || `Hello ${request.user.name} this side, I need help.`;
    const trackingToken = crypto.randomBytes(24).toString('hex');
    const createdAt = new Date().toISOString();
    const insert = database.prepare(`
      INSERT INTO alerts (
        status, message, latitude, longitude, accuracy,
        tracking_token, created_at, updated_at, user_id
      ) VALUES ('active', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      alertMessage,
      coordinates.latitude,
      coordinates.longitude,
      coordinates.accuracy,
      trackingToken,
      createdAt,
      createdAt,
      request.user.id
    );
    const alertId = Number(insert.lastInsertRowid);
    const mapUrl = `https://maps.google.com/?q=${coordinates.latitude},${coordinates.longitude}`;
    const trackingUrl = `/track/${trackingToken}`;
    const smsBody = `SOS: ${alertMessage}\nLocation: ${mapUrl}`;
    const configuration = getFast2SmsConfiguration();
    const saveDelivery = database.prepare(`
      INSERT INTO deliveries (alert_id, contact_name, phone, status, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const deliveries = await Promise.all(contacts.map(async (contact) => {
      let delivery;
      if (!configuration) {
        delivery = {
          status: 'not_configured',
          details: 'Fast2SMS is not configured. Set FAST2SMS_API_KEY to send SOS SMS.'
        };
      } else {
        try {
          delivery = await sendSms(configuration, contact.phone, smsBody);
        } catch (error) {
          console.error(`Fast2SMS delivery failed for alert ${alertId}:`, error.message);
          delivery = { status: 'failed', details: 'SMS delivery failed. Check the server logs, API key, account balance, and SMS route.' };
        }
      }

      const deliveryAt = new Date().toISOString();
      saveDelivery.run(
        alertId,
        contact.name,
        contact.phone,
        delivery.status,
        delivery.details,
        deliveryAt
      );
      return { name: contact.name, phone: contact.phone, ...delivery };
    }));

    response.status(201).json({
      alert: {
        id: alertId,
        status: 'active',
        message: alertMessage,
        ...coordinates,
        createdAt,
        trackingUrl
      },
      deliveries
    });
  });

  router.post('/alerts/:id/location', (request, response) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return response.status(400).json({ error: 'Alert ID must be a positive integer.' });
    }
    const coordinates = parseCoordinates(request.body);
    if (!coordinates) {
      return response.status(400).json({ error: 'A valid GPS location and non-negative accuracy are required.' });
    }
    const updatedAt = new Date().toISOString();
    const result = database.prepare(`
      UPDATE alerts
      SET latitude = ?, longitude = ?, accuracy = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).run(
      coordinates.latitude,
      coordinates.longitude,
      coordinates.accuracy,
      updatedAt,
      id,
      request.user.id
    );
    if (result.changes === 0) {
      return response.status(404).json({ error: 'Active alert not found.' });
    }
    response.json({ updatedAt });
  });

  router.post('/alerts/:id/resolve', (request, response) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return response.status(400).json({ error: 'Alert ID must be a positive integer.' });
    }
    const resolvedAt = new Date().toISOString();
    const result = database.prepare(`
      UPDATE alerts
      SET status = 'resolved', resolved_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ? AND status = 'active'
    `).run(resolvedAt, resolvedAt, id, request.user.id);
    if (result.changes === 0) {
      return response.status(404).json({ error: 'Active alert not found.' });
    }
    response.json({ status: 'resolved', resolvedAt });
  });

  return router;
}

module.exports = { createAlertRouter };
