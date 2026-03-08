import dotenv from 'dotenv'

dotenv.config()

function required(name) {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

function normalizePem(value) {
  if (!value) {
    return ''
  }
  return value.replace(/\\n/g, '\n').trim()
}

const port = Number(process.env.PORT || 3000)

export const config = {
  port,
  appBaseUrl: process.env.APP_BASE_URL || `http://localhost:${port}`,
  jwtSecret: required('JWT_SECRET'),
  sqliteDbPath: process.env.SQLITE_DB_PATH || './data/lasthope.db',
  adminEmail: process.env.ADMIN_EMAIL || 'admin@lasthope.local',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin123!',
  payoutAmountMinor: String(process.env.PAYOUT_AMOUNT_MINOR || '1000'),
  openPayments: {
    keyId: required('OPEN_PAYMENTS_KEY_ID'),
    privateKey: normalizePem(required('OPEN_PAYMENTS_PRIVATE_KEY')),
    publicKey: normalizePem(process.env.OPEN_PAYMENTS_PUBLIC_KEY || ''),
    clientWalletAddressUrl: required('OPEN_PAYMENTS_CLIENT_WALLET_ADDRESS_URL'),
    treasuryWalletAddressUrl: required(
      'OPEN_PAYMENTS_TREASURY_WALLET_ADDRESS_URL'
    )
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-1.5-flash'
  },
  clickhouse: {
    host: process.env.CLICKHOUSE_HOST || '',
    user: process.env.CLICKHOUSE_USER || 'default',
    password: process.env.CLICKHOUSE_PASSWORD || '',
    secure: String(process.env.CLICKHOUSE_SECURE || 'true') === 'true',
    database: process.env.CLICKHOUSE_DATABASE || 'lasthope'
  }
}
