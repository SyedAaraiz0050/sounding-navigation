import { test as base, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import express from 'express'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { isolate } from '../cluster'
import { validPcm } from '../../server/realtime'
import { timeField } from '../../domain/trip'
import { application } from '../../server/app'
import { fixtures, stubMaps } from '../fixtures'
import { fresh, hash } from '../../server/security'
import { seed } from '../../server/knowledge'
import type { Agent } from '../../server/agent'
import type { Proposal } from '../../server/contract'
import type { Pool } from 'pg'

type BrowserSetup = {
  url: string
  code: string
  calls: string[]
  pool: Pool
  options: { timeout: boolean; emptyOnce: boolean; failedRoute: boolean }
}
const test = base.extend<{ demo: BrowserSetup }>({
  demo: async ({ baseURL: _baseURL }, use) => {
    const db = await isolate()
    await seed(db.pool)
    const outer = express(),
      server = createServer(outer)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No test address')
    const url = 'http://127.0.0.1:' + address.port,
      code = fresh()
    const options = { timeout: false, emptyOnce: false, failedRoute: false }
    const { maps, calls } = stubMaps(options)
    const find = maps.find
    maps.find = async (input, signal) => {
      const result = await find(input, signal)
      // Keep the browser test provider deterministic. No live addresses or device fixes.
      if (input.stop.kind === 'address' && /Fictional/.test(input.stop.query))
        return [
          {
            ...fixtures[6]!,
            name: '45 Fictional Birch Street',
            address: '45 Fictional Birch Street, Test District',
          },
        ]
      if (/hiking trail|nightclub/.test(input.stop.query))
        return result.map((s, i) => ({
          ...s,
          name: (/trail/.test(input.stop.query) ? 'Trail' : 'Club') + ' fixture ' + (i + 1),
        }))
      return result
    }
    const ai: Agent = {
      screen: async (_id, q) => (/hiking spot|club near me/.test(q.text) ? 'discover' : 'allow'),
      discover: async (_id, text) =>
        text.includes('hiking')
          ? { kind: 'category', span: 'hiking spot', term: 'hiking trail' }
          : { kind: 'category', span: 'club', term: 'nightclub' },
      async propose(_id, input, signal) {
        calls.push('ai')
        if (options.timeout)
          await new Promise<void>((_, reject) =>
            signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }),
          )
        if (input.text.includes('Fictional Birch Street'))
          return {
            intent: 'plan',
            destination: 'River College',
            stops: [
              {
                slot: 's1',
                after: 'start',
                kind: 'address',
                phrase: '45 Fictional Birch Street',
                minutes: null,
              },
            ],
            requirements: [],
            deadline: null,
            request: ['geocode_place', 'estimate_stop_duration', 'compute_route'],
            clarify: null,
          } satisfies Proposal
        const edit = !!input.prior
        const out: Proposal = {
          intent: edit ? 'amend' : 'plan',
          destination: edit ? null : 'mall',
          stops: [
            edit
              ? { slot: 's2', after: 's1', phrase: 'pharmacy', kind: 'pharmacy', minutes: null }
              : { slot: 's1', after: 'start', phrase: 'gas', kind: 'fuel', minutes: null },
          ],
          requirements: [],
          deadline: edit ? null : 'in 90 minutes',
          request: edit
            ? ['search_nearby_places', 'estimate_stop_duration', 'compute_route']
            : ['geocode_place', 'search_nearby_places', 'estimate_stop_duration', 'compute_route'],
          clarify: edit ? null : 'destination',
        }
        return out
      },
    }
    outer.use(express.static(resolve('public')))
    outer.get(['/terms', '/privacy'], (_req, res) => res.sendFile(resolve('public/index.html')))
    outer.use(
      application(
        {
          pool: db.pool,
          origin: url,
          secret: fresh(),
          codeHash: hash(code),
          scope: 'development',
          mapEnabled: true,
          admissions: true,
          synthetic: true,
          aiEnabled: true,
          voiceEnabled: true,
          expires: Date.now() + 300000,
          vercel: false,
        },
        maps,
        undefined,
        ai,
        {
          async turn({ audio, stage }, vet) {
            if (!validPcm(audio)) throw Error('Capture did not produce valid audio')
            calls.push('voice')
            const action = await vet(
              stage === 'origin'
                ? {
                    action: 'request',
                    reply: 'request',
                    origin: 'Museum',
                    words:
                      'Start at Museum. Take me to the mall and stop for gas. Arrive in 90 minutes.',
                  }
                : stage === 'active'
                  ? {
                      action: 'request',
                      reply: 'change',
                      words: 'Add a pharmacy after the gas station and keep my deadline.',
                    }
                  : stage === 'review' || stage === 'revision'
                    ? { action: 'confirm', reply: 'confirm' }
                    : { action: 'choose', reply: 'choose', choice: 1 },
            )
            return {
              ...action,
              pcm: Buffer.alloc(stage === 'review' ? 110400 : 24000).toString('base64'),
            }
          },
        },
      ),
    )
    try {
      await use({ url, code, calls, pool: db.pool, options })
    } finally {
      server.closeAllConnections()
      server.close()
      await db.close()
    }
  },
})
async function unlock(page: Page, d: BrowserSetup) {
  page.setDefaultTimeout(8000)
  await page.goto(d.url)
  await page.getByLabel('Access code', { exact: true }).fill(d.code)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Where to?' })).toBeVisible()
  expect(d.calls.length).toBe(0)
}
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
async function plan(page: Page) {
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill('Take me to the mall and stop for gas. Arrive in 90 minutes.')
  await click(page, 'Plan trip')
  await page.getByText('Museum fixture', { exact: true }).first().click()
  await expect(page.getByText('Which mall?')).toBeVisible()
  await expect(
    page.getByText(/Choose the destination first so we can find stops along your route/),
  ).toBeVisible()
  await page.getByText('Shopping centre fixture', { exact: true }).first().click()
}
async function fuel(page: Page) {
  await page.getByText('Fuel fixture', { exact: true }).first().click()
  await expect(page.getByRole('button', { name: 'Start trip' })).toBeVisible()
}
async function microphone(page: Page) {
  await page.addInitScript(() => {
    const wire = window as Window & { speak?: () => void; track?: MediaStreamTrack }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const context = new AudioContext({ sampleRate: 24000 })
        await context.resume()
        const sink = context.createMediaStreamDestination()
        wire.track = sink.stream.getAudioTracks()[0]!
        wire.speak = () => {
          const tone = context.createOscillator()
          const volume = context.createGain()
          volume.gain.value = 0.12
          tone.frequency.value = 220
          tone.connect(volume).connect(sink)
          tone.start()
          tone.stop(context.currentTime + 0.55)
        }
        return sink.stream
      },
    })
  })
}
async function say(page: Page) {
  await page.evaluate(() => (window as unknown as Window & { speak: () => void }).speak())
  await expect(page.locator('.speech-info strong')).toContainText('Hearing you')
}
async function microphoneState(page: Page) {
  return page.evaluate(() => (window as Window & { track?: MediaStreamTrack }).track?.readyState)
}
async function openVoice(page: Page) {
  await click(page, 'Voice')
  await expect(page.getByRole('dialog')).toContainText('AI voice')
  await click(page, 'Enable microphone')
  await expect(page.locator('.speech-info strong')).toContainText('Sounding')
}
test('voice denial never admits a trip and leaves touch controls enabled', async ({ page, demo }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')),
    }),
  )
  await unlock(page, demo)
  await click(page, 'Voice')
  await click(page, 'Enable microphone')
  await expect(page.getByText(/Microphone access was denied/)).toBeVisible()
  await expect(page.locator('#origin')).toBeEditable()
  expect((await demo.pool.query('select count(*) from journeys')).rows[0].count).toBe('0')
})
test('voice worklet supports interruption, turn detection, choice by voice, and microphone release', async ({
  page,
  demo,
}) => {
  await microphone(page)
  await page.setViewportSize({ width: 375, height: 760 })
  await unlock(page, demo)
  await openVoice(page)
  expect(await microphoneState(page)).toBe('live')
  expect((await demo.pool.query('select count(*) from journeys')).rows[0].count).toBe('0')
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(375)
  await say(page)
  await expect(page.getByRole('heading', { name: 'Where are you starting?' })).toBeVisible()
  await expect(page.locator('.speech-info')).toContainText('option number')
  await say(page)
  await expect(page.getByRole('heading', { name: 'Which mall?' })).toBeVisible()
  expect(demo.calls.filter((x) => x === 'voice')).toHaveLength(2)
  expect(demo.calls.filter((x) => x === 'ai')).toHaveLength(1)
  await click(page, 'Stop voice')
  expect(await microphoneState(page)).toBe('ended')
  expect((await demo.pool.query('select count(*) from journeys')).rows[0].count).toBe('1')
  await expect(page.locator('.result button').first()).toBeEnabled()
})
test('a spoken confirmation is cancelled by changed consent, barge-in or switching away', async ({
  page,
  demo,
}) => {
  await microphone(page)
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await openVoice(page)
  await say(page)
  await expect(page.locator('.speech-info')).toContainText('submit your confirmation')
  await page.getByRole('checkbox').check()
  await expect(page.locator('.speech-info')).toContainText('trip changed')
  await say(page)
  await expect(page.locator('.speech-info')).toContainText('submit your confirmation')
  await say(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.locator('.speech-strip')).toHaveCount(0)
  expect(await microphoneState(page)).toBe('ended')
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
})
test('a spoken edit followed by touch reads the new approval cue and preserves the exact deadline', async ({
  page,
  demo,
}) => {
  await microphone(page)
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  const original = page.waitForResponse((r) => r.url().endsWith('/trips') && r.ok())
  await click(page, 'Start trip')
  const trip = await (await original).json()
  await expect(page.getByRole('button', { name: 'Change trip', exact: true })).toBeVisible()
  await click(page, 'Voice')
  await click(page, 'Enable microphone')
  await expect(page.locator('.speech-info')).toContainText('Listening')
  await say(page)
  await page.getByText('Pharmacy fixture', { exact: true }).first().click()
  await expect(page.locator('.speech-info')).toContainText('say confirm change')
  const confirmed = page.waitForResponse((r) => r.url().endsWith('/confirmations') && r.ok())
  await say(page)
  const changed = await (await confirmed).json()
  expect(trip.plan.deadline).toBeGreaterThan(0)
  expect(changed.plan.deadline).toBe(trip.plan.deadline)
  expect(changed.plan.stops.map((s: { kind: string }) => s.kind)).toEqual([
    'venue',
    'fuel',
    'pharmacy',
    'venue',
  ])
  expect(changed.revision).toBe(trip.revision + 1)
  await expect(page.locator('.speech-info')).toContainText('Your change is confirmed')
  await click(page, 'Stop voice')
})
test('one unambiguous voice confirmation changes one revision then returns to listening', async ({
  page,
  demo,
}) => {
  await microphone(page)
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await openVoice(page)
  await say(page)
  await expect(page.getByRole('button', { name: 'Change trip', exact: true })).toBeVisible()
  await expect(page.locator('.speech-info')).toContainText('Your trip is active')
  await click(page, 'Stop voice')
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('1')
  expect(demo.calls.filter((x) => x === 'voice')).toHaveLength(1)
})

test('typed proposal, failure recovery, approval, reject and reapply an amendment, private history deletion', async ({
  page,
  demo,
}) => {
  demo.options.emptyOnce = true
  await unlock(page, demo)
  await plan(page)
  await expect(page.getByText('No matching place here.', { exact: false })).toBeVisible()
  await click(page, 'Search a wider area')
  await fuel(page)
  demo.options.emptyOnce = false
  await page.getByRole('checkbox').check()
  const before = await page.locator('.slack').innerText()
  await click(page, 'Start trip')
  for (let i = 0; i < 2; i++) {
    await click(page, 'Change trip')
    await page.locator('#intent').fill('Add a pharmacy after the gas station and keep my deadline.')
    await click(page, 'Review changes')
    await page.getByText('Pharmacy fixture', { exact: true }).first().click()
    await expect(page.locator('.slack')).toContainText(before.split('·')[1]!.trim())
    await click(page, i ? 'Apply change' : 'Keep current trip')
    await expect(page.getByText('Cancel trip', { exact: true })).toBeVisible()
    await expect(page.locator('.route-list li')).toHaveCount(i ? 4 : 3)
  }
  expect(demo.calls.filter((s) => s === 'find:s1:wide')).toHaveLength(1)
  expect((await demo.pool.query('select revision from trips')).rows[0].revision).toBe(2)
  await page.reload()
  await click(page, 'History')
  await click(page, 'Delete saved trip')
  await expect(page.getByText('No saved trips')).toBeVisible()
  await click(page, 'Close')
  await click(page, 'Privacy')
  await click(page, 'Erase this session')
  await click(page, 'Erase and sign out')
  await expect(page.locator('#code')).toBeVisible()
  expect((await demo.pool.query('select count(*) from users')).rows[0].count).toBe('0')
})
test('AI deadline exposes manual form by ten seconds with original text, one admission and no repeat AI', async ({
  page,
  demo,
}) => {
  demo.options.timeout = true
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  const input = 'Get me to the mall.'
  await page.locator('#intent').fill(input)
  const start = Date.now()
  await click(page, 'Plan trip')
  await expect(page.locator('#end')).toBeEditable({ timeout: 10000 })
  console.log('Manual entry ready in ms', Date.now() - start)
  expect(Date.now() - start).toBeLessThanOrEqual(10000)
  await expect(page.locator('.retained')).toContainText(input)
  await page.locator('#end').fill('mall')
  await click(page, 'Find places')
  await page.getByText('Museum fixture', { exact: true }).first().click()
  await page.getByText('Shopping centre fixture', { exact: true }).first().click()
  await click(page, 'Start trip')
  expect(demo.calls.filter((c) => c === 'ai')).toHaveLength(1)
  expect((await demo.pool.query('select count(*) from journeys')).rows[0].count).toBe('1')
})
test('an explicit planner retry reuses the start and original words, with no automatic retry', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  let attempts = 0
  const text = 'Take me to the mall and stop for gas. Arrive in 90 minutes.'
  await page.route('**/api/v1/interpret', async (route) => {
    expect(route.request().postDataJSON().text).toBe(text)
    attempts++
    if (attempts === 1) await route.fulfill({ status: 503, json: { code: 'AI_TIMEOUT' } })
    else await route.continue()
  })
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill(text)
  await click(page, 'Plan trip')
  await expect(page.locator('#end')).toBeEditable()
  await expect(page.locator('.retained')).toContainText(text)
  expect(attempts).toBe(1)
  await click(page, 'Retry original request')
  await expect(page.getByRole('heading', { name: 'Where are you starting?' })).toBeVisible()
  expect(attempts).toBe(2)
  expect((await demo.pool.query('select sum(used) as n from admission_budget')).rows[0].n).toBe('1')
})

test('labelled replay recalculates once and can be declined', async ({ page, demo }) => {
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await click(page, 'Start trip')
  const before = demo.calls.filter((s) => s.startsWith('route:')).length
  await click(page, 'Preview drive')
  await expect(page.getByText('Simulated GPS', { exact: true })).toBeVisible()
  await expect(page.getByText(/Sustained deviation/)).toBeVisible({ timeout: 32000 })
  expect(demo.calls.filter((s) => s.startsWith('route:'))).toHaveLength(before + 1)
  await click(page, 'Keep current trip')
  await expect(page.getByText(/Off course/).first()).toBeVisible()
  expect((await demo.pool.query('select revision from trips')).rows[0].revision).toBe(1)
})
for (const [width, height] of [
  [360, 800],
  [390, 844],
  [1366, 768],
  [1440, 900],
] as const) {
  test('responsive access, denied location and keyboard · ' + width, async ({ page, demo }) => {
    await page.setViewportSize({ width, height })
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          getCurrentPosition: (_good: unknown, bad: (e: { code: number }) => void) => bad({ code: 1 }),
        },
      }),
    )
    await unlock(page, demo)
    await expect(page.getByRole('button', { name: 'Plan trip' })).toBeInViewport({ ratio: 0.95 })
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBeTruthy()
    if (width === 390 || width === 1440) {
      const report = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
      expect(report.violations.map((v) => [v.id, v.nodes[0]?.target])).toEqual([])
    }
    await click(page, 'Use my location')
    await click(page, 'Request location')
    await expect(page.getByText(/Location permission denied/)).toBeVisible()
    expect(demo.calls).toEqual([])
    await click(page, 'Addresses')
    await expect(page.locator('#end')).toBeEditable()
  })
}
for (const width of [360, 1440])
  test('inspect measured evidence without providers · ' + width, async ({ page, demo }) => {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 900 })
    await unlock(page, demo)
    await click(page, 'Evaluation')
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'GPT-6.2 Sol' }).first()).toBeVisible()
    await expect(dialog.getByText('360 replies')).toBeVisible()
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
    if (process.env.CAPTURE_UI) await page.screenshot({ path: '.tmp/bench-' + width + '.png' })
    const report = await new AxeBuilder({ page })
      .include('dialog')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze()
    expect(report.violations.map((v) => [v.id, v.nodes[0]?.target])).toEqual([])
    await dialog.getByRole('button', { name: /Astra/ }).click()
    await expect(dialog.getByText('3 missed decisions')).toBeVisible()
    await click(page, 'Offline checks')
    await expect(dialog.getByText('search_nearby_places · wider')).toBeVisible()
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
    if (process.env.CAPTURE_UI) await page.screenshot({ path: '.tmp/checks-' + width + '.png' })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(demo.calls).toEqual([])
    expect(
      (await demo.pool.query('select sum(used) as total from admission_budget')).rows[0].total,
    ).toBe('0')
  })
test('deadline conflict offers recalculated alternatives, keeping the original until confirmed', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await click(page, 'Addresses')
  await page.locator('#origin').fill('Museum')
  await page.locator('#end').fill('mall')
  await click(page, 'Fuel')
  await click(page, 'Set arrival deadline')
  await page.locator('#time').fill(timeField(Date.now() + 720000))
  await click(page, 'Plan trip')
  await page.getByText('Museum fixture', { exact: true }).first().click()
  await page.getByText('Shopping centre fixture', { exact: true }).first().click()
  await page.getByText('Fuel fixture', { exact: true }).first().click()
  await expect(page.getByText('Compare another plan')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start trip' })).toHaveCount(0)
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
  await click(page, 'Compare without Fuel fixture')
  await expect(page.locator('.route-list li')).toHaveCount(2)
  await expect(page.locator('.slack')).toContainText('early')
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip')).toBeVisible()
  expect(demo.calls.filter((s) => s.startsWith('route:'))).toHaveLength(3)
})
test('skipping a pending stop is a proposal that can be rejected or approved', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await click(page, 'Start trip')
  for (const accept of [false, true]) {
    await click(page, 'Review skipping Fuel fixture')
    await expect(page.getByText(/Without Fuel fixture/)).toBeVisible()
    expect((await demo.pool.query('select revision from trips')).rows[0].revision).toBe(1)
    await click(page, accept ? 'Apply change' : 'Keep current trip')
    await expect(page.getByText('Cancel trip')).toBeVisible()
    await expect(page.locator('.route-list li')).toHaveCount(accept ? 2 : 3)
  }
  expect((await demo.pool.query('select revision from trips')).rows[0].revision).toBe(2)
})
test('stop dwell and departure preserve progress and re-quote only the remaining drive', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await click(page, 'Start trip')
  await click(page, 'I’ve arrived at stop 2')
  await expect(page.getByText('At stop · dwell in progress')).toBeVisible()
  await click(page, 'Continue after stop')
  await expect(page.getByText(/Updated from the completed stop/)).toBeVisible()
  expect(demo.calls.filter((c) => c.startsWith('route:')).at(-1)).toBe('route:fuel,mall')
  await click(page, 'Apply change')
  await expect(page.locator('.route-list .done')).toHaveCount(1)
  expect((await demo.pool.query('select visited,phase from trips')).rows[0]).toEqual({
    visited: 1,
    phase: 'active',
  })
})
test('simulated device permission revoked during foreground tracking keeps route intact', async ({
  page,
  demo,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition: (_accept: unknown, fail: (e: { code: number }) => void) => {
          setTimeout(() => fail({ code: 1 }), 250)
          return 1
        },
        clearWatch: () => {},
      },
    }),
  )
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await click(page, 'Start trip')
  const before = demo.calls.length
  await click(page, 'Start GPS')
  await expect(page.getByText(/Location is blocked/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start GPS' })).toBeVisible()
  expect(demo.calls).toHaveLength(before)
  await expect(page.locator('.route-list li')).toHaveCount(3)
})
test('manual confirmation works after routing failure and preserves input', async ({ page, demo }) => {
  await unlock(page, demo)
  await click(page, 'Addresses')
  await page.locator('#origin').fill('Museum')
  await page.locator('#end').fill('mall')
  await click(page, 'Plan trip')
  await page.getByText('Museum fixture', { exact: true }).first().click()
  demo.options.failedRoute = true
  await page.getByText('Shopping centre fixture', { exact: true }).first().click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.locator('#end')).toHaveValue('mall')
  demo.options.failedRoute = false
  await click(page, 'Find places')
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip')).toBeVisible()
  expect(demo.calls).not.toContain('ai')
})

test('a lost confirmation response can be recovered safely by repeating the same action', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  const keys: string[] = []
  await page.route('**/api/v1/trips', async (route) => {
    keys.push(route.request().headers()['idempotency-key']!)
    if (keys.length > 1) return route.continue()
    const committed = await route.fetch()
    expect(committed.status()).toBe(201)
    await route.abort('connectionreset')
  })
  await click(page, 'Start trip')
  await expect(page.getByRole('alert')).toContainText('Retry the same action')
  expect((await demo.pool.query('select revision from trips')).rows).toEqual([{ revision: 1 }])
  const before = demo.calls.length
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip')).toBeVisible()
  expect(keys).toHaveLength(2)
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  expect(demo.calls).toHaveLength(before)
  expect((await demo.pool.query('select revision from trips')).rows).toEqual([{ revision: 1 }])
  expect((await demo.pool.query('select sum(used) as used from admission_budget')).rows[0].used).toBe(
    '1',
  )
})

for (const lost of ['journeys', 'interpret'] as const) {
  test(
    'losing the ' + lost + ' response preserves manual recovery and a single admission',
    async ({ page, demo }) => {
      await unlock(page, demo)
      const keys: string[] = []
      await page.route('**/api/v1/' + lost, async (route) => {
        keys.push(route.request().headers()['idempotency-key']!)
        if (keys.length > 1) return route.continue()
        const accepted = await route.fetch()
        expect(accepted.ok()).toBe(true)
        await route.abort('connectionreset')
      })
      await page.locator('#origin').fill('Museum')
      await page.locator('#intent').fill('Take me to the mall and stop for gas. Arrive in 90 minutes.')
      await click(page, 'Plan trip')
      await expect(page.getByRole('alert')).toBeVisible()
      if (lost === 'journeys') await click(page, 'Addresses')
      await page.locator('#end').fill('mall')
      await click(page, lost === 'journeys' ? 'Plan trip' : 'Find places')
      await page.getByText('Museum fixture', { exact: true }).first().click()
      await page.getByText('Shopping centre fixture', { exact: true }).first().click()
      await click(page, 'Start trip')
      await expect(page.getByText('Cancel trip')).toBeVisible()
      expect(demo.calls.filter((s) => s === 'ai')).toHaveLength(lost === 'journeys' ? 0 : 1)
      if (lost === 'journeys') {
        expect(keys).toHaveLength(2)
        expect(keys[1]).toBe(keys[0])
      }
      expect(
        (await demo.pool.query('select sum(used) as used from admission_budget')).rows[0].used,
      ).toBe('1')
      expect((await demo.pool.query('select count(*) from stops')).rows[0].count).toBe('2')
    },
  )
}
test('a three-stop trip misses a 20-minute deadline and only a confirmed alternative changes it', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await click(page, 'Addresses')
  await page.locator('#origin').fill('Museum')
  await page.locator('#end').fill('mall')
  for (const label of ['Fuel', 'Pharmacy', 'Coffee']) await click(page, label)
  await click(page, 'Set arrival deadline')
  await page.locator('#time').fill(timeField(Date.now() + 20 * 60000))
  await click(page, 'Plan trip')
  for (const name of ['Museum', 'Shopping centre', 'Fuel', 'Pharmacy', 'Coffee'])
    await page
      .getByText(name + ' fixture', { exact: true })
      .first()
      .click()
  await expect(page.locator('.metrics')).toContainText('25 min')
  await expect(page.locator('.slack')).toContainText('late')
  await expect(page.getByRole('button', { name: 'Start trip' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Compare without/ })).toHaveCount(3)
  const blocked = (await demo.pool.query('select issues from quotes')).rows[0]
  expect(blocked.issues).toContainEqual({ slot: 'end', reason: 'deadline' })
  await page.getByRole('button', { name: /^Try by / }).click()
  await expect(page.locator('.slack')).toContainText('early')
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip')).toBeVisible()
  expect(
    (await demo.pool.query('select kind from stops order by position')).rows.map((x) => x.kind),
  ).toEqual(['venue', 'fuel', 'pharmacy', 'coffee', 'venue'])
  expect(demo.calls.filter((s) => s === 'route:museum,fuel,pharmacy,coffee,mall')).toHaveLength(2)
})

test('a coarse location works immediately, preserves a public example and never reaches the language model as coordinates', async ({
  page,
  demo,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const point = fixtures[0]!.point
  await page.addInitScript(
    ({ lat, lng }) =>
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          getCurrentPosition: (yes: PositionCallback) =>
            yes({
              coords: { latitude: lat, longitude: lng, accuracy: 2100 },
              timestamp: Date.now(),
            } as GeolocationPosition),
          watchPosition: (yes: PositionCallback) => {
            const timer = setTimeout(
              () =>
                yes({
                  coords: { latitude: lat, longitude: lng, accuracy: 2100 },
                  timestamp: Date.now(),
                } as GeolocationPosition),
              50,
            )
            return timer
          },
          clearWatch: (id: number) => clearTimeout(id),
        },
      }),
    point,
  )
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/interpret')) sent.push(r.postData() ?? '')
  })
  await unlock(page, demo)
  await click(page, 'Use my location')
  await click(page, 'Request location')
  await expect(page.locator('#origin')).toHaveValue('Current location')
  await expect(page.getByText(/Estimated accuracy.+2.1 km/)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(demo.calls).toEqual([])
  await page.locator('.example').click()
  // Keep the assistant substitute aligned with the exact intent its fixed proposal encodes.
  await page.locator('#intent').fill('Take me to the mall and stop for gas. Arrive in 90 minutes.')
  await expect(page.locator('#origin')).toHaveValue('Current location')
  await click(page, 'Plan trip')
  await expect(page.getByRole('heading', { name: 'Which mall?' })).toBeFocused()
  await page.locator('.choices button').first().click()
  await page.locator('.choices button').filter({ hasText: 'Fuel fixture' }).first().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  await expect(page.getByText(/Approximate start/)).toBeVisible()
  expect(demo.calls.some((v) => v.startsWith('route:fix,'))).toBe(true)
  expect(demo.calls).not.toContain('find:start')
  expect(sent).toHaveLength(1)
  expect(sent[0]).not.toContain(String(point.lat))
  expect(sent[0]).not.toContain(String(point.lng))
  expect(sent[0]).not.toContain('2100')
  await click(page, 'Arrival guide')
  await expect(page.locator('#guide-heading')).toBeFocused()
  await expect(page.locator('#guide-heading')).toBeInViewport()
  await click(page, 'Start trip')
  await expect(page.getByRole('button', { name: 'Change trip' })).toBeVisible()
  const count = demo.calls.length
  await click(page, 'Start GPS')
  await expect(page.getByText('Approximate location · Trip active')).toBeVisible()
  await expect(page.locator('.fix')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Preview drive with simulated movement' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh from this fix' })).toHaveCount(0)
  expect(demo.calls).toHaveLength(count)
  await click(page, 'Stop tracking')
  await expect(page.locator('.fix')).toHaveCount(0)
})
test('a missing map never takes the itinerary down and only a manual retry loads it again', async ({
  page,
  demo,
}) => {
  let loads = 0
  await page.route('**/journeys/*/map', async (route) => {
    loads++
    if (loads === 1) await route.abort()
    else await route.continue()
  })
  await unlock(page, demo)
  await page.locator('.example').click()
  // Keep the assistant substitute aligned with the exact intent its fixed proposal encodes.
  await page.locator('#intent').fill('Take me to the mall and stop for gas. Arrive in 90 minutes.')
  await click(page, 'Plan trip')
  await expect(page.getByText('Map unavailable')).toBeVisible()
  await expect(page.locator('.result button').first()).toBeVisible()
  expect(loads).toBe(1)
  await click(page, 'Retry map')
  await expect(page.getByTestId('synthetic-map')).toBeVisible()
  expect(loads).toBe(2)
  expect(demo.calls.filter((v) => v === 'ai')).toHaveLength(1)
  expect((await demo.pool.query('select count(*) from journeys')).rows[0].count).toBe('1')
})

test('nearest outing previews a signed choice and switching reuses that search', async ({
  page,
  demo,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill('Find the nearest hiking spot.')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.getByText('Closest returned match · hiking trail')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  await expect(page.locator('.route-list li').last()).toContainText('Trail fixture 1')
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await click(page, 'View other places')
  await expect(page.locator('.result button')).toHaveCount(2)
  await page.locator('.result button').last().click()
  await expect(page.locator('.route-list li').last()).toContainText('Trail fixture 2')
  await expect(page.getByText('Selected match · hiking trail')).toBeVisible()
  expect(demo.calls.filter((c) => c.startsWith('find:end'))).toEqual(['find:end'])
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toEqual([
    'route:museum,mall',
    'route:museum,mall2',
  ])
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip', { exact: true })).toBeVisible()
  expect((await demo.pool.query("select place_id from stops where slot='end'")).rows[0].place_id).toBe(
    'mall2',
  )
})

test('failed nearest preview preserves choices and widening ignores a provisional destination', async ({
  page,
  demo,
}) => {
  demo.options.failedRoute = true
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill('Find the nearest hiking spot.')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.locator('.result button')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toHaveCount(0)
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toEqual(['route:museum,mall'])
  demo.options.failedRoute = false
  await click(page, 'Search a wider area')
  await expect(page.getByText('Wider search', { exact: true })).toBeVisible()
  await expect(page.locator('.result button')).toHaveCount(2)
  expect(demo.calls.filter((c) => c.startsWith('find:end'))).toEqual(['find:end', 'find:end:wide'])
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toHaveLength(1)
  await page.locator('.result button').last().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  await expect(page.locator('.route-list li').last()).toContainText('Trail fixture 2')
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toEqual([
    'route:museum,mall',
    'route:museum,mall2',
  ])
  expect((await demo.pool.query('select count(*) from trips')).rows[0].count).toBe('0')
})

test('broad nearby request asks for a choice and widens only by request', async ({ page, demo }) => {
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill('I want to go to a club near me.')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.getByRole('heading', { name: 'Choose a place nearby' })).toBeVisible()
  await expect(page.locator('.place-search')).toContainText('nightclub')
  expect(demo.calls.filter((s) => s.startsWith('route:'))).toHaveLength(0)
  await click(page, 'Search a wider area')
  await expect(page.getByText('Wider search', { exact: true })).toBeVisible()
  expect(demo.calls.filter((c) => c.startsWith('find:end'))).toEqual(['find:end', 'find:end:wide'])
  expect(demo.calls.filter((s) => s.startsWith('route:'))).toHaveLength(0)
  await page.locator('.result button').last().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  expect(demo.calls.filter((s) => s.startsWith('route:'))).toEqual(['route:museum,mall2'])
})

test('typed pickup is selected before the named destination and routed in visit order', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  await page
    .locator('#intent')
    .fill('Pick up my friend from 45 Fictional Birch Street then go to River College.')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.locator('.result button')).toContainText('45 Fictional Birch Street')
  expect(demo.calls.filter((c) => c.startsWith('find:'))).toEqual(['find:start', 'find:s1'])
  await page.locator('.result button').first().click()
  await expect(page.getByRole('heading', { name: 'Choose River College' })).toBeVisible()
  await page.locator('.result button').first().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  expect(demo.calls.filter((c) => c.startsWith('find:'))).toEqual(['find:start', 'find:s1', 'find:end'])
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toEqual(['route:museum,pharmacy,mall'])
})

test('a changed street spelling preserves the original and requires a deliberate choice', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await click(page, 'Addresses')
  await page.locator('#origin').fill('Museum')
  await page.locator('#end').fill('45 Fictional Burch Street')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.getByRole('heading', { name: 'Did you mean…?' })).toBeVisible()
  await expect(page.locator('.place-search')).toContainText('45 Fictional Burch Street')
  await expect(page.locator('.result button')).toContainText('45 Fictional Birch Street')
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toHaveLength(0)
  await page.locator('.result button').first().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  expect(demo.calls.filter((c) => c.startsWith('route:'))).toEqual(['route:museum,pharmacy'])
})

test('a revised typed request replaces the current draft without another admission', async ({
  page,
  demo,
}) => {
  await unlock(page, demo)
  await page.locator('#origin').fill('Museum')
  await page.locator('#intent').fill('Find the nearest hiking spot.')
  await click(page, 'Plan trip')
  await page.locator('.result button').first().click()
  await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  await click(page, 'Edit addresses')
  await click(page, 'Describe trip')
  await page.locator('#intent').fill('I want to go to a club near me.')
  await click(page, 'Find places')
  await expect(page.getByRole('heading', { name: 'Choose a place nearby' })).toBeVisible()
  await expect(page.locator('.place-search')).toContainText('nightclub')
  expect((await demo.pool.query('select count(*) from drafts')).rows[0].count).toBe('1')
  expect((await demo.pool.query('select sum(used) as n from admission_budget')).rows[0].n).toBe('1')
})

test('nearby address arrives independently and is never uploaded as typed data', async ({
  page,
  demo,
}) => {
  const point = fixtures[0]!.point
  await page.addInitScript(
    ({ lat, lng }) =>
      Object.defineProperty(navigator, 'geolocation', {
        value: {
          getCurrentPosition: (yes: PositionCallback) =>
            yes({
              coords: { latitude: lat, longitude: lng, accuracy: 15 },
              timestamp: Date.now(),
            } as GeolocationPosition),
        },
      }),
    point,
  )
  const pending: string[] = []
  let release!: () => void
  const ready = new Promise<void>((done) => {
    release = done
  })
  const address = '14 Imaginary Wharf, Test District'
  let lookups = 0
  page.on('request', (req) => {
    if (req.postData()?.includes(address)) pending.push(req.url())
  })
  await page.route('**/api/v1/drafts/*/origin', async (route) => {
    lookups++
    expect(route.request().headers()['if-match']).toBe('"1"')
    expect(route.request().postDataJSON()).toMatchObject({ fix: point })
    await ready
    await route.fulfill({ json: { address } })
  })
  await unlock(page, demo)
  await click(page, 'Use my location')
  await click(page, 'Request location')
  await page.locator('#intent').fill('Find the nearest hiking spot.')
  await click(page, 'Plan trip')
  try {
    await expect(page.getByRole('button', { name: 'Start trip', exact: true })).toBeVisible()
  } finally {
    release()
  }
  await expect(page.getByText('Near ' + address)).toBeVisible()
  await click(page, 'View other places')
  await page.locator('.result button').last().click()
  await click(page, 'Start trip')
  await expect(page.getByText('Cancel trip', { exact: true })).toBeVisible()
  expect(pending).toEqual([])
  expect(lookups).toBe(1)
  expect(JSON.stringify((await demo.pool.query('select user_query from stops')).rows)).not.toContain(
    address,
  )
})

test('foreground tracking recovers from transient unavailability without changing the trip', async ({
  page,
  demo,
}) => {
  await page.addInitScript(({ lat, lng }) => {
    let watches = 0
    Object.defineProperty(navigator, 'geolocation', {
      value: {
        watchPosition: (yes: PositionCallback, fail: PositionErrorCallback) => {
          watches++
          return setTimeout(
            () =>
              watches === 1
                ? fail({ code: 2 } as GeolocationPositionError)
                : yes({
                    coords: { latitude: lat, longitude: lng, accuracy: 9 },
                    timestamp: Date.now(),
                  } as GeolocationPosition),
            60,
          )
        },
        clearWatch: (id: number) => clearTimeout(id),
      },
    })
  }, fixtures[0]!.point)
  await unlock(page, demo)
  await plan(page)
  await fuel(page)
  await click(page, 'Start trip')
  const count = demo.calls.length
  await click(page, 'Start GPS')
  await expect(page.getByText('Trip active · Reconnecting to location')).toBeVisible()
  await expect(page.getByText('On route', { exact: true })).toBeVisible()
  await click(page, 'Stop tracking')
  expect(demo.calls).toHaveLength(count)
  expect((await demo.pool.query('select revision from trips')).rows[0].revision).toBe(1)
})
