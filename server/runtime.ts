import { attachDatabasePool } from '@vercel/functions'
import { poolFor } from './db'
import { application } from './app'
import { googleMaps, type Maps } from './maps'
import { requireThat } from './fault'
import { expiry } from './money'
import { Realtime } from './realtime'
import { settings } from './openai'
import { liveAgent } from './agent'
import { mapAccess } from './map-access'
import type { Config } from './security'

// Reject owner credentials, direct connections and permissive TLS options on the review host.
// Never include the offending DSN in an error or in a deployment log.
export function verifiedPool(url: string) {
  let dsn: URL
  try {
    dsn = new URL(url)
  } catch {
    return false
  }
  const options = [...dsn.searchParams.keys()]
  return (
    ['postgres:', 'postgresql:'].includes(dsn.protocol) &&
    dsn.username === 'sounding_app' &&
    !!dsn.password &&
    /^ep-[a-z0-9-]+-pooler\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/.test(dsn.hostname) &&
    (dsn.port === '' || dsn.port === '5432') &&
    dsn.pathname === '/neondb' &&
    !dsn.hash &&
    options.length === 2 &&
    dsn.searchParams.get('sslmode') === 'verify-full' &&
    dsn.searchParams.get('channel_binding') === 'require'
  )
}
declare const __SOUNDING_VALIDATION__: boolean
export function runtime(offline?: Maps) {
  const env = process.env,
    vercel = env.VERCEL === '1'
  const url = env.DATABASE_URL || ''
  if (vercel) requireThat(verifiedPool(url), 'CONFIG_REQUIRED', 503)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
  const origin = env.APP_ORIGIN ?? ''
  if (offline)
    requireThat(!vercel && local && origin.startsWith('http://127.0.0.1:'), 'FIXTURES_LOCAL_ONLY', 503)
  const pool = poolFor(url)
  if (vercel) attachDatabasePool(pool)
  const scope = vercel && env.VERCEL_ENV === 'production' ? 'review' : 'development'
  const gated = mapAccess(env, !offline && (!vercel || scope === 'review'))
  const mapEnabled = !!offline || gated.enabled
  const validation =
    scope === 'review' && typeof __SOUNDING_VALIDATION__ !== 'undefined' && __SOUNDING_VALIDATION__
  const config: Config = {
    pool,
    validation,
    synthetic: !!offline,
    secret: env.SESSION_SECRET || '',
    codeHash: env.ACCESS_CODE_SHA256 || '',
    origin,
    scope,
    vercel,
    admissions: env.ENABLE_STARTS === 'true',
    mapEnabled,
    ...gated.client,
    expires: offline
      ? Number.POSITIVE_INFINITY
      : Math.min(expiry, Date.parse(env.REVIEW_END || new Date(expiry).toISOString())),
    cleanupSecret: env.CRON_SECRET,
  }
  const ai = offline || !mapEnabled ? undefined : liveAgent(config)
  config.aiEnabled = !!ai
  const realtime = ai && env.DISABLE_VOICE !== 'true' ? new Realtime(pool, settings(env)) : undefined
  config.voiceEnabled = !!realtime
  const app = application(config, offline || googleMaps(gated.serverKey), undefined, ai, realtime)
  return { pool, app }
}
