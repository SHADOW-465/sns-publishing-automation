import { useRef, useState } from 'react'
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
import { settings } from './engine/settings.ts'
import { AddBookStep } from './ui/AddBookStep.tsx'
import { SimpleSteps } from './ui/SimpleSteps.tsx'
import type { FlowLaunch } from './ui/smart-drop.ts'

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
  const launchN = useRef(0)
  const [, setHouseRev] = useState(0)
  const privacy = settings().cloudFix
    ? 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'
    : 'Everything stays on this computer.'
  const onPick = (t: Tab) => setTab(t)
  const start: Parameters<typeof AddBookStep>[0]['onStart'] = (payload) => {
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
        <p className="side-foot">
          <Icon name="lock" size={15} /> <span>{privacy}</span>
        </p>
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
            <h1>Make a finished e-book or accessible PDF</h1>
            <p className="muted">Add your files, fix anything flagged, and download.</p>
            <SimpleSteps at={0} canCheck={false} canDownload={false} onGo={() => undefined} />
            <AddBookStep onStart={start} />
            <button type="button" onClick={() => onPick('check')}>Just check an e-book</button>
          </div>
        </div>
        <div hidden={tab !== 'indd'}>
          <IndesignFlow launch={tab === 'indd' ? launch : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'word'}>
          <PdfFlow launch={tab === 'word' ? launch : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'pdfua'}>
          <PdfUaFlow launch={tab === 'pdfua' ? launch : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'check'}>
          <CheckFlow launch={tab === 'check' ? launch : undefined} onBackToAdd={() => setTab('home')} />
        </div>
        <div hidden={tab !== 'settings'}>
          <SettingsFlow onSaved={() => setHouseRev((n) => n + 1)} />
        </div>
        {location.protocol !== 'file:' && (
          <div hidden={tab !== 'invites'}>
            <AdminOnly>
              <InvitesFlow />
            </AdminOnly>
          </div>
        )}
      </main>
    </div>
  )
}
