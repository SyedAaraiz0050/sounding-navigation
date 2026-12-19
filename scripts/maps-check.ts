import { poolFor, tx } from '../server/db'
import { tools, googleMaps, type Waypoint } from '../server/maps'
import { inputStop, metres, type Place } from '../domain/trip'
import { fresh, mac, type Config } from '../server/security'
import { admit, type Identity } from '../server/quota'
import { Fault, requireThat } from '../server/fault'
import { exactVenue } from '../server/knowledge'
const env = process.env
const key = env.GOOGLE_MAPS_SERVER_KEY
requireThat(
  key && env.MAPS_DEMO_VERIFIED === 'true' && env.ALLOW_LIVE_CHECK === 'yes' && !env.VERCEL,
  'DEMO_KEY_CONFIRMATION_REQUIRED',
)
const pool = poolFor(env.DATABASE_URL ?? '')
const secret = fresh()
const config: Config = {
  pool,
  secret,
  codeHash: '',
  origin: '',
  vercel: false,
  scope: 'development',
  mapEnabled: true,
  admissions: true,
  expires: Date.parse('2027-01-16T00:00:00Z'),
}
const maps = googleMaps(key, async (url, init) => {
  const r = await fetch(url, init)
  if (!r.ok) {
    try {
      const data = await r.clone().json()
      const reason = data.error?.details?.find((v: { reason?: string }) => v.reason)?.reason
      console.log('Provider status', r.status, /^[A-Z_]{3,64}$/.test(reason) ? reason : 'unclassified')
    } catch {
      console.log('Provider status', r.status)
    }
  }
  return r
})
const own = await pool.query(
  "insert into users(expires) values(now()+interval '30 minutes') returning id",
)
const owner = own.rows[0].id
const id: Identity = { scope: 'development', owner, subject: mac(secret, owner), network: 'local-probe' }
async function measure<T>(name: string, fn: () => Promise<T>, summary: (r: T) => object) {
  const t = performance.now()
  try {
    const v = await fn()
    console.log(name, Math.round(performance.now() - t), 'ms', JSON.stringify(summary(v)))
    return v
  } catch (e) {
    console.log(name, e instanceof Fault ? e.code : 'CHECK_FAILED')
    return null
  }
}
try {
  const journey = await tx(pool, (db) => admit(db, id, true))
  const t = tools(config, maps, { ...id, journey, recovery: false })
  const query = async (
    name: string,
    text: string,
    kind: Parameters<typeof inputStop>[2] = 'venue',
    line?: string,
  ) => {
    const results = await measure(
      name,
      () => t.find({ stop: inputStop('s1', text, kind), wide: false, line }),
      (r) => ({
        results: r.length,
        verified: r.map(exactVenue).filter(Boolean),
        parkingFields: r.filter((x) => x.parking !== null).length,
      }),
    )
    return results ?? []
  }
  const mall = (await query('venue-A', 'Avalon Mall')).find((p) => exactVenue(p) === 'avalon')
  if (!mall) throw new Fault('MALL_IDENTITY_UNVERIFIED')
  if (!process.argv.includes('--edits')) {
    const address = await query('address-A', '48 Kenmount Road, St. John’s', 'address')
    console.log(
      'address corresponds within 600 m',
      address.some((a) => metres(a.point, mall.point) < 600),
    )
  }
  const start = (await query('venue-B', 'The Rooms')).find((p) => exactVenue(p) === 'rooms')
  if (!process.argv.includes('--edits')) {
    await query('venue-C', "St. John's International Airport")
    await query('ambiguous', 'mall')
    await query('negative', 'Nonexistent zzxqvwbj 98645')
  }
  if (!start) throw new Fault('START_UNVERIFIED')
  // Each route edit is a separate turn, sharing the same admission and global caps.
  const route = (name: string, places: Place[]) =>
    measure(
      name,
      () =>
        tools(config, maps, { ...id, journey, recovery: false }).route(
          places.map(({ id, point }): Waypoint => ({ id, point })),
        ),
      (r) => ({ legs: r.drive.legs.length, fallback: r.drive.fallback, geometry: !!r.encoded }),
    )
  const direct = await route('direct', [start, mall])
  if (!direct?.encoded) throw new Fault('DIRECT_NOT_VERIFIED')
  const fuel = await query('fuel', 'Gas station', 'fuel', direct.encoded)
  const pharmacy = await query('pharmacy', 'Pharmacy', 'pharmacy', direct.encoded)
  const coffee = await query('coffee', 'Coffee shop', 'coffee', direct.encoded)
  if (fuel[0] && coffee[0]) {
    if (!process.argv.includes('--edits')) await route('two stops', [start, fuel[0], coffee[0], mall])
    await route('changed order', [start, coffee[0], fuel[0], mall])
    if (pharmacy[0]) await route('amendment', [start, fuel[0], pharmacy[0], coffee[0], mall])
  }
} catch (e) {
  console.log('Stopped:', e instanceof Fault ? e.code : 'CHECK_FAILED')
  process.exitCode = 1
} finally {
  console.table(
    (
      await pool.query(
        "select scope,count(*)::int as used from quota_windows where kind='provider' and happened>now()-interval '24 hours' group by scope",
      )
    ).rows,
  )
  await pool.query('delete from users where id=$1', [owner])
  await pool.end()
}
