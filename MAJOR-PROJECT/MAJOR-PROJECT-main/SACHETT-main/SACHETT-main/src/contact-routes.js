const express = require('express');
const { indianMobilePattern } = require('./validation');

function createContactRouter(database) {
  const router = express.Router();

  router.get('/contacts', (request, response) => {
    const contacts = database.prepare(
      'SELECT id, name, phone, created_at AS createdAt FROM contacts WHERE user_id = ? ORDER BY id DESC'
    ).all(request.user.id);
    response.json({ contacts });
  });

  router.post('/contacts', (request, response) => {
    const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
    const submittedPhone = typeof request.body.phone === 'string'
      ? request.body.phone.trim().replace(/[\s()-]/g, '')
      : '';
    const phone = submittedPhone.startsWith('+91')
      ? submittedPhone.slice(3)
      : submittedPhone;

    if (!name || name.length > 80) {
      return response.status(400).json({ error: 'Name must be between 1 and 80 characters.' });
    }
    if (!indianMobilePattern.test(phone)) {
      return response.status(400).json({ error: 'Enter a valid Indian mobile number: 10 digits starting with 6, 7, 8, or 9. You may include the +91 country code.' });
    }
    if (database.prepare('SELECT id FROM contacts WHERE user_id = ? AND phone = ?').get(request.user.id, phone)) {
      return response.status(409).json({ error: 'That phone number is already an emergency contact.' });
    }

    const createdAt = new Date().toISOString();
    const result = database.prepare(
      'INSERT INTO contacts (user_id, name, phone, created_at) VALUES (?, ?, ?, ?)'
    ).run(request.user.id, name, phone, createdAt);
    response.status(201).json({
      contact: { id: Number(result.lastInsertRowid), name, phone, createdAt }
    });
  });

  router.delete('/contacts/:id', (request, response) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return response.status(400).json({ error: 'Contact ID must be a positive integer.' });
    }
    const result = database.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').run(id, request.user.id);
    if (result.changes === 0) {
      return response.status(404).json({ error: 'Emergency contact not found.' });
    }
    response.status(204).end();
  });

  return router;
}

module.exports = { createContactRouter };
