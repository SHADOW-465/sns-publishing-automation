import { useCallback, useEffect, useState } from 'react'
import type { FontFileSet } from '../engine/settings.ts'
import { BUNDLED, fontsUsed } from '../engine/fonts/substitutes.ts'
import { detectedOf, loadDetectedFonts } from '../engine/fonts/detected.ts'
import { createClient, deleteClient, duplicateClient, listClientSetups, saveClientFonts, type ClientSetup } from '../engine/spec/client-setups.ts'
import { giveWaiver, openSpec, setRule, type Spec } from '../engine/spec/session.ts'
import { BrowserStore, store } from '../engine/spec/store.ts'
import { RuleList } from './SpecEditor.tsx'
import { actorName } from './SpecStep.tsx'
import { ConfirmDialog } from './ConfirmDialog.ts'

// Settings → Clients: add, view, edit, duplicate and delete client setups; edit a client's rules and fonts.
// Settings → Rules: every rule, for the house defaults or for one client (the same layer the client's setup edits).

const NAME_KEY = 'automation:actor'
const STYLES: { key: keyof FontFileSet; label: string }[] = [{ key: 'regular', label: 'Regular' }, { key: 'italic', label: 'Italic' }, { key: 'bold', label: 'Bold' }, { key: 'boldItalic', label: 'Bold italic' }]

function useActor() {
  const [actor, setActor] = useState(actorName())
  const set = (v: string) => {
    setActor(v)
    try { localStorage.setItem(NAME_KEY, v) } catch { /* kept for this visit */ }
  }
  return [actor, set] as const
}

export function ClientSetups() {
  const [setups, setSetups] = useState<ClientSetup[]>([])
  const [editing, setEditing] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [copying, setCopying] = useState<string>()
  const [deleting, setDeleting] = useState<ClientSetup>()
  const [name, setName] = useState('')
  const [match, setMatch] = useState('')
  const [msg, setMsg] = useState('')
  const [actor] = useActor()
  const reload = useCallback(() => listClientSetups().then(setSetups).catch(() => setSetups([])), [])
  useEffect(() => { void reload() }, [reload])

  const run = async (fn: () => Promise<string | void>) => {
    try {
      setMsg((await fn()) ?? '')
    } catch (e) {
      setMsg((e as Error).message)
    }
    await reload()
  }

  if (editing) return <ClientEditor name={editing} onBack={() => { setEditing(undefined); void reload() }} />
  return (
    <section className="card client-setups">
      <p className="muted">A client setup is one publisher’s house style: its rules and fonts. A book that names that publisher can use it. Setups that ship with the tool can be edited or copied; they are never deleted from the tool.</p>
      <div className="row">
        <button type="button" onClick={() => (setAdding(true), setMsg(''))}>Add a client</button>
        {msg && <span className="note small" role="status">{msg}</span>}
      </div>
      {adding && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => { const l = await createClient(name, match, actor); setAdding(false); setName(''); setMatch(''); setEditing(l.name) }) }}>
          <label><span>Client name</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label><span>Other name it prints under (optional)</span><input value={match} placeholder="e.g. an imprint" onChange={(e) => setMatch(e.target.value)} /></label>
          <div className="row"><button type="submit" className="primary">Add and edit rules</button><button type="button" onClick={() => setAdding(false)}>Cancel</button></div>
        </form>
      )}
      {copying && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run(async () => { const l = await duplicateClient(copying, name, actor); setCopying(undefined); setName(''); setEditing(l.name) }) }}>
          <label><span>Name for the copy of “{copying}”</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <div className="row"><button type="submit" className="primary">Make the copy</button><button type="button" onClick={() => setCopying(undefined)}>Cancel</button></div>
        </form>
      )}
      <div className="table-wrap">
        <table className="styles">
          <thead><tr><th>Client</th><th>Kind</th><th>Rules set</th><th /></tr></thead>
          <tbody>
            {setups.map((c) => (
              <tr key={c.name}>
                <td><strong>{c.name}</strong></td>
                <td className="small">{c.shipped ? (c.saved ? 'Ships with the tool, changed here' : 'Ships with the tool') : 'Yours'}</td>
                <td className="num">{Object.keys(c.layer.values).length}</td>
                <td className="row">
                  <button type="button" className="link" onClick={() => setEditing(c.name)}>View / edit</button>
                  <button type="button" className="link" onClick={() => (setCopying(c.name), setName(''), setMsg(''))}>Duplicate</button>
                  {c.saved
                    ? <button type="button" className="link" onClick={() => setDeleting(c)}>{c.shipped ? 'Remove my changes' : 'Delete'}</button>
                    : <span className="muted small">Built in</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {deleting && (
        <ConfirmDialog
          title={deleting.shipped ? `Remove your changes to ${deleting.name}?` : `Delete ${deleting.name}?`}
          message={deleting.shipped
            ? 'The setup that ships with the tool applies again. The record of past changes stays.'
            : 'This client setup is removed from this computer. The record of past changes stays. You cannot undo this.'}
          confirmLabel={deleting.shipped ? 'Yes, remove my changes' : 'Yes, delete'}
          tone="danger"
          onCancel={() => setDeleting(undefined)}
          onConfirm={() => { const d = deleting; setDeleting(undefined); void run(async () => (await deleteClient(d.name, actor)) === 'reverted' ? `“${d.name}” is back to the setup that ships with the tool.` : `“${d.name}” deleted.`) }}
        />
      )}
    </section>
  )
}

/** Rules for one client layer, with the waiver box and the Saved notice. */
function ClientRules({ name }: { name: string }) {
  const [spec, setSpec] = useState<Spec>()
  const [msg, setMsg] = useState('')
  const [actor, setActor] = useActor()
  const [filter, setFilter] = useState('')
  useEffect(() => { void openSpec({ client: name, series: '', book: '' }).then(setSpec) }, [name])
  if (!spec) return <p className="muted">Loading the rules…</p>
  const layer = spec.layers.find((l) => l.level === 'client')
  const guard = async (fn: () => Promise<Spec>) => {
    try {
      setSpec(await fn())
      setMsg('Saved — applies to the next build.')
    } catch (e) {
      setMsg((e as Error).message)
    }
  }
  return (
    <>
      <div className="form">
        <label><span>Find a rule</span><input value={filter} placeholder="e.g. table, footnote, CSS" onChange={(e) => setFilter(e.target.value)} /></label>
        <label><span>Your name (recorded with each change)</span><input value={actor} onChange={(e) => setActor(e.target.value)} /></label>
      </div>
      {msg && <p className="note small" role="status">{msg}</p>}
      <RuleList
        resolved={spec.resolved}
        layer={layer}
        filter={filter}
        onSet={(r, v) => guard(() => setRule(spec, 'client', r.id, v, actor || 'Settings'))}
        onWaiver={(r) => guard(() => giveWaiver(spec, 'client', r.id, actor))}
      />
    </>
  )
}

export function ClientEditor({ name, onBack }: { name: string; onBack: () => void }) {
  const [tab, setTab] = useState<'rules' | 'fonts'>('rules')
  return (
    <section className="card client-editor">
      <div className="row">
        <button type="button" onClick={onBack}>← All clients</button>
        <h2>{name}</h2>
      </div>
      <div className="settings-tabs" role="tablist" aria-label={`${name} setup`}>
        <button role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>Rules</button>
        <button role="tab" aria-selected={tab === 'fonts'} onClick={() => setTab('fonts')}>Fonts</button>
      </div>
      {tab === 'rules' ? <ClientRules name={name} /> : <ClientFonts name={name} />}
    </section>
  )
}

/** The Rules tab: the house defaults, or the rules of one client. */
export function RulesPane({ house }: { house: React.ReactNode }) {
  const [who, setWho] = useState('')
  const [names, setNames] = useState<string[]>([])
  useEffect(() => { void listClientSetups().then((s) => setNames(s.map((c) => c.name))) }, [])
  return (
    <section className="card">
      <label className="row small">
        <span>Rules for</span>
        <select value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">House defaults (every client)</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <p className="muted small">{who ? `Changes here are saved on ${who} only and win over the house defaults.` : 'The defaults under every client. A client’s own rules win over these.'}</p>
      {who ? <ClientRules name={who} /> : house}
    </section>
  )
}

function ClientFonts({ name }: { name: string }) {
  const [layer, setLayer] = useState<{ fontMap: Record<string, string>; fontFiles: Record<string, FontFileSet> }>()
  const [msg, setMsg] = useState('')
  const [actor] = useActor()
  useEffect(() => {
    void openSpec({ client: name, series: '', book: '' }).then((sp) => {
      const l = sp.layers.find((x) => x.level === 'client')
      setLayer({ fontMap: { ...(l?.fontMap ?? {}) }, fontFiles: { ...(l?.fontFiles ?? {}) } })
    })
  }, [name])
  if (!layer) return <p className="muted">Loading…</p>
  // the PDF fonts of the last book read (this visit, else the list kept in this browser), plus any the setup already has a choice for
  const now = detectedOf(fontsUsed())
  const seen = now.length ? now : loadDetectedFonts()
  const keys = new Set(seen.map((s) => s.key))
  const rows = [...seen, ...[...Object.keys(layer.fontMap), ...Object.keys(layer.fontFiles)].filter((k, i, a) => !keys.has(k) && a.indexOf(k) === i).map((k) => ({ key: k, label: k, fallback: undefined as string | undefined }))]

  const save = async (next: typeof layer) => {
    setLayer(next)
    try {
      await saveClientFonts(name, next, actor)
      const s = store()
      setMsg(s instanceof BrowserStore && s.persistFailed ? 'Could not keep this in the browser’s storage (too large?). It applies until the page is closed.' : 'Saved — applies to the next build.')
    } catch (e) {
      setMsg((e as Error).message)
    }
  }
  const pick = (key: string, family: string) => {
    const fontMap = { ...layer.fontMap }
    if (family) fontMap[key] = family
    else delete fontMap[key]
    void save({ ...layer, fontMap })
  }
  const upload = async (key: string, style: keyof FontFileSet, file?: File) => {
    if (!file) return
    const data = new Uint8Array(await file.arrayBuffer())
    void save({ ...layer, fontFiles: { ...layer.fontFiles, [key]: { ...layer.fontFiles[key], [style]: data } } })
  }
  const clear = (key: string) => {
    const fontFiles = { ...layer.fontFiles }
    delete fontFiles[key]
    void save({ ...layer, fontFiles })
  }
  return (
    <div className="client-fonts">
      <p className="muted">
        Each font the print book uses keeps its own name first in the e-book. If the reader does not have it, the free font chosen here is used (it is built into the e-book).
        Upload the client’s real font files to embed them instead.
      </p>
      {!seen.length && <p className="note small">Fonts appear here after a book is added and read. {rows.length ? 'Choices already saved for this client are listed below.' : ''}</p>}
      {msg && <p className="note small" role="status">{msg}</p>}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="styles">
            <thead><tr><th>Font in the PDF</th><th>Free fallback</th><th>Real font files</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const mine = layer.fontFiles[r.key]
                return (
                  <tr key={r.key}>
                    <td><strong>{r.label}</strong></td>
                    <td>
                      <select aria-label={`Fallback for ${r.label}`} value={layer.fontMap[r.key] ?? ''} onChange={(e) => pick(r.key, e.target.value)}>
                        <option value="">{r.fallback ? `Automatic (${r.fallback})` : 'Automatic'}</option>
                        {Object.values(BUNDLED).map((b) => <option key={b.family} value={b.family}>{b.family}</option>)}
                      </select>
                    </td>
                    <td>
                      {STYLES.map((s) => (
                        <label key={s.key} className="button small">
                          {s.label}{mine?.[s.key] ? ' ✓' : ''}
                          <input type="file" accept=".woff2,.woff,.ttf,.otf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void upload(r.key, s.key, f) }} />
                        </label>
                      ))}
                      {mine && <button type="button" className="link" onClick={() => clear(r.key)}>Remove files</button>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Only fonts you are licensed to embed should be uploaded. Free fallbacks are SIL Open Font License.</p>
    </div>
  )
}
