// Step 1: one place to add the book, name the publisher, and choose what to make.
import { useEffect, useId, useRef, useState } from 'react'
import { CLIENT_FILES } from '../clients/index.ts'
import { settings } from '../engine/settings.ts'
import { store } from '../engine/spec/store.ts'
import { packFolder, zipFiles } from '../engine/indesign/package.ts'
import { filesOfDropped, filesOfFolder } from './folder-pick.ts'
import { Icon, type IconName } from './icons.tsx'
import { setJobChoice } from './job-choice.ts'
import { classifyFile, missingFiles, resolveRoute, ROLE_LABELS, type DroppedItem, type FileRole, type SmartOutput } from './smart-drop.ts'

const OUTPUTS: { id: SmartOutput; icon: IconName; title: string; line: string }[] = [
  { id: 'accessible-epub', icon: 'book', title: 'Accessible e-book', line: 'Ready for stores, libraries, and screen readers.' },
  { id: 'standard-epub', icon: 'file', title: 'Standard e-book', line: 'Clean e-book for stores without extra accessibility tags.' },
  { id: 'accessible-pdf', icon: 'access', title: 'Accessible PDF', line: 'Tagged print PDF that screen readers follow in order.' },
]

const fileSize = (n: number) => {
  if (n < 1024 * 1024) {
    const kb = n / 1024
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  }
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

const shippedPublishers = () => CLIENT_FILES.map((c) => c.name).filter(Boolean)

export function AddBookStep({ busy, initialItems, initialClient, initialOutput, initialClientWritesAlt, onStart }: {
  busy?: boolean
  initialItems?: DroppedItem[]
  initialClient?: string
  initialOutput?: SmartOutput
  initialClientWritesAlt?: boolean
  onStart: (payload: { tab: 'indd' | 'word' | 'pdfua' | 'check'; client: string; output: SmartOutput; clientWritesAlt: boolean; items: DroppedItem[] }) => void
}) {
  const fileId = useId()
  const dirId = useId()
  const outputLabelId = useId()
  const itemsRef = useRef<DroppedItem[]>(initialItems ?? [])
  const seq = useRef(0)
  const [items, setItems] = useState(itemsRef.current)
  const [over, setOver] = useState(false)
  const [rejected, setRejected] = useState<string[]>([])
  const [publishers, setPublishers] = useState(shippedPublishers)
  const [client, setClient] = useState(initialClient ?? '') // empty = no house style; a clear match is only suggested, never pre-picked: a shipped client's house rules
  const [output, setOutput] = useState<SmartOutput>(initialOutput ?? 'accessible-epub')
  const [clientWritesAlt, setClientWritesAlt] = useState(() => initialClientWritesAlt ?? settings().clientWritesAlt)
  const [guide, setGuide] = useState<{ message: string; suggestOutput?: SmartOutput }>()

  useEffect(() => {
    let live = true
    store().listLayers('client').then((layers) => {
      if (!live) return
      const names = [...new Set([...shippedPublishers(), ...layers.map((l) => l.name)].filter(Boolean))]
      setPublishers((cur) => (cur.join('\0') === names.join('\0') ? cur : names))
    }).catch(() => { /* the list that ships with the tool is enough */ })
    return () => { live = false }
  }, [])

  const commit = (next: DroppedItem[]) => {
    itemsRef.current = next
    setItems(next)
    setGuide(undefined)
  }
  const addIncoming = (incoming: { name: string; data: Uint8Array }[]) => {
    const next = [...itemsRef.current]
    const notes: string[] = []
    for (const file of incoming) {
      const found = classifyFile(file, next)
      if (!found.role) {
        if (found.reject) notes.push(`${file.name}: ${found.reject}`)
        continue
      }
      next.push({ id: `file-${++seq.current}`, name: file.name, data: file.data, role: found.role })
    }
    commit(next)
    setRejected(notes)
  }
  const takeFiles = async (files: File[]) => {
    if (!files.length) return
    addIncoming(await Promise.all(files.map(async (file) => ({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) }))))
  }
  const takeFolder = async (read: ReturnType<typeof filesOfFolder>) => {
    try {
      const { name, entries } = await read
      const files = packFolder(entries)
      if (!files.size) {
        setRejected(['That folder has no files in it.'])
        return
      }
      addIncoming([{ name: `${name}.zip`, data: zipFiles(files) }])
    } catch (e) {
      setRejected([`The folder could not be read: ${(e as Error).message}`])
    }
  }
  const begin = (next: SmartOutput) => {
    const route = resolveRoute(itemsRef.current, next)
    if (!route.ok) {
      setGuide({ message: route.message, suggestOutput: route.suggestOutput })
      return
    }
    setGuide(undefined)
    setOutput(next)
    const payload = { tab: route.tab, client, output: next, clientWritesAlt, items: itemsRef.current }
    setJobChoice({ client, output: next, clientWritesAlt, items: itemsRef.current })
    onStart(payload)
  }
  const handleStart = () => begin(output)
  const missing = missingFiles(items, output)

  return (
    <div className="add-book" data-ui-state={busy ? 'loading' : 'ready'}>
      <div className="smart-drop">
        <div
          className={`smart-drop-zone${over ? ' over' : ''}${items.length ? ' has' : ''}`}
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={(e) => {
            if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
            setOver(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setOver(false)
            const dropped = filesOfDropped(e.dataTransfer)
            if (dropped) void takeFolder(dropped)
            else void takeFiles([...e.dataTransfer.files])
          }}
        >
          <span className="drop-ic"><Icon name={items.length ? 'check' : 'upload'} size={22} /></span>
          <h2>Drop your book files here</h2>
          <p>InDesign export (.epub, .zip, or folder), print PDF, Word (.docx), cover image, or book sheet</p>
          <div className="smart-drop-actions">
            <input id={fileId} className="file-input" type="file" multiple onChange={(e) => {
              const picked = [...(e.target.files ?? [])]
              e.target.value = ''
              void takeFiles(picked)
            }} />
            <label htmlFor={fileId} className="button">Choose files</label>
            {/* webkitdirectory is not in React's typings; every current browser and the desktop shell read it */}
            <input id={dirId} className="file-input" type="file" {...{ webkitdirectory: '' }} onChange={(e) => {
              const list = e.target.files
              if (!list?.length) return
              const read = filesOfFolder(list)
              e.target.value = ''
              void takeFolder(read)
            }} />
            <label htmlFor={dirId} className="button">Choose a folder</label>
          </div>
        </div>
        {rejected.map((text) => <p className="reject-note" key={text}>{text}</p>)}
        {items.length > 0 && (
          <ul className="file-list">
            {items.map((item) => (
              <li key={item.id}>
                <span className="tick"><Icon name="check" size={16} /></span>
                <span className="file-name">{item.name} <span className="file-size">{fileSize(item.data.length)}</span></span>
                <select aria-label={`File type for ${item.name}`} value={item.role} onChange={(e) => commit(itemsRef.current.map((row) => row.id === item.id ? { ...row, role: e.target.value as FileRole } : row))}>
                  {(Object.keys(ROLE_LABELS) as FileRole[]).map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                </select>
                <button type="button" onClick={() => commit(itemsRef.current.filter((row) => row.id !== item.id))}>Remove</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="output-group" role="radiogroup" aria-labelledby={outputLabelId}>
        <p className="output-label" id={outputLabelId}>What do you want to make?</p>
        <div className="output-cards">
          {OUTPUTS.map((card) => (
            <button type="button" key={card.id} role="radio" aria-checked={output === card.id} className={output === card.id ? 'output-card on' : 'output-card'} onClick={() => (setOutput(card.id), setGuide(undefined))}>
              <span className="output-ic"><Icon name={card.icon} size={28} /></span>
              <strong>{card.title}</strong>
              <span>{card.line}</span>
            </button>
          ))}
        </div>
        <button type="button" role="radio" aria-checked={output === 'check'} className={output === 'check' ? 'check-mini-card on' : 'check-mini-card'} onClick={() => (setOutput('check'), setGuide(undefined))}>
          <Icon name="shield" size={22} />
          <span className="check-copy">
            <strong>Just check an e-book</strong>
            <span>Check any finished e-book without rebuilding it.</span>
          </span>
        </button>
      </div>

      <details className="flow-fold book-options">
        <summary>
          Book options · Publisher: {client.trim() || 'None'} · Picture alerts: {clientWritesAlt ? 'Hidden (client writes them)' : 'Shown'}
        </summary>
        <div className="book-options-body">
          <label className="alt">
            <span>Publisher</span>
            <input list="publishers" value={client} onChange={(e) => setClient(e.target.value)} />
            <datalist id="publishers">
              {publishers.map((name) => <option key={name} value={name} />)}
            </datalist>
            <small>Empty means no house style is applied. If the book clearly matches a saved or shipped publisher, a suggestion appears for you to confirm.</small>
          </label>
          <label className="alt-switch">
            <input type="checkbox" checked={clientWritesAlt} onChange={(e) => setClientWritesAlt(e.target.checked)} />
            <span>Client writes picture words (hide missing picture-word alerts)</span>
          </label>
        </div>
      </details>

      {missing.length > 0 && (
        <div className="missing-files" role="status">
          <p><strong>Not added yet</strong></p>
          <ul>
            {missing.map((m) => <li key={m.role}><strong>{m.label}.</strong> {m.why}</li>)}
          </ul>
          <p className="muted small">You can start without {missing.length === 1 ? 'it' : 'them'}. Adding a file later means starting this book again, so add it now if you have it.</p>
        </div>
      )}

      <div className="start">
        {guide && (
          <div className="warnbox" role="status">
            <span>{guide.message}</span>
            {guide.suggestOutput && <button type="button" onClick={() => begin(guide.suggestOutput!)}>Switch to Accessible e-book and start</button>}
          </div>
        )}
        <button className="primary big" disabled={!!busy} aria-busy={!!busy || undefined} onClick={handleStart}>
          {busy ? <><span className="spinner" aria-hidden="true" /> Working…</> : <>Start checking <Icon name="right" size={16} /></>}
        </button>
      </div>
    </div>
  )
}
