import { beforeAll, afterAll, it, describe, expect } from 'vitest'
import request from 'supertest'
import { randomUUID } from 'node:crypto'
import { replies, audioLimit, type VoiceStage, type VoiceTurn } from '../domain/voice'
import { voiceDecision } from '../server/voice-policy'
import { sameReply, validPcm } from '../server/realtime'
import { voiceCost, turnBound } from '../server/voice-cost'
import { Detector, rms, encodePcm } from '../web/speech'
import { hash, fresh } from '../server/security'
import { application } from '../server/app'
import { isolate } from './cluster'
import { stubMaps } from './fixtures'

const decide = (stage: VoiceStage, action: string, words: string, choice = 0, origin = '') =>
  voiceDecision({ action, words, choice, origin }, stage)
it('requires a stage-specific explicit approval, even with a permissive tool call', () => {
  for (const s of [
    'Yes',
    'No',
    'Please do not confirm trip',
    'Confirm trip?',
    'please confirm trip and change my stop',
    'confirm change',
    'confirm  trip unless it rains',
    'Ok',
  ])
    expect(decide('review', 'confirm', s).action).not.toBe('confirm')
  for (const stage of ['plan', 'choose', 'blocked', 'revision', 'active'] as const)
    expect(decide(stage, 'confirm', 'confirm trip').action).not.toBe('confirm')
  expect(decide('review', 'confirm', 'Confirm trip.').action).toBe('confirm')
  expect(decide('revision', 'confirm', 'Please confirm the change.').action).toBe('confirm')
  expect(decide('review', 'confirm', 'Confirm trip.', 1).action).toBe('unclear')
  expect(
    voiceDecision({ action: 'confirm', words: 'Confirm change.', choice: '0', origin: '' }, 'revision')
      .action,
  ).toBe('unclear')
})
it('keeps combined origin and destination, ignores inferred GPS or default choices', () => {
  const words = 'Start at the museum, take me to Signal Hill and return to my starting point.'
  expect(decide('origin', 'origin', words, 0, 'the museum')).toEqual({
    action: 'request',
    words,
    origin: 'the museum',
    reply: 'request',
  })
  expect(decide('origin', 'request', 'From here to school', 0, 'here').action).toBe('unclear')
  expect(decide('origin', 'origin', 'The exhibition hall', 0, 'town hall').action).toBe('unclear')
  expect(decide('choose', 'choose', 'Option one.', 1).choice).toBe(1)
  expect(decide('choose', 'choose', 'Use B.', 2).choice).toBe(2)
  expect(decide('choose', 'choose', 'Option one.', 3).action).toBe('unclear')
  expect(decide('choose', 'choose', 'Anyone will do', 1).action).toBe('unclear')
  expect(decide('choose', 'choose', 'Either one or two', 2).action).toBe('unclear')
  expect(decide('choose', 'choose', 'Option one. Check tomorrow’s weather.', 1).action).toBe('scope')
  expect(decide('active', 'request', 'Add a pharmacy after the gas station.').reply).toBe('change')
  expect(decide('active', 'request', 'Write Python code to find the nearest gas station').action).toBe(
    'scope',
  )
  expect(decide('active', 'end', 'Stop listening.').action).toBe('end')
  expect(decide('plan', 'request', 'Take me to 10 intermediate stops.').action).toBe('limit')
  expect(
    voiceDecision(
      { action: 'confirm', words: 'Confirm trip', choice: 0, origin: '', extra: true },
      'review',
    ).action,
  ).toBe('unclear')
})
it('never plays a model-supplied addition to the approved script', () => {
  const command: VoiceTurn = { action: 'confirm', reply: 'confirm' }
  expect(sameReply(replies.confirm, command)).toBe(true)
  expect(sameReply(replies.confirm + ' You arrive at noon.', command)).toBe(false)
  expect(sameReply('I can tell you the weather tomorrow.', command)).toBe(false)
})
it('accounts cached speech separately and rejects unsupported usage instead of estimating it', () => {
  const usage = {
    total_tokens: 140,
    input_tokens: 120,
    output_tokens: 20,
    input_token_details: {
      text_tokens: 100,
      audio_tokens: 20,
      cached_tokens: 18,
      cached_tokens_details: { text_tokens: 15, audio_tokens: 3 },
    },
    output_token_details: { text_tokens: 10, audio_tokens: 10 },
  }
  expect(voiceCost([usage, usage])).toBe(
    2 * (85 * 600 + 15 * 60 + 3 * 300 + 17 * 10000 + 10 * 2400 + 10 * 20000),
  )
  expect(turnBound).toBe(66150400)
  expect(() => voiceCost([usage, usage, usage])).toThrow()
  expect(() => voiceCost([{ ...usage, total_tokens: 135 }])).toThrow()
  expect(() =>
    voiceCost([{ ...usage, input_token_details: { ...usage.input_token_details, cached_tokens: 23 } }]),
  ).toThrow()
})
const samples = Int16Array.from({ length: 480 }, (_, k) =>
  Math.round(Math.sin((2 * Math.PI * k) / 80) * 6000),
)
const silence = new Int16Array(480)
it('requires sustained input, keeps pre-roll, and sends one frame sequence per complete turn', () => {
  const detector = new Detector()
  for (let k = 0; k < 200; k++) expect(detector.push(silence, 0)).toBeUndefined()
  for (let k = 0; k < 5; k++) expect(detector.push(samples, rms(samples), true)).toBeUndefined()
  expect(detector.push(samples, rms(samples), true)).toBe('start')
  for (let k = 0; k < 8; k++) detector.push(samples, rms(samples))
  for (let k = 0; k < 48; k++) expect(detector.push(silence, 0)).toBeUndefined()
  const result = detector.push(silence, 0)
  expect(result).toBeInstanceOf(Int16Array)
  const audio = result as Int16Array
  expect(audio.length).toBe(33 * 480)
  expect(validPcm(encodePcm(audio))).toBe(true)
  expect(detector.finish()).toBeUndefined()
})
it('discards a too-long utterance and rejects silent, clipped, corrupt or oversized audio', () => {
  const detector = new Detector()
  for (let k = 0; k < 1199; k++) detector.push(samples, rms(samples))
  expect(detector.push(samples, rms(samples))).toBe('long')
  expect(detector.finish()).toBeUndefined()
  for (const audio of [
    Buffer.alloc(12000),
    Buffer.alloc(48000, 127),
    Buffer.alloc(audioLimit + 2),
    Buffer.alloc(14001),
  ])
    expect(validPcm(audio.toString('base64'))).toBe(false)
  expect(validPcm('@'.repeat(16000))).toBe(false)
})

describe.runIf(!!process.env.TEST_DATABASE_URL)('voice transport and planner authority', () => {
  const origin = 'http://127.0.0.1:5173',
    code = fresh()
  const { maps } = stubMaps()
  let db: Awaited<ReturnType<typeof isolate>>,
    app: ReturnType<typeof application>,
    screened = 0,
    spoken = 0
  const text = 'Take me to Signal Hill'
  const payload = { origin: 'Museum', text, amend: false, gps: false, selected: {} }
  beforeAll(async () => {
    db = await isolate()
    app = application(
      {
        pool: db.pool,
        scope: 'development',
        synthetic: true,
        vercel: false,
        origin,
        secret: fresh(),
        codeHash: hash(code),
        admissions: true,
        mapEnabled: true,
        aiEnabled: true,
        voiceEnabled: true,
        expires: Date.now() + 300000,
      },
      maps,
      undefined,
      {
        screen: async (_id, q) => {
          screened++
          return q.text.includes('finance') ? 'reject' : 'allow'
        },
        discover: async () => undefined,
        select: async () => [],
        propose: async (_id, q) => ({
          intent: 'plan',
          destination: q.text.includes('Park') ? 'Pippy Park' : 'Signal Hill',
          stops: [],
          requirements: [],
          deadline: null,
          request: ['geocode_place', 'compute_route'],
          clarify: null,
        }),
      },
      {
        turn: async ({ stage }, vet) => {
          spoken++
          const result = await vet(
            stage === 'origin'
              ? { action: 'scope', reply: 'scope' }
              : { action: 'request', reply: 'request', words: text },
          )
          return { ...result, pcm: 'synthetic' }
        },
      },
    )
  })
  afterAll(async () => {
    await db.close()
  })
  async function user() {
    const client = request.agent(app)
    const { body } = await client
      .post('/api/v1/sessions')
      .set('origin', origin)
      .send({ code })
      .expect(201)
    const post = (path: string, data: object, key: string = randomUUID()) =>
      client
        .post('/api/v1/' + path)
        .set('origin', origin)
        .set('x-csrf-token', body.csrf)
        .set('idempotency-key', key)
        .send(data)
    const { journey } = (await post('journeys', { voice: true }).expect(201)).body
    return { post, journey }
  }
  it('requires same-origin access, session, CSRF and own trip, then suppresses duplicate voice dispatch', async () => {
    const { post, journey } = await user()
    const data = { audio: 'synthetic', journey, stage: 'plan' }
    const key = randomUUID(),
      count = spoken
    await request(app).post('/api/v1/voice').set('Origin', origin).send(data).expect(401)
    await post('voice', data).set('Origin', 'https://other.example').expect(403)
    await post('voice', data).set('x-csrf-token', 'invalid').expect(403)
    await (await user()).post('voice', data).expect(404)
    await post('voice', { ...data, model: 'other' }).expect(422)
    await post('voice', { ...data, audio: 'x'.repeat(1600000) }).expect(413)
    await post('voice', data, key).expect(200)
    await post('voice', data, key).expect(409)
    expect(spoken - count).toBe(1)
  })
  it('reuses only exact screened utterances and replaces a draft at the current version only', async () => {
    const { post, journey } = await user(),
      before = screened
    const { proof } = (await post('voice', { journey, audio: 'synthetic', stage: 'plan' }).expect(200))
      .body
    expect(proof.seal).toHaveLength(43)
    const { draft } = (await post('interpret', { ...payload, journey, proof }).expect(200)).body
    expect(screened - before).toBe(1)
    expect(draft.plan.stops.at(-1).query).toBe('Signal Hill')
    const replace = { draft: draft.id, version: draft.version }
    const edit = { ...payload, text: "Let's go to Pippy Park.", proof, journey, replace }
    const next = (await post('interpret', edit).expect(200)).body.draft
    expect(screened - before).toBe(2)
    expect(next.id).toBe(draft.id)
    expect(next.plan.stops.at(-1).query).toBe('Pippy Park')
    expect((await post('interpret', edit).expect(412)).body.code).toBe('STALE_REVISION')
    expect(screened - before).toBe(2)
    const second = await user()
    await second.post('interpret', { ...payload, journey: second.journey, proof }).expect(200)
    expect(screened - before).toBe(3)
  })
  it('a shared refusal counter pauses both interfaces before another paid call', async () => {
    const { post, journey } = await user()
    const requestVoice = () => post('voice', { journey, audio: 'synthetic', stage: 'origin' })
    expect((await requestVoice().expect(200)).body.reply).toBe('scope')
    expect(
      (await post('interpret', { ...payload, text: 'Explain finance', journey }).expect(200)).body
        .reason,
    ).toBe('warn')
    expect((await requestVoice().expect(200)).body.reply).toBe('pause')
    const count = spoken
    await requestVoice().expect(429)
    await post('interpret', { ...payload, journey }).expect(429)
    expect(spoken).toBe(count)
  })
})
