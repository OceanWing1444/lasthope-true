import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
import { config } from '../config.js'

const absoluteDbPath = path.isAbsolute(config.sqliteDbPath)
  ? config.sqliteDbPath
  : path.resolve(process.cwd(), config.sqliteDbPath)

fs.mkdirSync(path.dirname(absoluteDbPath), { recursive: true })

export const db = new Database(absoluteDbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

function sanitizeIdentifier(value) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new Error(`Unsafe SQL identifier: ${value}`)
  }
  return value
}

function ensureColumn(tableName, columnName, columnDefinition) {
  const safeTable = sanitizeIdentifier(tableName)
  const safeColumn = sanitizeIdentifier(columnName)

  const columns = db.prepare(`PRAGMA table_info(${safeTable})`).all()
  const exists = columns.some((column) => column.name === safeColumn)

  if (!exists) {
    db.exec(
      `ALTER TABLE ${safeTable} ADD COLUMN ${safeColumn} ${columnDefinition}`
    )
  }
}

function runMigrations() {
  ensureColumn('incidents', 'ai_severity', 'REAL')
  ensureColumn('incidents', 'ai_radius_km', 'REAL')
  ensureColumn('incidents', 'ai_disaster_type', 'TEXT')
  ensureColumn('incidents', 'ai_confidence', 'REAL')
  ensureColumn('incidents', 'ai_estimated_people', 'INTEGER')
  ensureColumn('incidents', 'ai_recommended_per_person_minor', 'TEXT')
  ensureColumn('incidents', 'ai_recommended_total_minor', 'TEXT')
}

export function initializeDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      user_id INTEGER PRIMARY KEY,
      full_name TEXT NOT NULL,
      city TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      wallet_address_url TEXT NOT NULL,
      bio TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS danger_zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      radius_km REAL NOT NULL,
      severity INTEGER NOT NULL CHECK (severity BETWEEN 1 AND 10),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      risk_score REAL NOT NULL,
      risk_label TEXT NOT NULL,
      analysis_summary TEXT NOT NULL,
      ai_severity REAL,
      ai_radius_km REAL,
      ai_disaster_type TEXT,
      ai_confidence REAL,
      ai_estimated_people INTEGER,
      ai_recommended_per_person_minor TEXT,
      ai_recommended_total_minor TEXT,
      status TEXT NOT NULL DEFAULT 'submitted',
      payout_request_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS donations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      donor_wallet_address_url TEXT NOT NULL,
      receiver_wallet_address_url TEXT NOT NULL,
      amount_minor TEXT NOT NULL,
      status TEXT NOT NULL,
      approval_url TEXT,
      callback_nonce TEXT,
      continue_uri TEXT,
      continue_access_token TEXT,
      interact_ref TEXT,
      incoming_payment_id TEXT,
      quote_id TEXT,
      outgoing_payment_id TEXT,
      debit_amount_value TEXT,
      debit_asset_code TEXT,
      debit_asset_scale INTEGER,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payout_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      incident_id INTEGER NOT NULL,
      receiver_wallet_address_url TEXT NOT NULL,
      amount_minor TEXT NOT NULL,
      status TEXT NOT NULL,
      approval_url TEXT,
      callback_nonce TEXT,
      continue_uri TEXT,
      continue_access_token TEXT,
      interact_ref TEXT,
      incoming_payment_id TEXT,
      quote_id TEXT,
      outgoing_payment_id TEXT,
      debit_amount_value TEXT,
      debit_asset_code TEXT,
      debit_asset_scale INTEGER,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      user_id INTEGER,
      incident_id INTEGER,
      payout_request_id INTEGER,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  runMigrations()
}

export function ensureAdminUser() {
  const existing = db
    .prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
    .get(config.adminEmail)

  if (existing) {
    return existing.id
  }

  const passwordHash = bcrypt.hashSync(config.adminPassword, 10)

  const userResult = db
    .prepare(
      `INSERT INTO users (email, password_hash, role)
       VALUES (?, ?, 'admin')`
    )
    .run(config.adminEmail, passwordHash)

  db.prepare(
    `INSERT INTO profiles (user_id, full_name, city, latitude, longitude, wallet_address_url, bio)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userResult.lastInsertRowid,
    'System Admin',
    'HQ',
    0,
    0,
    config.openPayments.treasuryWalletAddressUrl,
    'Auto-created administrator account.'
  )

  return userResult.lastInsertRowid
}

export function seedDangerZones() {
  const row = db.prepare('SELECT COUNT(*) AS count FROM danger_zones').get()
  if (row.count > 0) {
    return
  }

  const insert = db.prepare(
    `INSERT INTO danger_zones (name, latitude, longitude, radius_km, severity, active)
     VALUES (?, ?, ?, ?, ?, 1)`
  )

  const defaults = [
    ['Flood Plain Sector A', 23.8103, 90.4125, 12, 8],
    ['Wildfire Ridge', 34.0522, -118.2437, 20, 9],
    ['Conflict Corridor', 33.3152, 44.3661, 15, 10]
  ]

  const transaction = db.transaction(() => {
    for (const zone of defaults) {
      insert.run(...zone)
    }
  })

  transaction()
}

export function writeAuditEvent(event) {
  db.prepare(
    `INSERT INTO audit_events (event_type, user_id, incident_id, payout_request_id, details_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    event.eventType,
    event.userId || null,
    event.incidentId || null,
    event.payoutRequestId || null,
    JSON.stringify(event.details || {})
  )
}
