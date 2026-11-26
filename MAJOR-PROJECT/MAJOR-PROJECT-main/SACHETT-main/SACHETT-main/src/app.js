const path = require('node:path');
const express = require('express');
const { createDatabase } = require('./database');
const { createAuthRouter } = require('./auth-routes');
const { createProfileRouter } = require('./profile-routes');
const { createContactRouter } = require('./contact-routes');
const { createAlertRouter } = require('./alert-routes');
const { createTrackingRouter } = require('./tracking-routes');
const { createVoiceRoutes } = require('./voice-routes');

const app = express();
const database = createDatabase();
const publicDirectory = path.join(__dirname, '..', 'public');
const voiceRoutes = createVoiceRoutes(database);
const { webhookRouter: voiceWebhookRouter, router: voiceRouter } = voiceRoutes;
const { router: authRouter, requireUser } = createAuthRouter(database, {
  onAccountDeleted: voiceRoutes.stopForUser
});

app.locals.database = database;

app.use((request, response, next) => {
  response.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });
  next();
});
app.use(express.json({ limit: '3mb' }));
app.use('/api', (request, response, next) => {
  if (
    ['POST', 'PUT', 'PATCH'].includes(request.method)
    && (!request.body || typeof request.body !== 'object' || Array.isArray(request.body))
  ) {
    return response.status(400).json({ error: 'Request body must be a JSON object.' });
  }
  next();
});
app.use(express.static(publicDirectory));

app.get('/api/health', (request, response) => {
  response.json({ status: 'ok' });
});

app.use('/api', authRouter);
app.use(createTrackingRouter(database, publicDirectory));
app.use('/api', voiceWebhookRouter);
app.use('/api', requireUser);
app.use('/api', createProfileRouter(database));
app.use('/api', createContactRouter(database));
app.use('/api', createAlertRouter(database));
app.use('/api', voiceRouter);

app.use('/api', (request, response) => {
  response.status(404).json({ error: 'API route not found.' });
});

app.use((error, request, response, next) => {
  if (response.headersSent) {
    return next(error);
  }
  if (error.type === 'entity.parse.failed') {
    return response.status(400).json({ error: 'Request body must contain valid JSON.' });
  }
  if (error.type === 'entity.too.large') {
    return response.status(413).json({ error: 'Request body is too large.' });
  }
  console.error('Unhandled request error:', error);
  response.status(500).json({ error: 'An unexpected server error occurred.' });
});

module.exports = app;
