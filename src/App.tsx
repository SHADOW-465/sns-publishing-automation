import { useEffect, useRef, useState } from 'react'
import { UserButton } from '@clerk/react'
import { AdminOnly } from './auth/AdminOnly.tsx'
import { InvitesFlow } from './ui/InvitesFlow.tsx'
import { IndesignFlow } from './ui/IndesignFlow.tsx'
import { PdfFlow } from './ui/PdfFlow.tsx'
import { PdfUaFlow } from './ui/PdfUaFlow.tsx'
import { CheckFlow } from './ui/CheckFlow.tsx'
import { SettingsFlow, loadSettings } from './ui/SettingsFlow.tsx'
import { Icon, type IconName } from './ui/icons.tsx'
import { setJobChoice } from './ui/job-choice.ts'
import { useHouseSettings } from './ui/use-settings.ts'
import { AddBookStep } from './ui/AddBookStep.tsx'
import { SimpleSteps } from './ui/SimpleSteps.tsx'
import { ConfirmDialog } from './ui/ConfirmDialog.ts'
import { clearSession, loadSession, type LoadedSession } from './ui/autosave.ts'
import type { FlowLaunch } from './ui/smart-drop.ts'

const STEP_WORD = ['Add book', 'Check & fix', 'Download'] as const

function savedWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

loadSettings() // house settings saved in this browser apply from the first build

type Tab = 'home' | 'indd' | 'word' | 'pdfua' | 'check' | 'settings' | 'invites'

const TITLES: Record<Tab, [string, string]> = {
  home: ['Start', ''],
  indd: ['InDesign to EPUB', 'Turn InDesign’s EPUB export into a finished, accessible e-book.'],
  word: ['PDF or Word to EPUB', 'Rebuild the e-book from a Word manuscript or the print PDF.'],
  pdfua: ['Accessible PDF', 'Tag the print PDF so screen readers can follow it (PDF/UA).'],
  check: ['Check an EPUB', 'A quality report for any e-book, before it goes out.'],
  settings: ['Settings', 'House rules applied to every book built on this computer.'],
  invites: ['Invites', 'Invite people to sign in, and choose who is an admin.'],
}

export function App() {
  const [tab, setTab] = useState<Tab>('home')
  const [bookTab, setBookTab] = useState<Tab>('home')
  const [launch, setLaunch] = useState<FlowLaunch>()
  const [offer, setOffer] = useState<LoadedSession | null>(null)
  const [restore, setRestore] = useState<LoadedSession>()
  const [askFresh, setAskFresh] = useState(false)
  const launchN = useRef(0)
  const skipOffer = useRef(false)
  const house = useHouseSettings()
  useEffect(() => {
    let live = true
    void loadSession().then((found) => {
      if (live && found && !skipOffer.current) setOffer(found)
    })
    return () => { live = false }
  }, [])
  const onPick = (t: Tab) => setTab(t)
  const start: Parameters<typeof AddBookStep>[0]['onStart'] = (payload) => {
    skipOffer.current = true
    void clearSession()
    setOffer(null)
    setRestore(undefined)
    setAskFresh(false)
    setJobChoice({ client: payload.client, output: payload.output, clientWritesAlt: payload.clientWritesAlt, items: payload.items })
    setLaunch({ id: ++launchN.current, items: payload.items, client: payload.client, output: payload.output, clientWritesAlt: payload.clientWritesAlt })
    setBookTab(payload.tab)
    setTab(payload.tab)
  }
  const inBook = tab === 'home' || tab === 'indd' || tab === 'word' || tab === 'pdfua'
  const nav = (id: Tab, label: string, icon: IconName, on = tab === id) => (
    <button key={id} className={on ? 'nav-item on' : 'nav-item'} onClick={() => setTab(id)} aria-current={on ? 'page' : undefined}>
      <Icon name={icon} /> <span>{label}</span>
    </button>
  )
  const showHead = tab === 'check' || tab === 'settings' || tab === 'invites'
  const resume = () => {
    if (!offer) return
    const s = offer.session
    skipOffer.current = true
    setJobChoice({ client: s.client, output: s.output, clientWritesAlt: s.clientWritesAlt })
    setRestore(offer)
    setBookTab(s.route)
    setTab(s.route)
    setOffer(null)
    setAskFresh(false)
  }
  return (
    <div className="shell">
      <aside className="side">
        <button className="brand" onClick={() => setTab(bookTab)}>
          <span className="brand-mark" aria-hidden="true">
            <Icon name="book" size={18} />
          </span>
          <span>
            <strong>Publishing Automation</strong>
            <small>Print book to accessible e-book</small>
          </span>
        </button>
        <nav className="nav" aria-label="Workflows">
          <button className={inBook ? 'nav-item on' : 'nav-item'} onClick={() => setTab(bookTab)} aria-current={inBook ? 'page' : undefined}>
            <Icon name="home" /> <span>Make a book</span>
          </button>
          {nav('check', 'Just check an e-book', 'shield')}
          {nav('settings', 'Settings', 'settings')}
          {/* Clerk hooks live in AdminOnly, so it is never rendered on file:// (Electron has no ClerkProvider) */}
          {location.protocol !== 'file:' && <AdminOnly>{nav('invites', 'Invites', 'lock')}</AdminOnly>}
        </nav>
        {location.protocol !== 'file:' && (
          <div className="side-account">
            <UserButton />
          </div>
        )}
        {house.cloudFix ? (
          <button type="button" className="side-foot online" onClick={() => setTab('settings')}>
            <Icon name="alert" size={15} />{' '}
            <span>Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.</span>
          </button>
        ) : (
          <p className="side-foot offline">
            <Icon name="lock" size={15} /> <span>Everything stays on this computer.</span>
          </p>
        )}
      </aside>
      <main className="main">
        {showHead && (
          <header className="page-head">
            <h1>{TITLES[tab][0]}</h1>
            <p>{TITLES[tab][1]}</p>
          </header>
        )}
        {/* flows stay mounted so switching to Settings does not lose work */}
        <div hidden={tab !== 'home'}>
          <div className="home">
            {offer && (
              <div className="resume-banner" role="region" aria-label="Resume your last book">
                <p><strong>Resume your last book.</strong> Continue where you left off: "{offer.session.title}" (Step {offer.session.step + 1}: {STEP_WORD[offer.session.step]} · saved {savedWhen(offer.session.savedAt)})</p>
                <div className="resume-actions">
                  <button type="button" className="primary" onClick={resume}>Resume work</button>
                  <button type="button" className="ghost" onClick={() => setAskFresh(true)}>Start fresh</button>
                </div>
              </div>
            )}
            <header className="home-lead">
              <h1>Make a finished e-book or accessible PDF</h1>
              <p className="muted">Add your files, fix anything flagged, and download.</p>
            </header>
            <SimpleSteps at={0} canCheck={false} canDownload={false} onGo={() => undefined} />
            <AddBookStep onStart={start} />
            <button type="button" onClick={() => onPick('check')}>Just check an e-book</button>
          </div>
        </div>
        <div hidden={tab !== 'indd'}>
          <IndesignFlow launch={tab === 'indd' ? launch : undefined} restore={restore?.session.route === 'indd' ? restore : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'word'}>
          <PdfFlow launch={tab === 'word' ? launch : undefined} restore={restore?.session.route === 'word' ? restore : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'pdfua'}>
          <PdfUaFlow launch={tab === 'pdfua' ? launch : undefined} restore={restore?.session.route === 'pdfua' ? restore : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'check'}>
          <CheckFlow launch={tab === 'check' ? launch : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'settings'}>
          <SettingsFlow />
        </div>
        {location.protocol !== 'file:' && (
          <div hidden={tab !== 'invites'}>
            <AdminOnly>
              <InvitesFlow />
            </AdminOnly>
          </div>
        )}
      </main>
      {askFresh && (
        <ConfirmDialog
          title="Start fresh?"
          message="Are you sure? This discards your saved work in progress."
          confirmLabel="Start fresh"
          onConfirm={() => {
            skipOffer.current = true
            void clearSession()
            setOffer(null)
            setRestore(undefined)
            setAskFresh(false)
          }}
          onCancel={() => setAskFresh(false)}
        />
      )}
    </div>
  )
}
