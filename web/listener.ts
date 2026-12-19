import script from './microphone.js?url&no-inline'
import cues from './voice-cues.mp3?url&no-inline'
import index from './cue-index.json'
import { Detector, encodePcm, rms, type Detection } from './speech'
import { api, explain, Problem } from './api'
import { replies, sampleRate, type Spoken, type VoiceStage } from '../domain/voice'

export type Cue = keyof typeof index
export type Screen = {
  stage: VoiceStage
  stamp: string
  busy: boolean
  started: boolean
  blocked: boolean
  prompt: Cue | undefined
  admit: () => Promise<string>
  apply: (turn: Spoken) => Promise<boolean>
}
type Phase = 'ready' | 'capturing' | 'thinking' | 'speaking' | 'working'
export type VoiceStatus = { phase: Phase; line: string }

export class Listener {
  private ctx = new AudioContext()
  private detector = new Detector()
  private input?: MediaStream
  private node?: AudioWorkletNode
  private player?: AudioBufferSourceNode
  private sounds?: AudioBuffer
  private closed = false
  private generation = 0
  private screenAtStart = ''
  private touchPending = false
  private lifetime = new AbortController()
  private phase: Phase = 'ready'
  private idle = 0
  private request?: AbortController
  private frames = 0
  constructor(
    private screen: () => Screen,
    private change: (value: VoiceStatus) => void,
    private level: (value: number) => void,
    private end: (reason?: string) => void,
  ) {}
  async connect() {
    const context = this.ctx
    void context.resume().catch(() => {})
    const input = await navigator.mediaDevices.getUserMedia({
      video: false,
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    })
    if (this.closed) {
      input.getTracks().forEach((t) => t.stop())
      return
    }
    this.input = input
    const signal = this.lifetime.signal
    const [, sounds] = await Promise.all([
      context.audioWorklet.addModule(script),
      fetch(cues, { signal, credentials: 'same-origin', redirect: 'error' })
        .then((r) => {
          if (!r.ok) throw Error('cue')
          return r.arrayBuffer()
        })
        .then((bytes) => context.decodeAudioData(bytes)),
    ])
    if (this.closed) return
    if (context.state !== 'running' || input.getAudioTracks()[0]?.readyState !== 'live')
      throw Error('inactive')
    this.sounds = sounds
    input
      .getTracks()
      .forEach((t) =>
        t.addEventListener(
          'ended',
          () => this.end('Microphone disconnected. You can continue by touch.'),
          { signal },
        ),
      )
    const source = context.createMediaStreamSource(input)
    const node = new AudioWorkletNode(context, 'sounding-input')
    this.node = node
    const mute = context.createGain()
    mute.gain.value = 0
    source.connect(node).connect(mute).connect(context.destination)
    node.port.onmessage = (e) => this.frame(e.data)
    node.onprocessorerror = () => this.end('Voice stopped. Try connecting the microphone again.')
    this.idle = window.setTimeout(() => this.end('Voice closed after a minute of silence.'), 60000)
    const expiry = window.setTimeout(
      () => this.end('Voice closed after five minutes. You can turn it back on.'),
      300000,
    )
    signal.addEventListener('abort', () => clearTimeout(expiry), { once: true })
    const prompt = this.screen().prompt
    if (prompt) void this.say(prompt)
    else this.show('ready', 'Ask for a trip change. You can say “add a pharmacy”.')
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.generation++
    this.lifetime.abort()
    this.request?.abort()
    clearTimeout(this.idle)
    this.silence()
    this.detector.reset()
    if (this.node) {
      this.node.port.onmessage = null
      this.node.disconnect()
      this.node.port.close()
    }
    this.input?.getTracks().forEach((t) => t.stop())
    this.sounds = undefined
    void this.ctx.close().catch(() => {})
  }
  private show(phase: Phase, line: string) {
    if (this.closed) return
    this.phase = phase
    this.change({ phase, line })
    if (phase === 'ready' || phase === 'capturing') {
      clearTimeout(this.idle)
      this.idle = window.setTimeout(() => this.end('Voice closed after a minute of silence.'), 60000)
    }
  }
  private silence() {
    const player = this.player
    this.player = undefined
    if (player) player.stop()
  }
  private frame(data: Int16Array) {
    if (this.closed || this.phase === 'working' || this.phase === 'thinking' || this.screen().busy)
      return
    const level = rms(data)
    if (++this.frames % 4 === 0) this.level(Math.min(1, level * 11))
    this.detect(this.detector.push(data, level, this.phase === 'speaking'))
  }
  private detect(result: Detection) {
    if (!result || this.closed) return
    if (result === 'start') {
      this.generation++
      this.silence()
      this.screenAtStart = this.screen().stamp
      this.show('capturing', 'Pause to send, or tap Done.')
    } else if (result === 'noise') this.show('ready', 'I didn’t hear a full request. Please try again.')
    else if (result === 'long')
      this.end('That request reached 24 seconds. Nothing was sent. Try a shorter request.')
    else if (this.screenAtStart !== this.screen().stamp)
      this.show('ready', 'The trip changed. Please say your request again.')
    else void this.turn(result)
  }
  control() {
    if (this.phase === 'capturing') this.detect(this.detector.finish())
    else if (this.phase === 'speaking') {
      this.generation++
      this.silence()
      this.detector.reset()
      this.show('ready', 'Go ahead. I’m listening.')
    }
  }
  changed() {
    if (this.closed) return
    const screen = this.screen()
    if (screen.blocked) {
      this.end()
      return
    }
    if (!this.sounds || this.phase === 'working') return
    // A tap can finish a step that started in speech. Announce the next
    // stage when the touch operation settles, using only an approved cue.
    if (screen.busy) this.touchPending = true
    if (!screen.busy && this.touchPending) {
      this.touchPending = false
      if (screen.prompt && this.phase === 'ready') {
        void this.say(screen.prompt)
        return
      }
    }
    // A tap, keyboard change or a fresh route can supersede a spoken command.
    if (this.screenAtStart && (this.screenAtStart !== screen.stamp || screen.busy)) {
      this.generation++
      this.request?.abort()
      this.silence()
      this.detector.reset()
      this.screenAtStart = ''
      this.show('ready', 'The trip changed. You can continue from this step.')
    }
  }
  private async play(buffer: AudioBuffer, line: string, offset = 0, duration = buffer.duration) {
    if (this.closed) return
    this.silence()
    this.detector.reset()
    const player = this.ctx.createBufferSource()
    this.player = player
    player.buffer = buffer
    player.connect(this.ctx.destination)
    this.show('speaking', line)
    await new Promise<void>((resolve) => {
      player.onended = () => {
        if (this.player === player) this.player = undefined
        player.disconnect()
        resolve()
      }
      player.start(0, offset, duration)
    })
  }
  private async say(cue: Cue) {
    const seq = ++this.generation
    this.screenAtStart = this.screen().stamp
    const [offset, length] = index[cue]!
    try {
      await this.play(this.sounds!, replies[cue], offset, length)
      if (seq !== this.generation) return
      if (cue === 'pause') {
        this.end(replies.pause)
        return
      }
      this.show('ready', replies[cue])
    } catch {
      if (!this.closed) this.end('Audio playback stopped. Continue with the trip controls.')
    }
  }
  private decode(pcm: string) {
    const raw = atob(pcm)
    const out = this.ctx.createBuffer(1, raw.length / 2, sampleRate)
    const data = out.getChannelData(0)
    for (let k = 0; k < data.length; k++)
      data[k] = (((raw.charCodeAt(k * 2 + 1) << 24) | (raw.charCodeAt(k * 2) << 16)) >> 16) / 32768
    return out
  }
  private async turn(audio: Int16Array) {
    const seq = ++this.generation
    const before = this.screen()
    this.show('thinking', 'Checking your request…')
    const current = () => seq === this.generation && !this.closed
    try {
      const journey = await before.admit()
      if (!current()) return
      this.request = new AbortController()
      const signal = AbortSignal.any([this.request.signal, AbortSignal.timeout(21000)])
      const turn = await api<Spoken>(
        'voice',
        { journey, audio: encodePcm(audio), stage: before.stage },
        { signal },
      )
      if (!current()) return
      this.request = undefined
      if (this.screen().stamp !== before.stamp || this.screen().busy) {
        this.changed()
        return
      }
      const message = replies[turn.reply]
      // Do not commit a spoken change while the user can interrupt its readback.
      await this.play(this.decode(turn.pcm), message)
      if (!current()) return
      if (this.screen().stamp !== before.stamp || this.screen().busy) {
        this.changed()
        return
      }
      if (turn.action === 'end' || turn.reply === 'pause') {
        this.end(turn.reply === 'pause' ? message : undefined)
        return
      }
      if (['scope', 'status', 'limit', 'unclear'].includes(turn.action)) {
        this.show('ready', message)
        return
      }
      this.show('working', 'Checking the trip…')
      const handled = await this.screen().apply(turn)
      if (!current()) return
      // Read the new React view only after its pending state updates have committed.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      if (!current()) return
      this.screenAtStart = this.screen().stamp
      const cue = handled ? this.screen().prompt : 'unclear'
      if (turn.action === 'origin' && cue === 'needPlan') {
        this.show('ready', message)
        return
      }
      if (cue) await this.say(cue)
      else if (turn.action === 'confirm')
        await this.say(before.stage === 'revision' ? 'applied' : 'started')
      else this.show('ready', message)
    } catch (e) {
      if (!current()) return
      if (e instanceof Problem && ['VOICE_NOISE', 'VOICE_UNVERIFIED'].includes(e.code))
        await this.say('unclear')
      else if (e instanceof Problem && e.code === 'SCOPE_PAUSED') await this.say('pause')
      else this.end(explain(e))
    }
  }
}
