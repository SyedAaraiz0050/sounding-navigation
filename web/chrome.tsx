import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react'
import {
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  X,
  LoaderCircle,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react'
import mark from './mark.svg'
import { api, explain, type Session } from './api'
import { Overview } from './Map'
export function Brand() {
  return (
    <div className="brand">
      <img src={mark} alt="" width={34} height={34} />
      Sounding
    </div>
  )
}
export function Primary({
  children,
  busy,
  disabled,
  onClick,
  type = 'button',
}: {
  children: ReactNode
  busy?: boolean
  disabled?: boolean
  onClick?: () => void
  type?: 'button' | 'submit'
}) {
  return (
    <button onClick={onClick} disabled={disabled || busy} className="primary" type={type}>
      {children}
      {busy ? <LoaderCircle className="spin" size={19} /> : <ArrowRight size={19} />}
    </button>
  )
}
export function Panel({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-labelledby="modal-heading"
      onClick={(e) => {
        if (e.currentTarget === e.target) close()
      }}
    >
      <div className="modal">
        <div className="row spaced">
          <h2 id="modal-heading">{title}</h2>
          <button className="icon" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function LegalLinks() {
  return (
    <div className="legal-links">
      <a href="/privacy" target="_blank" rel="noreferrer">
        Privacy
      </a>
      <a href="/terms" target="_blank" rel="noreferrer">
        Terms
      </a>
    </div>
  )
}
export function Legal({ privacy }: { privacy: boolean }) {
  return (
    <main className="legal-page">
      <a href="/">
        <Brand />
      </a>
      <h1>{privacy ? 'Privacy and location' : 'Terms of evaluation'}</h1>
      {privacy ? (
        <>
          <h2>What leaves your browser</h2>
          <p>
            Use a public landmark to keep your own address private. Your access code opens a guest
            session in this browser. Anyone using the same browser profile may see your saved trips. A
            new device gets a separate session.
          </p>
          <p>
            In live mode, Google receives map views and your searches, selected stops and routing inputs.
            If you choose location sharing, the browser may refine your starting position for up to 12
            seconds. The app sends that estimate when needed for place search or routing. A shaded circle
            on the map indicates approximate device accuracy. Starting GPS is a separate action. Progress
            checks run on this device while the page is visible. Stop tracking at any time.
          </p>
          <p>
            AI planning sends your trip request and limited trip context to OpenAI. Free text can contain
            private information. Do not enter sensitive details. Address mode uses no language model.
            Local venue questions may use a normalized topic and short reviewed passages. The text
            planner requests no response storage. Provider abuse-monitoring logs may last up to 30 days
            or longer in exceptional cases.
          </p>
          <h2>Voice is optional</h2>
          <p>
            When you enable the microphone, the browser detects pauses and sends up to 24 seconds of
            speech at a time to Sounding and OpenAI Realtime. Nearby voices may be picked up. Only
            approved AI speech is played. The app does not save recordings. A spoken place can become a
            stop in your plan. Stop voice at any time. Switching away closes the microphone.
          </p>
          <h2>What stays</h2>
          <p>
            Expired quotes stop working after five minutes, drafts after 30 minutes of inactivity and
            active trips after two hours of inactivity. Saving history is optional. It keeps your entered
            stop labels and place references for up to seven days or until your session expires. We do
            not store a trail of location fixes or route lines in the database.
          </p>
          <p>
            Use History to remove individual entries or clear the list. Erase this session removes active
            plans, preferences and saved history. Anonymous usage totals remain to limit spending.
            Expired records are inaccessible before physical cleanup. Hosting, database backups and
            provider logs can outlast deletion. The hosted review may process data in the US and
            elsewhere outside Canada.
          </p>
        </>
      ) : (
        <>
          <p>
            Sounding is a temporary, private technical evaluation for invited testers in the St. John’s
            area. Keep the code private. Testing is subject to shared trip and service limits. Each
            submitted new trip uses a start even if you decide to cancel it.
          </p>
          <p>
            Use the app while parked or as a passenger. It provides planning estimates. It cannot replace
            turn-by-turn navigation. Always follow signs and local conditions. Check access and
            availability directly with the venue before relying on the information.
          </p>
          <p>
            Source summaries reflect their review dates. Opening hours, current congestion, parking
            vacancies, elevator operation and arrival times are never guaranteed.
          </p>
        </>
      )}
      <p>
        Street names for spelling suggestions come from Statistics Canada, National Road Network.
        Contains information licensed under the{' '}
        <a
          href="https://open.canada.ca/en/open-government-licence-canada/"
          target="_blank"
          rel="noreferrer"
        >
          Open Government Licence – Canada
        </a>
        .
      </p>
      <p>
        Google Maps features are subject to the{' '}
        <a href="https://www.google.com/help/terms_maps/" target="_blank" rel="noreferrer">
          Google Maps terms
        </a>{' '}
        and{' '}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
          Google Privacy Policy
        </a>
        . City overview data ©{' '}
        <a href="https://www.openstreetmap.org/copyright" rel="noreferrer" target="_blank">
          OpenStreetMap contributors
        </a>{' '}
        under ODbL.
      </p>
      <a href="/">
        Return to the planner <ArrowUpRight size={14} />
      </a>
    </main>
  )
}
export function Unlock({ open, warning }: { open: (s: Session) => void; warning?: string }) {
  const [visible, show] = useState(false),
    [busy, wait] = useState(false),
    [error, setError] = useState(warning ?? '')
  async function enter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const code = String(new FormData(e.currentTarget).get('code')).trim()
    if (!code || busy) return
    wait(true)
    setError('')
    try {
      await api('sessions', { code })
      open(await api<Session>('session'))
    } catch (e) {
      setError(explain(e))
    } finally {
      wait(false)
    }
  }
  return (
    <main className="gate">
      <section className="gate-panel">
        <Brand />
        <form className="entry" onSubmit={enter}>
          <div className="eyebrow">
            <LockKeyhole size={14} />
            Private preview
          </div>
          <h1>
            Plan a trip in
            <br />
            St. John’s.
          </h1>
          <p>Choose stops, check your arrival time and find your way inside.</p>
          <label htmlFor="code">Access code</label>
          <div className="input-wrap">
            <input
              id="code"
              required
              maxLength={128}
              autoComplete="current-password"
              type={visible ? 'text' : 'password'}
              placeholder="Enter your code"
              name="code"
              aria-invalid={!!error}
              aria-describedby={error ? 'unlock-error' : undefined}
            />
            <button
              className="icon"
              type="button"
              aria-label={visible ? 'Hide code' : 'Show code'}
              onClick={() => show(!visible)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </button>
          </div>
          {error && (
            <div className="warning" id="unlock-error" role="alert">
              {error}
            </div>
          )}
          <Primary type="submit" busy={busy}>
            {busy ? 'Checking code…' : 'Open planner'}
          </Primary>
          <div className="trust">
            <ShieldCheck size={17} />
            You can try a trip without sharing your location.
          </div>
        </form>
        <LegalLinks />
      </section>
      <Overview />
    </main>
  )
}
