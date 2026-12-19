import { randomBytes, randomUUID, timingSafeEqual, createHmac, createHash } from 'node:crypto'
import { isIP } from 'node:net'
import {
  type Express,
  type Request,
  type Response,
  type NextFunction,
  type ErrorRequestHandler,
} from 'express'
import { z } from 'zod'
import type { Pool } from 'pg'
import { tx, clean, obsoleteReceipt, type DB } from './db'
import { requireThat, Fault } from './fault'
import { apiLimit, capacity, guard, mark, serial, type Identity, type Scope } from './quota'

export type Config = {
  pool: Pool
  secret: string
  codeHash: string
  origin: string
  scope: Scope
  vercel: boolean
  admissions: boolean
  mapEnabled: boolean
  validation?: boolean
  synthetic?: boolean
  aiEnabled?: boolean
  voiceEnabled?: boolean
  browserKey?: string
  mapId?: string
  expires: number
  cleanupSecret?: string
}
// Only the build chooses this. A caller cannot switch admission ledgers.
// The authenticated identity still belongs to the hosted inference budget.
export function startCounter(c: Config): Scope {
  return c.validation ? 'development' : c.scope
}
export type Session = Identity & { csrf: string; expires: string }
export type Res = Response<unknown, { id: string; session: Session; net: string }>
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const mac = (secret: string, ...parts: unknown[]) =>
  createHmac('sha256', secret).update(JSON.stringify(parts)).digest('base64url')
export function equal(a: string, b: string) {
  return Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
}
export const fresh = () => randomBytes(32).toString('base64url')
function cookie(c: Config) {
  return c.origin.startsWith('https:') ? '__Host-sounding' : 'sounding'
}
export function netKey(c: Config, r: Request) {
  // Verified Vercel edge overwrites this header. Ignore forwarded headers on local servers.
  const ip = c.vercel ? r.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() : r.socket.remoteAddress
  requireThat(ip && isIP(ip), 'NETWORK_UNAVAILABLE', 503, 'retry')
  const normalized = isIP(ip) === 6 ? new URL('https://[' + ip + ']/').hostname.slice(1, -1) : ip
  return mac(c.secret, 'network', normalized)
}
export function browserSession(res: Res) {
  return res.locals.session
}
export function precondition(req: Request) {
  const value = req.get('if-match')
  requireThat(value && /^"\d{1,9}"$/.test(value), 'REVISION_REQUIRED', 428, 'refresh')
  return Number(value.slice(1, -1))
}
export function revision(expected: number, observed: number) {
  requireThat(expected === observed, 'STALE_REVISION', 412, 'refresh')
}
export function reqKey(req: Request) {
  return z.uuid().parse(req.get('idempotency-key'))
}

type Receipt = { status: number; body: unknown }
// A write and its success receipt commit together. Replays can never bypass the owner.
export async function mutate(c: Config, req: Request, res: Res, fn: (db: DB) => Promise<Receipt>) {
  const { owner } = browserSession(res),
    key = reqKey(req)
  const fp = mac(c.secret, req.method, req.path, req.get('if-match'), req.body)
  const reply = await tx(c.pool, async (db) => {
    const u = (await db.query('select id from users where id=$1 and expires>now() for update', [owner]))
      .rows[0]
    requireThat(u, 'SESSION_EXPIRED', 401, 'unlock')
    const prev = (
      await db.query(
        `select m.*, (${obsoleteReceipt}) as obsolete from mutation_receipts m where m.owner=$1 and m.key=$2`,
        [owner, key],
      )
    ).rows[0]
    if (prev) {
      requireThat(equal(prev.fingerprint, fp), 'KEY_CONFLICT', 409)
      requireThat(
        prev.status && !prev.obsolete && +prev.expires > Date.now(),
        'RECEIPT_EXPIRED',
        409,
        'refresh',
      )
      return { status: prev.status, body: prev.result }
    }
    const out = await fn(db)
    if (req.path !== '/api/v1/me') {
      await db.query(
        `insert into mutation_receipts(owner,key,fingerprint,status,result) values($1,$2,$3,$4,$5)`,
        [owner, key, fp, out.status, out.body],
      )
    }
    return out
  })
  if (reply.status === 204) res.status(204).end()
  else res.status(reply.status).json(reply.body)
}
export async function claimRead(c: Config, req: Request, res: Res) {
  const { owner } = browserSession(res)
  const ret = await c.pool.query(
    'insert into mutation_receipts(owner,key,fingerprint) values($1,$2,$3) on conflict do nothing',
    [owner, reqKey(req), mac(c.secret, req.path, req.body)],
  )
  requireThat(ret.rowCount, 'ALREADY_DISPATCHED', 409, 'refresh')
}
export function security(app: Express, c: Config) {
  requireThat(
    c.secret.length >= 32 && /^[a-f0-9]{64}$/.test(c.codeHash) && new URL(c.origin).origin === c.origin,
    'MISCONFIGURED',
    503,
  )
  const secure = c.origin.startsWith('https://')
  requireThat(
    secure || (!c.vercel && ['localhost', '127.0.0.1'].includes(new URL(c.origin).hostname)),
    'HTTPS_REQUIRED',
    503,
  )
  app.disable('x-powered-by')
  app.use((req, res: Res, next) => {
    res.locals.id = randomUUID()
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Request-Id': res.locals.id,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'geolocation=(self), microphone=(self), camera=()',
    })
    // A previous Vercel deployment may retain its build-time settings. Only the
    // canonical review host is allowed to use the shared, persistent resources.
    if (c.vercel)
      requireThat(req.get('host')?.toLowerCase() === new URL(c.origin).host, 'HOST_DENIED', 403)
    requireThat(!req.originalUrl.includes('?'), 'QUERY_NOT_ALLOWED', 400)
    if (!['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'].includes(req.method)) throw new Fault('METHOD', 405)
    if (!['GET', 'HEAD'].includes(req.method)) {
      requireThat(req.get('origin') === c.origin, 'ORIGIN_DENIED', 403)
      requireThat(req.is('application/json'), 'JSON_REQUIRED', 415)
    }
    next()
  })
  app.get('/api/v1/health', async (_req, res) => {
    await c.pool.query('select 1 from admission_budget limit 1')
    res.json({
      ok: true,
      validation: !!c.validation,
      release:
        process.env.SOUNDING_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 10) ?? 'local',
    })
  })
  app.get('/api/v1/cleanup', async (req, res) => {
    requireThat(
      c.cleanupSecret &&
        c.cleanupSecret.length >= 32 &&
        equal(req.get('authorization') || '', 'Bearer ' + c.cleanupSecret),
      'UNAUTHORIZED',
      401,
    )
    await tx(c.pool, clean)
    res.status(204).end()
  })
  app.post('/api/v1/sessions', async (req, res: Res) => {
    const network = netKey(c, req)
    const { code } = z.strictObject({ code: z.string().max(128) }).parse(req.body)
    const token = fresh()
    const result = await tx(c.pool, async (db) => {
      await serial(db)
      await guard(db, [
        ['miss', network, 5, 900],
        ['miss', 'all', 30, 900],
        ['unlock', network, 10, 3600],
      ])
      if (!equal(hash(code), c.codeHash)) {
        await mark(db, 'miss', network)
        await mark(db, 'miss', 'all')
        return null
      }
      await mark(db, 'unlock', network)
      await clean(db)
      const u = (
        await db.query("insert into users(expires) values(now()+interval '7 days') returning *")
      ).rows[0]
      await db.query('insert into sessions(owner,digest,expires) values($1,$2,$3)', [
        u.id,
        mac(c.secret, token),
        u.expires,
      ])
      return { csrf: mac(c.secret, 'csrf', token), expires: u.expires }
    })
    requireThat(result, 'INVALID_CODE', 401, 'unlock')
    res.cookie(cookie(c), token, {
      httpOnly: true,
      path: '/',
      secure,
      sameSite: 'lax',
      maxAge: 7 * 86400000,
    })
    res.status(201).json(result)
  })
  app.use('/api/v1', async (req, res: Res, next: NextFunction) => {
    const token = (req.get('cookie') || '')
      .split(/;\s*/)
      .find((k) => k.startsWith(cookie(c) + '='))
      ?.split('=')[1]
    requireThat(token && /^[\w-]{43}$/.test(token), 'UNAUTHORIZED', 401, 'unlock')
    const d = mac(c.secret, token)
    const u = (
      await c.pool.query('select owner,expires from sessions where digest=$1 and expires>now()', [d])
    ).rows[0]
    requireThat(u, 'SESSION_EXPIRED', 401, 'unlock')
    const s: Session = {
      owner: u.owner,
      subject: mac(c.secret, 'session', u.owner),
      csrf: mac(c.secret, 'csrf', token),
      network: netKey(c, req),
      scope: c.scope,
      expires: u.expires,
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      requireThat(equal(req.get('x-csrf-token') || '', s.csrf), 'CSRF_DENIED', 403)
      reqKey(req)
    }
    res.locals.session = s
    if (req.method !== 'DELETE' && !['/history', '/preferences'].includes(req.path))
      await apiLimit(c.pool, s)
    next()
  })
  app.get('/api/v1/session', async (_req, res: Res) => {
    const s = browserSession(res)
    const info = await tx(c.pool, (db) => capacity(db, startCounter(c)))
    const saved = await c.pool.query('select save_history from preferences where owner=$1', [s.owner])
    res.json({
      csrf: s.csrf,
      expires: s.expires,
      capacity: info,
      validation: !!c.validation,
      synthetic: !!c.synthetic,
      aiEnabled: !!c.aiEnabled,
      voiceEnabled: !!c.voiceEnabled && c.aiEnabled && Date.now() < c.expires,
      saveHistory: !!saved.rows[0]?.save_history,
      enabled: c.admissions && c.mapEnabled && Date.now() < c.expires,
    })
  })
  app.patch('/api/v1/preferences', async (req, res: Res) => {
    const { saveHistory } = z.strictObject({ saveHistory: z.boolean() }).parse(req.body)
    await mutate(c, req, res, async (db) => {
      await db.query(
        'insert into preferences(owner,save_history) values($1,$2) on conflict(owner) do update set save_history=$2,updated=now()',
        [browserSession(res).owner, saveHistory],
      )
      return { status: 200, body: { saveHistory } }
    })
  })
  app.delete('/api/v1/me', async (req, res: Res) => {
    requireThat(req.body?.erase === true, 'CONFIRM_REQUIRED')
    await mutate(c, req, res, async (db) => {
      await db.query('delete from users where id=$1', [browserSession(res).owner])
      res.clearCookie(cookie(c), { path: '/', httpOnly: true, sameSite: 'lax', secure })
      return { status: 204, body: null }
    })
  })
}
export const failure: ErrorRequestHandler = (err, _req, res, _next) => {
  const fault =
    err instanceof Fault
      ? err
      : err instanceof z.ZodError
        ? new Fault('INVALID_INPUT', 422)
        : err?.type === 'entity.too.large'
          ? new Fault('PAYLOAD_LIMIT', 413)
          : err?.type === 'entity.parse.failed'
            ? new Fault('BAD_JSON', 400)
            : new Fault('TEMPORARY_FAILURE', 503, 'retry')
  if (fault.after) res.set('Retry-After', String(fault.after))
  if (process.env.SOUNDING_DEBUG === '1' && !process.env.VERCEL && !(err instanceof Fault))
    console.warn(
      'request failed',
      err instanceof z.ZodError
        ? err.issues.map((i) => [i.path, i.code])
        : String(err?.code ?? 'unclassified'),
      String(err?.stack ?? '')
        .split('\n')
        .filter((s) => s.trimStart().startsWith('at '))
        .slice(0, 2),
    )
  res
    .set('Cache-Control', 'private, no-store')
    .status(fault.status)
    .json({
      code: fault.code,
      nextAction: fault.nextAction,
      retryable: !!fault.after || fault.status >= 500,
      requestId: res.locals.id || randomUUID(),
      after: fault.after,
    })
}
