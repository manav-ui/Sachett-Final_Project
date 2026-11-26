const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const defaultDatabasePath = path.join(__dirname, '..', 'data', 'safety-app.sqlite');

function createDatabase(databasePath = process.env.SAFETY_DB_PATH || defaultDatabasePath) {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      profile_photo BLOB,
      profile_photo_mime TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, phone)
    );

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
      message TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy REAL,
      tracking_token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_id INTEGER NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
      contact_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'not_configured')),
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voice_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      phrase TEXT NOT NULL,
      matched_text TEXT NOT NULL,
      score REAL NOT NULL,
      alert_message TEXT NOT NULL,
      last_sentence TEXT NOT NULL,
      sms_preview TEXT NOT NULL,
      voice_timestamp TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'canceled', 'escalated')),
      created_at TEXT NOT NULL,
      canceled_at TEXT,
      escalated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS voice_emergencies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voice_alert_id INTEGER NOT NULL UNIQUE REFERENCES voice_alerts(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tracking_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS voice_locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      emergency_id INTEGER NOT NULL REFERENCES voice_emergencies(id) ON DELETE CASCADE,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy REAL,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS voice_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      emergency_id INTEGER NOT NULL REFERENCES voice_emergencies(id) ON DELETE CASCADE,
      contact_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'not_configured')),
      details TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS alerts_created_at_idx ON alerts(created_at DESC);
    CREATE INDEX IF NOT EXISTS deliveries_alert_id_idx ON deliveries(alert_id);
    CREATE INDEX IF NOT EXISTS voice_alerts_user_status_idx ON voice_alerts(user_id, status);
    CREATE INDEX IF NOT EXISTS voice_locations_emergency_timestamp_idx
      ON voice_locations(emergency_id, timestamp DESC);
    CREATE INDEX IF NOT EXISTS voice_deliveries_emergency_id_idx
      ON voice_deliveries(emergency_id);
  `);

  const userColumns = database.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'display_name')) {
    database.exec("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
  }
  if (!userColumns.some((column) => column.name === 'profile_photo')) {
    database.exec('ALTER TABLE users ADD COLUMN profile_photo BLOB');
  }
  if (!userColumns.some((column) => column.name === 'profile_photo_mime')) {
    database.exec('ALTER TABLE users ADD COLUMN profile_photo_mime TEXT');
  }

  const contactColumns = database.prepare('PRAGMA table_info(contacts)').all();
  if (!contactColumns.some((column) => column.name === 'user_id')) {
    database.exec(`
      ALTER TABLE contacts RENAME TO contacts_legacy;
      CREATE TABLE contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, phone)
      );
      INSERT INTO contacts (id, name, phone, created_at)
      SELECT id, name, phone, created_at FROM contacts_legacy;
      DROP TABLE contacts_legacy;
    `);
  }

  const alertColumns = database.prepare('PRAGMA table_info(alerts)').all();
  if (!alertColumns.some((column) => column.name === 'user_id')) {
    database.exec(
      'ALTER TABLE alerts ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE'
    );
  }

  const indianMobilePattern = /^[6-9]\d{9}$/;
  const existingContacts = database.prepare(
    'SELECT id, phone FROM contacts ORDER BY id'
  ).all();
  const updatePhone = database.prepare('UPDATE contacts SET phone = ? WHERE id = ?');
  const deleteContact = database.prepare('DELETE FROM contacts WHERE id = ?');
  const seenNumbers = new Set();
  const contactsToNormalize = [];
  let removedContacts = 0;

  for (const contact of existingContacts) {
    let phone = contact.phone.replace(/\D/g, '');
    if (phone.length === 12 && phone.startsWith('91')) {
      phone = phone.slice(2);
    }

    if (!indianMobilePattern.test(phone) || seenNumbers.has(phone)) {
      deleteContact.run(contact.id);
      removedContacts += 1;
      continue;
    }

    seenNumbers.add(phone);
    contactsToNormalize.push({ id: contact.id, phone });
  }

  for (const contact of contactsToNormalize) {
    updatePhone.run(contact.phone, contact.id);
  }

  if (removedContacts > 0) {
    console.warn(
      `Removed ${removedContacts} existing emergency contact(s) with non-Indian or duplicate numbers.`
    );
  }

  return database;
}

module.exports = { createDatabase };
