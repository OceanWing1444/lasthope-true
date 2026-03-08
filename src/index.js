import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import cors from 'cors'
import morgan from 'morgan'
import bcrypt from 'bcryptjs'
import { OpenPaymentsClientError } from '@interledger/open-payments'
import { config } from './config.js'
import {
  db,
  ensureAdminUser,
  initializeDatabase,
  seedDangerZones
} from './db/sqlite.js'
import { requireAdmin, requireAuth, signAccessToken } from './middleware/auth.js'
import {
  initClickHouse,
  isClickHouseEnabled,
  logEvent
} from './services/clickhouseService.js'
import {
  finalizeInteractiveDonation,
  finalizeInteractivePayout,
  startInteractiveDonation,
  startInteractivePayout
} from './services/openPaymentsService.js'
import { inferDisasterSignals } from './services/geminiService.js'
import { analyzeIncident } from './services/riskService.js'

initializeDatabase()
const adminId = ensureAdminUser()
seedDangerZones()
await initClickHouse()

console.log(`[bootstrap] admin account ready with user id ${adminId}`)

const app = express()
app.use(cors())
app.use(express.json({ limit: '1mb' }))
app.use(morgan('dev'))

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const publicDir = path.resolve(__dirname, '..', 'public')

function parseNumber(value, fieldName) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`${fieldName} must be a valid number`)
  }
  return parsed
}

function parseMinorAmount(value, fieldName) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${fieldName} must be a positive number`)
  }
  return String(Math.round(parsed))
}

function getProfile(userId) {
  return db
    .prepare(
      `SELECT user_id, full_name, city, latitude, longitude, wallet_address_url, bio, updated_at
       FROM profiles
       WHERE user_id = ?`
    )
    .get(userId)
}

function toClientUser(user) {
  const profile = getProfile(user.id)
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    createdAt: user.created_at,
    profile: profile
      ? {
          fullName: profile.full_name,
          city: profile.city,
          latitude: profile.latitude,
          longitude: profile.longitude,
          walletAddressUrl: profile.wallet_address_url,
          bio: profile.bio,
          updatedAt: profile.updated_at
        }
      : null
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'lasthope-payout-demo',
    clickhouseEnabled: isClickHouseEnabled(),
    time: new Date().toISOString()
  })
})

app.post('/api/auth/register', async (req, res) => {
  const {
    email,
    password,
    fullName,
    city,
    walletAddressUrl,
    latitude,
    longitude,
    bio
  } = req.body || {}

  if (
    !email ||
    !password ||
    !fullName ||
    !city ||
    !walletAddressUrl ||
    latitude === undefined ||
    longitude === undefined
  ) {
    return res.status(400).json({
      error:
        'email, password, fullName, city, walletAddressUrl, latitude and longitude are required'
    })
  }

  if (!walletAddressUrl.startsWith('https://')) {
    return res
      .status(400)
      .json({ error: 'walletAddressUrl must start with https://' })
  }

  const normalizedEmail = String(email).trim().toLowerCase()

  const existing = db
    .prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
    .get(normalizedEmail)

  if (existing) {
    return res.status(409).json({ error: 'Email already registered' })
  }

  let userId
  try {
    const lat = parseNumber(latitude, 'latitude')
    const lon = parseNumber(longitude, 'longitude')
    const passwordHash = await bcrypt.hash(String(password), 10)

    const tx = db.transaction(() => {
      const userResult = db
        .prepare(
          `INSERT INTO users (email, password_hash, role)
           VALUES (?, ?, 'user')`
        )
        .run(normalizedEmail, passwordHash)

      db.prepare(
        `INSERT INTO profiles (user_id, full_name, city, latitude, longitude, wallet_address_url, bio)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        userResult.lastInsertRowid,
        String(fullName),
        String(city),
        lat,
        lon,
        String(walletAddressUrl),
        String(bio || '')
      )

      return Number(userResult.lastInsertRowid)
    })

    userId = tx()
  } catch (error) {
    return res.status(400).json({ error: error.message })
  }

  const user = db
    .prepare('SELECT id, email, role, created_at FROM users WHERE id = ?')
    .get(userId)

  const token = signAccessToken(user)

  await logEvent({
    eventType: 'user_registered',
    userId,
    status: 'ok',
    details: {
      city,
      walletAddressUrl
    }
  })

  return res.status(201).json({ token, user: toClientUser(user) })
})

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {}

  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' })
  }

  const normalizedEmail = String(email).trim().toLowerCase()

  const user = db
    .prepare(
      `SELECT id, email, role, password_hash, created_at
       FROM users
       WHERE email = ?
       LIMIT 1`
    )
    .get(normalizedEmail)

  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' })
  }

  const validPassword = await bcrypt.compare(String(password), user.password_hash)
  if (!validPassword) {
    return res.status(401).json({ error: 'Invalid credentials' })
  }

  const token = signAccessToken(user)
  return res.json({ token, user: toClientUser(user) })
})

app.get('/api/me', requireAuth, (req, res) => {
  return res.json({ user: toClientUser(req.user) })
})

app.put('/api/profile', requireAuth, async (req, res) => {
  const profile = getProfile(req.user.id)
  if (!profile) {
    return res.status(404).json({ error: 'Profile not found' })
  }

  const {
    fullName,
    city,
    walletAddressUrl,
    latitude,
    longitude,
    bio
  } = req.body || {}

  const nextProfile = {
    fullName: fullName ?? profile.full_name,
    city: city ?? profile.city,
    walletAddressUrl: walletAddressUrl ?? profile.wallet_address_url,
    latitude: latitude ?? profile.latitude,
    longitude: longitude ?? profile.longitude,
    bio: bio ?? profile.bio
  }

  if (!String(nextProfile.walletAddressUrl).startsWith('https://')) {
    return res
      .status(400)
      .json({ error: 'walletAddressUrl must start with https://' })
  }

  try {
    const lat = parseNumber(nextProfile.latitude, 'latitude')
    const lon = parseNumber(nextProfile.longitude, 'longitude')

    db.prepare(
      `UPDATE profiles
       SET full_name = ?,
           city = ?,
           latitude = ?,
           longitude = ?,
           wallet_address_url = ?,
           bio = ?,
           updated_at = datetime('now')
       WHERE user_id = ?`
    ).run(
      String(nextProfile.fullName),
      String(nextProfile.city),
      lat,
      lon,
      String(nextProfile.walletAddressUrl),
      String(nextProfile.bio || ''),
      req.user.id
    )
  } catch (error) {
    return res.status(400).json({ error: error.message })
  }

  await logEvent({
    eventType: 'profile_updated',
    userId: req.user.id,
    status: 'ok'
  })

  return res.json({ user: toClientUser(req.user) })
})

app.get('/api/danger-zones', requireAuth, (_req, res) => {
  const zones = db
    .prepare(
      `SELECT id, name, latitude, longitude, radius_km, severity, active, created_at
       FROM danger_zones
       WHERE active = 1
       ORDER BY severity DESC, id DESC`
    )
    .all()

  return res.json({ zones })
})

app.post('/api/admin/danger-zones', requireAuth, requireAdmin, async (req, res) => {
  const { name, latitude, longitude, radiusKm, severity } = req.body || {}

  if (
    !name ||
    latitude === undefined ||
    longitude === undefined ||
    radiusKm === undefined ||
    severity === undefined
  ) {
    return res.status(400).json({
      error: 'name, latitude, longitude, radiusKm and severity are required'
    })
  }

  let zoneId
  try {
    const lat = parseNumber(latitude, 'latitude')
    const lon = parseNumber(longitude, 'longitude')
    const radius = parseNumber(radiusKm, 'radiusKm')
    const sev = Math.round(parseNumber(severity, 'severity'))

    if (sev < 1 || sev > 10) {
      return res.status(400).json({ error: 'severity must be from 1 to 10' })
    }

    const result = db
      .prepare(
        `INSERT INTO danger_zones (name, latitude, longitude, radius_km, severity, active)
         VALUES (?, ?, ?, ?, ?, 1)`
      )
      .run(String(name), lat, lon, radius, sev)

    zoneId = Number(result.lastInsertRowid)
  } catch (error) {
    return res.status(400).json({ error: error.message })
  }

  await logEvent({
    eventType: 'danger_zone_created',
    userId: req.user.id,
    status: 'ok',
    details: { zoneId, name }
  })

  return res.status(201).json({
    zone: db
      .prepare('SELECT * FROM danger_zones WHERE id = ?')
      .get(zoneId)
  })
})

app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
  const users = db
    .prepare(
      `SELECT
          u.id,
          u.email,
          u.role,
          u.created_at,
          p.full_name,
          p.city,
          p.wallet_address_url,
          COUNT(i.id) AS incident_count
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN incidents i ON i.user_id = u.id
       GROUP BY u.id
       ORDER BY u.id DESC`
    )
    .all()

  return res.json({ users })
})

app.post('/api/incidents', requireAuth, async (req, res) => {
  const { title, description, latitude, longitude, amountMinor } = req.body || {}

  if (!title || !description) {
    return res.status(400).json({ error: 'title and description are required' })
  }

  const profile = getProfile(req.user.id)
  if (!profile) {
    return res.status(400).json({ error: 'Profile is required before reporting' })
  }

  let reportLat
  let reportLon
  let requestedPayoutAmountMinor = null

  try {
    reportLat = parseNumber(latitude ?? profile.latitude, 'latitude')
    reportLon = parseNumber(longitude ?? profile.longitude, 'longitude')

    if (amountMinor !== undefined && amountMinor !== null && amountMinor !== '') {
      requestedPayoutAmountMinor = parseMinorAmount(amountMinor, 'amountMinor')
    }
  } catch (error) {
    return res.status(400).json({ error: error.message })
  }

  const dangerZones = db
    .prepare(
      `SELECT id, name, latitude, longitude, radius_km, severity
       FROM danger_zones
       WHERE active = 1`
    )
    .all()

  const geminiAssessment = await inferDisasterSignals({
    title: String(title),
    description: String(description),
    city: profile.city,
    latitude: reportLat,
    longitude: reportLon
  })

  const analysis = analyzeIncident({
    description: String(description),
    latitude: reportLat,
    longitude: reportLon,
    dangerZones,
    aiAssessment: geminiAssessment
  })

  const incidentResult = db
    .prepare(
      `INSERT INTO incidents (
         user_id,
         title,
         description,
         latitude,
         longitude,
         risk_score,
         risk_label,
         analysis_summary,
         ai_severity,
         ai_radius_km,
         ai_disaster_type,
         ai_confidence,
         ai_estimated_people,
         ai_recommended_per_person_minor,
         ai_recommended_total_minor,
         status
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user.id,
      String(title),
      String(description),
      reportLat,
      reportLon,
      analysis.score,
      analysis.label,
      analysis.summary,
      analysis.ai.available ? analysis.ai.severity : null,
      analysis.ai.available ? analysis.ai.radiusKm : null,
      analysis.ai.available ? analysis.ai.disasterType : null,
      analysis.ai.available ? analysis.ai.confidence : null,
      analysis.estimatedPeople,
      String(analysis.recommendedPayoutPerPersonMinor),
      String(analysis.recommendedTotalPayoutMinor),
      analysis.shouldAutoPayout ? 'risk_verified' : 'submitted'
    )

  const incidentId = Number(incidentResult.lastInsertRowid)

  await logEvent({
    eventType: 'incident_submitted',
    userId: req.user.id,
    incidentId,
    status: analysis.label,
    details: {
      score: analysis.score,
      summary: analysis.summary,
      ai: analysis.ai,
      recommendedPayoutPerPersonMinor: analysis.recommendedPayoutPerPersonMinor,
      recommendedTotalPayoutMinor: analysis.recommendedTotalPayoutMinor
    }
  })

  let payoutResponse = null

  if (analysis.shouldAutoPayout) {
    const payoutAmount =
      requestedPayoutAmountMinor ||
      String(analysis.recommendedPayoutPerPersonMinor) ||
      config.payoutAmountMinor

    const payoutResult = db
      .prepare(
        `INSERT INTO payout_requests (user_id, incident_id, receiver_wallet_address_url, amount_minor, status)
         VALUES (?, ?, ?, ?, 'starting')`
      )
      .run(req.user.id, incidentId, profile.wallet_address_url, payoutAmount)

    const payoutRequestId = Number(payoutResult.lastInsertRowid)

    db.prepare(
      `UPDATE incidents
       SET status = 'payout_initializing', payout_request_id = ?
       WHERE id = ?`
    ).run(payoutRequestId, incidentId)

    try {
      const payoutFlow = await startInteractivePayout({
        payoutRequestId,
        receiverWalletAddressUrl: profile.wallet_address_url,
        amountMinor: payoutAmount
      })

      db.prepare(
        `UPDATE payout_requests
         SET status = 'awaiting_interaction',
             approval_url = ?,
             callback_nonce = ?,
             continue_uri = ?,
             continue_access_token = ?,
             incoming_payment_id = ?,
             quote_id = ?,
             debit_amount_value = ?,
             debit_asset_code = ?,
             debit_asset_scale = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        payoutFlow.approvalUrl,
        payoutFlow.callbackNonce,
        payoutFlow.continueUri,
        payoutFlow.continueAccessToken,
        payoutFlow.incomingPaymentId,
        payoutFlow.quoteId,
        payoutFlow.debitAmount.value,
        payoutFlow.debitAmount.assetCode,
        payoutFlow.debitAmount.assetScale,
        payoutRequestId
      )

      db.prepare(`UPDATE incidents SET status = 'awaiting_interaction' WHERE id = ?`).run(
        incidentId
      )

      payoutResponse = {
        id: payoutRequestId,
        status: 'awaiting_interaction',
        approvalUrl: payoutFlow.approvalUrl,
        amountMinor: payoutAmount,
        debitAmount: payoutFlow.debitAmount
      }

      await logEvent({
        eventType: 'payout_started',
        userId: req.user.id,
        incidentId,
        payoutRequestId,
        status: 'awaiting_interaction',
        amountMinor: payoutAmount,
        assetCode: payoutFlow.debitAmount.assetCode,
        details: {
          quoteId: payoutFlow.quoteId,
          incomingPaymentId: payoutFlow.incomingPaymentId
        }
      })
    } catch (error) {
      const message =
        error instanceof OpenPaymentsClientError
          ? `${error.message}${error.description ? `: ${error.description}` : ''}`
          : error.message

      db.prepare(
        `UPDATE payout_requests
         SET status = 'failed', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(message, payoutRequestId)

      db.prepare(`UPDATE incidents SET status = 'payout_failed' WHERE id = ?`).run(
        incidentId
      )

      await logEvent({
        eventType: 'payout_failed',
        userId: req.user.id,
        incidentId,
        payoutRequestId,
        status: 'failed',
        amountMinor: payoutAmount,
        details: { message }
      })

      payoutResponse = {
        id: payoutRequestId,
        status: 'failed',
        error: message
      }
    }
  }

  const incident = db
    .prepare(
      `SELECT id, title, description, latitude, longitude, risk_score, risk_label, analysis_summary, ai_severity, ai_radius_km, ai_disaster_type, ai_confidence, ai_estimated_people, ai_recommended_per_person_minor, ai_recommended_total_minor, status, payout_request_id, created_at
       FROM incidents
       WHERE id = ?`
    )
    .get(incidentId)

  return res.status(201).json({ incident, analysis, payout: payoutResponse })
})

app.get('/api/incidents', requireAuth, (req, res) => {
  const incidents = db
    .prepare(
      `SELECT
         i.id,
         i.title,
         i.description,
         i.latitude,
         i.longitude,
         i.risk_score,
         i.risk_label,
         i.analysis_summary,
         i.ai_severity,
         i.ai_radius_km,
         i.ai_disaster_type,
         i.ai_confidence,
         i.ai_estimated_people,
         i.ai_recommended_per_person_minor,
         i.ai_recommended_total_minor,
         i.status,
         i.created_at,
         p.id AS payout_id,
         p.status AS payout_status,
         p.amount_minor,
         p.approval_url,
         p.error_message
       FROM incidents i
       LEFT JOIN payout_requests p ON p.id = i.payout_request_id
       WHERE i.user_id = ?
       ORDER BY i.id DESC`
    )
    .all(req.user.id)

  return res.json({ incidents })
})

app.get('/api/payouts', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin'

  const payouts = isAdmin
    ? db
        .prepare(
          `SELECT p.*, u.email, i.title AS incident_title
           FROM payout_requests p
           JOIN users u ON u.id = p.user_id
           JOIN incidents i ON i.id = p.incident_id
           ORDER BY p.id DESC`
        )
        .all()
    : db
        .prepare(
          `SELECT p.*, u.email, i.title AS incident_title
           FROM payout_requests p
           JOIN users u ON u.id = p.user_id
           JOIN incidents i ON i.id = p.incident_id
           WHERE p.user_id = ?
           ORDER BY p.id DESC`
        )
        .all(req.user.id)

  return res.json({ payouts })
})

app.get('/api/donations', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin'

  const donations = isAdmin
    ? db
        .prepare(
          `SELECT d.*, u.email
           FROM donations d
           JOIN users u ON u.id = d.user_id
           ORDER BY d.id DESC`
        )
        .all()
    : db
        .prepare(
          `SELECT d.*, u.email
           FROM donations d
           JOIN users u ON u.id = d.user_id
           WHERE d.user_id = ?
           ORDER BY d.id DESC`
        )
        .all(req.user.id)

  return res.json({ donations })
})

app.post('/api/donations/start', requireAuth, async (req, res) => {
  const { amountMinor } = req.body || {}

  const profile = getProfile(req.user.id)
  if (!profile) {
    return res.status(400).json({ error: 'Profile is required before donating' })
  }

  if (!String(profile.wallet_address_url).startsWith('https://')) {
    return res.status(400).json({
      error: 'Your profile walletAddressUrl must start with https://'
    })
  }

  let donationAmountMinor
  try {
    donationAmountMinor = parseMinorAmount(
      amountMinor || config.payoutAmountMinor,
      'amountMinor'
    )
  } catch (error) {
    return res.status(400).json({ error: error.message })
  }

  const result = db
    .prepare(
      `INSERT INTO donations (
         user_id,
         donor_wallet_address_url,
         receiver_wallet_address_url,
         amount_minor,
         status
       ) VALUES (?, ?, ?, ?, 'starting')`
    )
    .run(
      req.user.id,
      profile.wallet_address_url,
      config.openPayments.treasuryWalletAddressUrl,
      donationAmountMinor
    )

  const donationId = Number(result.lastInsertRowid)

  try {
    const donationFlow = await startInteractiveDonation({
      donationId,
      donorWalletAddressUrl: profile.wallet_address_url,
      amountMinor: donationAmountMinor
    })

    db.prepare(
      `UPDATE donations
       SET status = 'awaiting_interaction',
           approval_url = ?,
           callback_nonce = ?,
           continue_uri = ?,
           continue_access_token = ?,
           incoming_payment_id = ?,
           quote_id = ?,
           debit_amount_value = ?,
           debit_asset_code = ?,
           debit_asset_scale = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      donationFlow.approvalUrl,
      donationFlow.callbackNonce,
      donationFlow.continueUri,
      donationFlow.continueAccessToken,
      donationFlow.incomingPaymentId,
      donationFlow.quoteId,
      donationFlow.debitAmount.value,
      donationFlow.debitAmount.assetCode,
      donationFlow.debitAmount.assetScale,
      donationId
    )

    await logEvent({
      eventType: 'donation_started',
      userId: req.user.id,
      status: 'awaiting_interaction',
      amountMinor: donationAmountMinor,
      assetCode: donationFlow.debitAmount.assetCode,
      details: {
        donationId,
        quoteId: donationFlow.quoteId,
        incomingPaymentId: donationFlow.incomingPaymentId
      }
    })

    return res.status(201).json({
      donation: {
        id: donationId,
        status: 'awaiting_interaction',
        amountMinor: donationAmountMinor,
        approvalUrl: donationFlow.approvalUrl,
        debitAmount: donationFlow.debitAmount
      }
    })
  } catch (error) {
    const message =
      error instanceof OpenPaymentsClientError
        ? `${error.message}${error.description ? `: ${error.description}` : ''}`
        : error.message

    db.prepare(
      `UPDATE donations
       SET status = 'failed',
           error_message = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(message, donationId)

    await logEvent({
      eventType: 'donation_failed',
      userId: req.user.id,
      status: 'failed',
      amountMinor: donationAmountMinor,
      details: { donationId, message }
    })

    return res.status(500).json({
      error: message,
      donation: {
        id: donationId,
        status: 'failed'
      }
    })
  }
})

app.post('/api/donations/:id/finalize', requireAuth, async (req, res) => {
  const donationId = Number(req.params.id)
  if (!Number.isInteger(donationId)) {
    return res.status(400).json({ error: 'Invalid donation id' })
  }

  const donation = db
    .prepare(
      `SELECT *
       FROM donations
       WHERE id = ?`
    )
    .get(donationId)

  if (!donation) {
    return res.status(404).json({ error: 'Donation not found' })
  }

  if (req.user.role !== 'admin' && donation.user_id !== req.user.id) {
    return res.status(403).json({ error: 'Not allowed to finalize this donation' })
  }

  if (donation.status === 'completed') {
    return res.json({
      donation: {
        id: donation.id,
        status: donation.status,
        outgoingPaymentId: donation.outgoing_payment_id
      }
    })
  }

  if (!donation.interact_ref) {
    return res.status(409).json({
      error: 'No interact_ref received yet. Open approvalUrl and approve first.'
    })
  }

  if (!donation.continue_uri || !donation.continue_access_token || !donation.quote_id) {
    return res.status(409).json({
      error: 'Donation grant continuation data is missing'
    })
  }

  try {
    const finalized = await finalizeInteractiveDonation({
      continueUri: donation.continue_uri,
      continueAccessToken: donation.continue_access_token,
      interactRef: donation.interact_ref,
      quoteId: donation.quote_id,
      donorWalletAddressUrl: donation.donor_wallet_address_url
    })

    db.prepare(
      `UPDATE donations
       SET status = 'completed',
           outgoing_payment_id = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(finalized.outgoingPayment.id, donation.id)

    await logEvent({
      eventType: 'donation_completed',
      userId: donation.user_id,
      status: 'completed',
      amountMinor: donation.amount_minor,
      assetCode: donation.debit_asset_code,
      details: {
        donationId: donation.id,
        outgoingPaymentId: finalized.outgoingPayment.id
      }
    })

    return res.json({
      donation: {
        id: donation.id,
        status: 'completed',
        outgoingPayment: finalized.outgoingPayment
      }
    })
  } catch (error) {
    const message =
      error instanceof OpenPaymentsClientError
        ? `${error.message}${error.description ? `: ${error.description}` : ''}`
        : error.message

    db.prepare(
      `UPDATE donations
       SET status = 'failed',
           error_message = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(message, donation.id)

    await logEvent({
      eventType: 'donation_failed',
      userId: donation.user_id,
      status: 'failed',
      amountMinor: donation.amount_minor,
      details: { donationId: donation.id, message }
    })

    return res.status(500).json({ error: message })
  }
})

app.get('/api/wallet-summary', requireAuth, (req, res) => {
  const isAdmin = req.user.role === 'admin'

  const payoutAggregateSql = `
    SELECT
      COUNT(*) AS total_payout_count,
      COALESCE(SUM(CAST(amount_minor AS INTEGER)), 0) AS total_amount_minor,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN CAST(amount_minor AS INTEGER) ELSE 0 END), 0) AS completed_amount_minor,
      COALESCE(SUM(CASE WHEN status NOT IN ('completed', 'failed') THEN CAST(amount_minor AS INTEGER) ELSE 0 END), 0) AS pending_amount_minor,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count
    FROM payout_requests
  `

  const donationAggregateSql = `
    SELECT
      COUNT(*) AS total_donation_count,
      COALESCE(SUM(CAST(amount_minor AS INTEGER)), 0) AS total_amount_minor,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN CAST(amount_minor AS INTEGER) ELSE 0 END), 0) AS completed_amount_minor,
      COALESCE(SUM(CASE WHEN status NOT IN ('completed', 'failed') THEN CAST(amount_minor AS INTEGER) ELSE 0 END), 0) AS pending_amount_minor,
      COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count
    FROM donations
  `

  const globalPayouts = db.prepare(payoutAggregateSql).get()
  const globalDonations = db.prepare(donationAggregateSql).get()

  const scopePayouts = isAdmin
    ? globalPayouts
    : db.prepare(`${payoutAggregateSql} WHERE user_id = ?`).get(req.user.id)

  const scopeDonations = isAdmin
    ? globalDonations
    : db.prepare(`${donationAggregateSql} WHERE user_id = ?`).get(req.user.id)

  const globalCompletedDonationAmountMinor = Number(
    globalDonations.completed_amount_minor || 0
  )
  const globalCompletedPayoutAmountMinor = Number(
    globalPayouts.completed_amount_minor || 0
  )
  const availableWalletAmountMinor =
    globalCompletedDonationAmountMinor - globalCompletedPayoutAmountMinor

  return res.json({
    summary: {
      scope: isAdmin ? 'global' : 'user',
      totalPayoutCount: Number(scopePayouts.total_payout_count || 0),
      completedPayoutCount: Number(scopePayouts.completed_count || 0),
      totalPayoutAmountMinor: Number(scopePayouts.total_amount_minor || 0),
      completedPayoutAmountMinor: Number(scopePayouts.completed_amount_minor || 0),
      pendingPayoutAmountMinor: Number(scopePayouts.pending_amount_minor || 0),
      totalDonationCount: Number(scopeDonations.total_donation_count || 0),
      completedDonationCount: Number(scopeDonations.completed_count || 0),
      totalDonationAmountMinor: Number(scopeDonations.total_amount_minor || 0),
      completedDonationAmountMinor: Number(
        scopeDonations.completed_amount_minor || 0
      ),
      pendingDonationAmountMinor: Number(scopeDonations.pending_amount_minor || 0),
      globalCompletedDonationAmountMinor,
      globalCompletedPayoutAmountMinor,
      availableWalletAmountMinor,
      walletDisplayedAmountMinor: availableWalletAmountMinor
    }
  })
})

app.get('/api/admin/payouts', requireAuth, requireAdmin, (_req, res) => {
  const payouts = db
    .prepare(
      `SELECT p.*, u.email, i.title AS incident_title
       FROM payout_requests p
       JOIN users u ON u.id = p.user_id
       JOIN incidents i ON i.id = p.incident_id
       ORDER BY p.id DESC`
    )
    .all()

  return res.json({ payouts })
})

app.post('/api/payouts/:id/finalize', requireAuth, async (req, res) => {
  const payoutId = Number(req.params.id)
  if (!Number.isInteger(payoutId)) {
    return res.status(400).json({ error: 'Invalid payout id' })
  }

  const payout = db
    .prepare(
      `SELECT p.*, i.user_id AS incident_owner
       FROM payout_requests p
       JOIN incidents i ON i.id = p.incident_id
       WHERE p.id = ?`
    )
    .get(payoutId)

  if (!payout) {
    return res.status(404).json({ error: 'Payout request not found' })
  }

  if (req.user.role !== 'admin' && payout.user_id !== req.user.id) {
    return res.status(403).json({ error: 'Not allowed to finalize this payout' })
  }

  if (payout.status === 'completed') {
    return res.json({
      payout: {
        id: payout.id,
        status: payout.status,
        outgoingPaymentId: payout.outgoing_payment_id
      }
    })
  }

  if (!payout.interact_ref) {
    return res.status(409).json({
      error:
        'No interact_ref received yet. Open approvalUrl in browser and approve first.'
    })
  }

  if (!payout.continue_uri || !payout.continue_access_token || !payout.quote_id) {
    return res.status(409).json({
      error: 'Payout grant continuation data is missing'
    })
  }

  try {
    const finalized = await finalizeInteractivePayout({
      continueUri: payout.continue_uri,
      continueAccessToken: payout.continue_access_token,
      interactRef: payout.interact_ref,
      quoteId: payout.quote_id
    })

    db.prepare(
      `UPDATE payout_requests
       SET status = 'completed',
           outgoing_payment_id = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(finalized.outgoingPayment.id, payout.id)

    db.prepare(`UPDATE incidents SET status = 'paid' WHERE id = ?`).run(
      payout.incident_id
    )

    await logEvent({
      eventType: 'payout_completed',
      userId: payout.user_id,
      incidentId: payout.incident_id,
      payoutRequestId: payout.id,
      status: 'completed',
      amountMinor: payout.amount_minor,
      assetCode: payout.debit_asset_code,
      details: {
        outgoingPaymentId: finalized.outgoingPayment.id
      }
    })

    return res.json({
      payout: {
        id: payout.id,
        status: 'completed',
        outgoingPayment: finalized.outgoingPayment
      }
    })
  } catch (error) {
    const message =
      error instanceof OpenPaymentsClientError
        ? `${error.message}${error.description ? `: ${error.description}` : ''}`
        : error.message

    db.prepare(
      `UPDATE payout_requests
       SET status = 'failed', error_message = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(message, payout.id)

    db.prepare(`UPDATE incidents SET status = 'payout_failed' WHERE id = ?`).run(
      payout.incident_id
    )

    await logEvent({
      eventType: 'payout_failed',
      userId: payout.user_id,
      incidentId: payout.incident_id,
      payoutRequestId: payout.id,
      status: 'failed',
      amountMinor: payout.amount_minor,
      details: { message }
    })

    return res.status(500).json({ error: message })
  }
})

app.get('/api/interledger/callback/:payoutRequestId', async (req, res) => {
  const payoutRequestId = Number(req.params.payoutRequestId)
  const interactRef = req.query.interact_ref

  if (!Number.isInteger(payoutRequestId) || !interactRef) {
    return res.status(400).send(`
      <html>
        <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center;">
          <h1>Invalid callback</h1>
          <p>Missing payoutRequestId or interact_ref.</p>
        </body>
      </html>
    `)
  }

  const payout = db
    .prepare('SELECT id, user_id, incident_id FROM payout_requests WHERE id = ?')
    .get(payoutRequestId)

  if (!payout) {
    return res.status(404).send(`
      <html>
        <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center;">
          <h1>Payout request not found</h1>
        </body>
      </html>
    `)
  }

  db.prepare(
    `UPDATE payout_requests
     SET interact_ref = ?, status = 'callback_received', updated_at = datetime('now')
     WHERE id = ?`
  ).run(String(interactRef), payoutRequestId)

  db.prepare(`UPDATE incidents SET status = 'ready_to_finalize' WHERE id = ?`).run(
    payout.incident_id
  )

  await logEvent({
    eventType: 'payout_callback_received',
    userId: payout.user_id,
    incidentId: payout.incident_id,
    payoutRequestId,
    status: 'callback_received',
    details: { interactRef: String(interactRef) }
  })

  return res.send(`
    <html>
      <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center; background: #0b1f26; color: #f5f8f9;">
        <img src="/assets/logo.svg" alt="LastHope" width="220" style="margin-bottom: 1.5rem;" />
        <h1>Grant Accepted</h1>
        <p>Return to LastHope dashboard and click <strong>Finalize payout</strong>.</p>
      </body>
    </html>
  `)
})

app.get('/api/interledger/donation-callback/:donationId', async (req, res) => {
  const donationId = Number(req.params.donationId)
  const interactRef = req.query.interact_ref

  if (!Number.isInteger(donationId) || !interactRef) {
    return res.status(400).send(`
      <html>
        <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center;">
          <h1>Invalid callback</h1>
          <p>Missing donationId or interact_ref.</p>
        </body>
      </html>
    `)
  }

  const donation = db
    .prepare('SELECT id, user_id FROM donations WHERE id = ?')
    .get(donationId)

  if (!donation) {
    return res.status(404).send(`
      <html>
        <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center;">
          <h1>Donation request not found</h1>
        </body>
      </html>
    `)
  }

  db.prepare(
    `UPDATE donations
     SET interact_ref = ?, status = 'callback_received', updated_at = datetime('now')
     WHERE id = ?`
  ).run(String(interactRef), donationId)

  await logEvent({
    eventType: 'donation_callback_received',
    userId: donation.user_id,
    status: 'callback_received',
    details: { donationId, interactRef: String(interactRef) }
  })

  return res.send(`
    <html>
      <body style="font-family: 'Courier New', monospace; padding: 2rem; text-align: center; background: #0b1f26; color: #f5f8f9;">
        <img src="/assets/logo.svg" alt="LastHope" width="220" style="margin-bottom: 1.5rem;" />
        <h1>Donation Approval Accepted</h1>
        <p>Return to LastHope dashboard and click <strong>Finalize donation</strong>.</p>
      </body>
    </html>
  `)
})

app.use(express.static(publicDir))

app.get('/dashboard', (_req, res) => {
  res.sendFile(path.join(publicDir, 'dashboard.html'))
})

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next()
  }

  return res.sendFile(path.join(publicDir, 'index.html'))
})

app.use((error, _req, res, _next) => {
  console.error('[server] unhandled error:', error)
  return res.status(500).json({ error: 'Internal server error' })
})

app.listen(config.port, () => {
  console.log(`LastHope server running at ${config.appBaseUrl}`)
})
