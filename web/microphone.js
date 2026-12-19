/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// The capture graph stays silent. Only 20 ms mono frames go to the main
// thread. Integrate each fractional 24 kHz interval even on a 44.1 kHz device.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.period = sampleRate / 24000
    this.remaining = this.period
    this.sum = 0
    this.frame = new Int16Array(480)
    this.i = 0
  }
  process(inputs) {
    const channels = inputs[0]
    if (!channels?.length) return true
    for (let i = 0; i < channels[0].length; i++) {
      let x = 0
      for (const channel of channels) x += channel[i] / channels.length
      let width = 1
      while (width > 1e-8) {
        const use = Math.min(this.remaining, width)
        this.sum += use * x
        width -= use
        this.remaining -= use
        if (this.remaining < 1e-8) {
          this.frame[this.i++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.period)) * 32767)
          this.sum = 0
          this.remaining = this.period
          if (this.i === 480) {
            this.port.postMessage(this.frame, [this.frame.buffer])
            this.frame = new Int16Array(480)
            this.i = 0
          }
        }
      }
    }
    return true
  }
}
registerProcessor('sounding-input', Capture)
