import { createClient } from '@clickhouse/client'
import { config } from '../config.js'
import { writeAuditEvent } from '../db/sqlite.js'

let clickhouseClient = null
let enabled = false

function safeDatabaseName(name) {
  return name.replace(/[^a-zA-Z0-9_]/g, '_')
}

function buildHostUrl() {
  if (!config.clickhouse.host) {
    return ''
  }

  const hasProtocol =
    config.clickhouse.host.startsWith('http://') ||
    config.clickhouse.host.startsWith('https://')

  const protocol = config.clickhouse.secure ? 'https' : 'http'
  let host = hasProtocol
    ? config.clickhouse.host
    : `${protocol}://${config.clickhouse.host}`

  if (!/:\d+$/.test(host)) {
    host += config.clickhouse.secure ? ':8443' : ':8123'
  }

  return host
}

export async function initClickHouse() {
  const host = buildHostUrl()
  if (!host) {
    enabled = false
    return
  }

  const database = safeDatabaseName(config.clickhouse.database)

  try {
    clickhouseClient = createClient({
      host,
      username: config.clickhouse.user,
      password: config.clickhouse.password
    })

    await clickhouseClient.command({
      query: `CREATE DATABASE IF NOT EXISTS ${database}`
    })

    await clickhouseClient.command({
      query: `
        CREATE TABLE IF NOT EXISTS ${database}.payout_events (
          ts DateTime64(3) DEFAULT now64(),
          event_type String,
          user_id UInt64,
          incident_id UInt64,
          payout_request_id UInt64,
          status String,
          amount_minor String,
          asset_code String,
          details String
        ) ENGINE = MergeTree
        ORDER BY (ts, event_type, user_id)
      `
    })

    enabled = true
    console.log(`[clickhouse] connected to ${host} (${database})`)
  } catch (error) {
    enabled = false
    console.error('[clickhouse] initialization failed:', error.message)
  }
}

export function isClickHouseEnabled() {
  return enabled
}

export async function logEvent(event) {
  writeAuditEvent({
    eventType: event.eventType,
    userId: event.userId,
    incidentId: event.incidentId,
    payoutRequestId: event.payoutRequestId,
    details: {
      status: event.status,
      amountMinor: event.amountMinor,
      assetCode: event.assetCode,
      ...(event.details || {})
    }
  })

  if (!enabled || !clickhouseClient) {
    return
  }

  const database = safeDatabaseName(config.clickhouse.database)

  try {
    await clickhouseClient.insert({
      table: `${database}.payout_events`,
      format: 'JSONEachRow',
      values: [
        {
          ts: new Date().toISOString(),
          event_type: event.eventType,
          user_id: Number(event.userId || 0),
          incident_id: Number(event.incidentId || 0),
          payout_request_id: Number(event.payoutRequestId || 0),
          status: event.status || '',
          amount_minor: String(event.amountMinor || ''),
          asset_code: String(event.assetCode || ''),
          details: JSON.stringify(event.details || {})
        }
      ]
    })
  } catch (error) {
    console.error('[clickhouse] insert failed:', error.message)
  }
}
