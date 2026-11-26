const express = require('express');
const { parseProfilePhoto } = require('./validation');

function createProfileRouter(database) {
  const router = express.Router();

  router.get('/profile', (request, response) => {
    const profile = database.prepare(`
      SELECT display_name AS name, profile_photo IS NOT NULL AS hasPhoto
      FROM users WHERE id = ?
    `).get(request.user.id);
    response.set('Cache-Control', 'no-store');
    response.json({
      profile: {
        name: profile.name.trim() || request.user.name,
        hasPhoto: Boolean(profile.hasPhoto)
      }
    });
  });

  router.put('/profile', (request, response) => {
    const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
    if (!name || name.length > 80) {
      return response.status(400).json({ error: 'Name must be between 1 and 80 characters.' });
    }

    const hasPhoto = Object.prototype.hasOwnProperty.call(request.body, 'photo');
    let photo;
    if (hasPhoto && request.body.photo !== null) {
      if (typeof request.body.photo !== 'string') {
        return response.status(400).json({ error: 'Choose a PNG, JPEG, or WebP profile photo no larger than 2 MB.' });
      }
      photo = parseProfilePhoto(request.body.photo);
      if (!photo) {
        return response.status(400).json({ error: 'Choose a valid PNG, JPEG, or WebP profile photo no larger than 2 MB.' });
      }
    }

    if (!hasPhoto) {
      database.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name, request.user.id);
    } else if (request.body.photo === null) {
      database.prepare(`
        UPDATE users SET display_name = ?, profile_photo = NULL, profile_photo_mime = NULL
        WHERE id = ?
      `).run(name, request.user.id);
    } else {
      database.prepare(`
        UPDATE users SET display_name = ?, profile_photo = ?, profile_photo_mime = ?
        WHERE id = ?
      `).run(name, photo.data, photo.mimeType, request.user.id);
    }

    response.json({
      profile: {
        name,
        hasPhoto: hasPhoto ? request.body.photo !== null : Boolean(
          database.prepare('SELECT profile_photo FROM users WHERE id = ?').get(request.user.id).profile_photo
        )
      }
    });
  });

  router.get('/profile/photo', (request, response) => {
    const profile = database.prepare(`
      SELECT profile_photo AS photo, profile_photo_mime AS mimeType
      FROM users WHERE id = ?
    `).get(request.user.id);
    if (!profile.photo) {
      return response.status(404).end();
    }
    response.set({
      'Cache-Control': 'no-store',
      'Content-Type': profile.mimeType,
      'Content-Length': profile.photo.length,
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(profile.photo);
  });

  return router;
}

module.exports = { createProfileRouter };
