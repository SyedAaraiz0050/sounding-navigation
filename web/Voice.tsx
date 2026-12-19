import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AudioLines, Mic, LoaderCircle, Square, X } from 'lucide-react'
import { Panel, Primary } from './chrome'
import { Listener, type Screen, type VoiceStatus } from './listener'
import './voice.css'

const labels = {
  ready: 'Listening',
  capturing: 'Hearing you',
  speaking: 'Sounding',
  working: 'Planning',
  thinking: 'Checking',
}
export function useVoice(screen: Screen, enabled: boolean, validation?: boolean) {
  const live = useRef(screen)
  const listener = useRef<Listener | undefined>(undefined)
  const [dialog, ask] = useState(false)
  const [pending, waiting] = useState(false)
  const [message, notice] = useState('')
  const [status, update] = useState<VoiceStatus>()
  const meter = useRef<HTMLDivElement>(null)
  function finish(reason = '') {
    listener.current?.close()
    listener.current = undefined
    update(undefined)
    waiting(false)
    ask(false)
    notice(reason)
  }
  useLayoutEffect(() => {
    live.current = screen
    if (!enabled && listener.current) finish()
    else listener.current?.changed()
  })
  useEffect(() => {
    const hide = () => {
      if (document.hidden) finish()
    }
    const leave = () => finish()
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', leave)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', leave)
      listener.current?.close()
    }
  }, [])
  async function enable() {
    if (
      !window.isSecureContext ||
      !navigator.mediaDevices?.getUserMedia ||
      !window.AudioContext ||
      !window.AudioWorkletNode
    ) {
      finish(
        'Speech needs microphone access and a current browser. All trip controls are still available.',
      )
      return
    }
    if (listener.current || live.current.busy) return
    waiting(true)
    let next: Listener | undefined
    try {
      next = new Listener(
        () => live.current,
        update,
        (value) => {
          meter.current?.style.setProperty('--volume', value.toFixed(2))
        },
        finish,
      )
      listener.current = next
      await next.connect()
      if (next !== listener.current) return
      ask(false)
      waiting(false)
    } catch (e) {
      if (next !== listener.current) return
      finish(
        e instanceof DOMException && e.name === 'NotAllowedError'
          ? 'Microphone access was denied. Allow it in your browser to use voice.'
          : 'The microphone or speaker couldn’t start. Check your audio device and try again.',
      )
    }
  }
  if (!enabled) return {}
  const phase = status?.phase
  const button = (
    <button
      type="button"
      className="voice-launch"
      aria-pressed={!!phase}
      disabled={screen.busy && !phase}
      onClick={() => {
        if (phase) finish()
        else {
          notice('')
          ask(true)
        }
      }}
    >
      {phase ? <AudioLines /> : <Mic />}
      <span>{phase ? 'Voice on' : 'Voice'}</span>
    </button>
  )
  const strip = (
    <>
      {dialog && (
        <Panel title="Talk to Sounding" close={() => finish()}>
          <p>
            For passengers or when parked. Ask for directions, plan a route or change a stop. You’ll
            review the map before you confirm.
          </p>
          <div className="speech-example">
            <Mic size={19} />
            <p>
              {screen.stage === 'origin'
                ? '“Start at The Rooms and take me to Signal Hill.”'
                : screen.stage === 'active' || screen.stage === 'change'
                  ? '“Add a pharmacy after my next stop.”'
                  : screen.stage === 'review'
                    ? '“Confirm trip.”'
                    : screen.stage === 'revision'
                      ? '“Confirm change.”'
                      : screen.stage === 'choose'
                        ? '“Option one.”'
                        : '“Find a hiking spot near me.”'}
            </p>
          </div>
          <p>
            Sounding uses an AI voice. After you pause, we send up to 24 seconds of speech to OpenAI.
            Sounding doesn’t store recordings. Trip details follow your history settings.
          </p>
          <p>
            Speak over the reply to interrupt. Say “stop listening” or tap Stop to turn off the
            microphone.
          </p>
          {!screen.started && (
            <p className="footnote">
              Your first voice request uses one {validation ? 'test' : 'shared'} trip start.
            </p>
          )}
          <Primary busy={pending} onClick={() => void enable()}>
            {pending ? 'Connecting…' : 'Enable microphone'}
          </Primary>
        </Panel>
      )}
      {status && (
        <section className="speech-strip" aria-label="Voice control">
          <div className="speech-meter" data-state={phase} ref={meter} aria-hidden="true">
            {phase === 'thinking' || phase === 'working' ? (
              <LoaderCircle size={18} className="spin" />
            ) : (
              <>
                {[0, 1, 2, 3, 4].map((n) => (
                  <i key={n} />
                ))}
              </>
            )}
          </div>
          <div className="speech-info" role="status">
            <strong>{labels[screen.busy ? 'working' : status.phase]} · AI voice</strong>
            <span>{screen.busy ? 'Checking the trip…' : status.line}</span>
          </div>
          {(phase === 'capturing' || phase === 'speaking') && (
            <button className="speech-action" onClick={() => listener.current?.control()}>
              {phase === 'speaking' ? 'Interrupt' : 'Done'}
            </button>
          )}
          <button className="speech-stop" aria-label="Stop voice" onClick={() => finish()}>
            <Square size={12} fill="currentColor" />
            Stop
          </button>
        </section>
      )}
      {message && (
        <aside role="status" className="speech-notice">
          <span>{message}</span>
          <button aria-label="Dismiss voice message" className="icon" onClick={() => notice('')}>
            <X size={16} />
          </button>
        </aside>
      )}
    </>
  )
  return { button, strip, listening: !!status }
}
