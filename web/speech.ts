import { secondsPerTurn } from '../domain/voice'
const samples = 480
const maxFrames = secondsPerTurn * 50
export type Detection = 'start' | 'noise' | 'long' | Int16Array | undefined

export function encodePcm(frame: Int16Array) {
  const bytes = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)
  let raw = ''
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(raw)
}
export function rms(frame: Int16Array) {
  let total = 0
  for (const x of frame) total += x * x
  return Math.sqrt(total / frame.length) / 32768
}
// Pre-roll preserves initial consonants. Require sustained energy to interrupt
// playback. Silence, short clicks and overlong commands never leave the device.
export class Detector {
  private frames: Int16Array[] = []
  private floor = 0.003
  private on = false
  private hits = 0
  private quiet = 0
  private run = 0
  reset() {
    this.frames = []
    this.hits = this.quiet = this.run = 0
    this.on = false
  }
  push(frame: Int16Array, level: number, playing = false): Detection {
    if (frame.length !== samples) return
    const voice = level > Math.max(playing ? 0.022 : 0.009, this.floor * (playing ? 4 : 2.65))
    this.frames.push(frame)
    if (!this.on) {
      if (this.frames.length > 15) this.frames.shift()
      if (!voice && !playing)
        this.floor = Math.min(0.024, Math.max(0.0015, 0.955 * this.floor + 0.045 * level))
      this.run = voice ? this.run + 1 : Math.max(0, this.run - 2)
      if (this.run >= (playing ? 6 : 3)) {
        this.hits = this.run
        this.on = true
        return 'start'
      }
      return
    }
    if (voice) {
      this.quiet = 0
      this.hits++
    } else this.quiet++
    if (this.quiet >= 49) return this.finish()
    if (this.frames.length >= maxFrames) {
      this.reset()
      return 'long'
    }
    return undefined
  }
  finish(): Detection {
    if (!this.on) {
      this.reset()
      return
    }
    if (this.hits < 7) {
      this.reset()
      return 'noise'
    }
    const kept = this.frames.slice(0, this.frames.length - Math.max(0, this.quiet - 10))
    const audio = new Int16Array(Math.max(10, kept.length) * samples)
    kept.forEach((f, k) => audio.set(f, k * samples))
    this.reset()
    return audio
  }
}
