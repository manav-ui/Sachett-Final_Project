const path = require('node:path');
const express = require('express');

function createTrackingRouter(database, publicDirectory) {
  const router = express.Router();

  router.get('/api/tracking/:token', (request, response) => {
    let alert = database.prepare(`
      SELECT status, message, latitude, longitude, accuracy,
        created_at AS createdAt, updated_at AS updatedAt
      FROM alerts
      WHERE tracking_token = ?
    `).get(request.params.token);
    if (!alert) {
      alert = database.prepare(`
        SELECT e.status,
          'Emergency voice alert. Last heard: ' || a.last_sentence AS message,
          (SELECT latitude FROM voice_locations
            WHERE emergency_id = e.id ORDER BY timestamp DESC, id DESC LIMIT 1) AS latitude,
          (SELECT longitude FROM voice_locations
            WHERE emergency_id = e.id ORDER BY timestamp DESC, id DESC LIMIT 1) AS longitude,
          (SELECT accuracy FROM voice_locations
            WHERE emergency_id = e.id ORDER BY timestamp DESC, id DESC LIMIT 1) AS accuracy,
          e.created_at AS createdAt, e.updated_at AS updatedAt
        FROM voice_emergencies e
        JOIN voice_alerts a ON a.id = e.voice_alert_id
        WHERE e.tracking_token = ?
      `).get(request.params.token);
    }
    if (!alert) {
      return response.status(404).json({ error: 'Tracking link not found.' });
    }
    response.set('Cache-Control', 'no-store');
    response.json({ alert });
  });

  router.get('/track/:token', (request, response) => {
    response.sendFile(path.join(publicDirectory, 'track.html'));
  });

  return router;
}

module.exports = { createTrackingRouter };
