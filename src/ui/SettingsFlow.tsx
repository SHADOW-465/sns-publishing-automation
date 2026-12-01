import { useEffect, useState } from 'react'
import { DEFAULT_SETTINGS, setHouseSettings, houseSettings, type HouseSettings } from '../engine/settings.ts'
import { LABEL_KEYS, builtInLabels } from '../engine/epub/locale.ts'
import { PRINT_ONLY_EXAMPLES } from '../engine/epub/imprint.ts'
import { HOUSE_CSS } from '../engine/epub/css.ts'
import { RULES } from '../engine/spec/rules.ts'
import { resolve, layerFromSettings, LEVEL_LABEL, type Layer } from '../engine/spec/layers.ts'
import { store, BrowserStore, type Decision } from '../engine/spec/store.ts'
import { specWorkbook } from '../engine/spec/requirements.ts'
import { resolveSpec } from '../engine/spec/session.ts'
import { GROQ_MODELS, aiConfig, saveAiConfig } from '../engine/spec/ai.ts'
import { GROQ_VISION_BASE, GROQ_VISION_MODEL, OPENROUTER_BASE, visionConfig, saveVisionConfig, type VisionConfig } from '../engine/epub/alt-ai.ts'
import { RuleList } from './SpecEditor.tsx'
import { download } from './shared.tsx'
import { Help } from './wizard.tsx'
import { ConfirmDialog } from './ConfirmDialog.ts'
import { ClientSetups, RulesPane } from './ClientSetups.tsx'
import { parseWithBytes, stringifyWithBytes } from '../engine/spec/bytes-json.ts'

// House settings: the defaults under every client's spec. The rules come from the registry
// (src/engine/spec/rules.ts), so this screen, the Spec step and the Excel workbook always agree.
// Also here: reader-facing words, the AI key, and the record of every client decision.

const KEY = 'automation:settings'

export function loadSettings() {
  try {
    const s = localStorage.getItem(KEY)
    if (s) setHouseSettings(parseWithBytes<Partial<HouseSettings>>(s))
  } catch {
    /* storage unavailable or damaged: defaults apply */
  }
}

const LABEL_HELP: Record<string, string> = {
  cover: 'Cover word (used when the cover title is left empty)', coverTitle: 'Cover title: page, guide, menu and NCX (empty = the cover word)', halftitle: 'Half title', title: 'Title page', copyright: 'Copyright page', navTitle: 'Title of the navigation menu',
  landmarks: 'Landmarks list (hidden)', pageList: 'Page list (hidden)', startReading: '“Start reading” landmark', page: 'Word before page numbers (“página 12”)',
  eisbn: 'E-book ISBN label on the copyright page', logoAlt: 'Description of the publisher logo', a11ySummary: 'Accessibility summary (store listing)',
  dedication: 'Dedication page name', epigraph: 'Epigraph page name', front: 'Other front pages',
}
const LANGS: [string, string][] = [['es', 'Spanish'], ['en', 'English'], ['de', 'German'], ['fr', 'French'], ['it', 'Italian'], ['pt', 'Portuguese'], ['ca', 'Catalan'], ['nl', 'Dutch'], ['pl', 'Polish'], ['sv', 'Swedish'], ['da', 'Danish'], ['tr', 'Turkish'], ['ru', 'Russian'], ['el', 'Greek'], ['ar', 'Arabic'], ['he', 'Hebrew']]
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export function SettingsFlow({ onSaved }: { onSaved?: () => void } = {}) {
  const [s, setS] = useState<HouseSettings>(houseSettings())
  const [lang, setLang] = useState('es')
  const [saved, setSaved] = useState('')
  const [filter, setFilter] = useState('')
  const [ai, setAi] = useState(aiConfig())
  const [vision, setVision] = useState<VisionConfig>(visionConfig())
  const [clients, setClients] = useState<Layer[]>([])
  const [log, setLog] = useState<Decision[]>([])
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmCloudFix, setConfirmCloudFix] = useState(false)
  const [pane, setPane] = useState<'basic' | 'clients' | 'rules' | 'admin'>('basic')
  useEffect(() => {
    store().listLayers().then((ls) => setClients(ls.filter((l) => l.level !== 'house')))
    store().listDecisions().then(setLog)
  }, [])

  const update = (patch: Partial<HouseSettings>) => {
    setHouseSettings({ ...s, ...patch })
    const next = houseSettings() // checked: values out of range or from an older file fall back to the default
    setS(next)
    try {
      localStorage.setItem(KEY, stringifyWithBytes(next))
      setSaved('Saved — applies to the next build.')
    } catch {
      setSaved('Could not save in this browser: settings apply until the page is closed. Use “Save to a file”.')
    }
    onSaved?.()
  }
  const toggleCloudFix = (want: boolean) => {
    if (want && !s.cloudFix) {
      setConfirmCloudFix(true)
      return
    }
    update({ cloudFix: want })
  }
  const setLabel = (k: string, v: string) => {
    const mine = { ...(s.labels[lang] ?? {}) }
    if (v.trim() && v !== (builtInLabels(lang) as unknown as Record<string, string>)[k]) mine[k] = v
    else delete mine[k]
    update({ labels: { ...s.labels, [lang]: mine } })
  }
  const loadFile = async (f?: File) => {
    if (!f) return
    try {
      update({ ...DEFAULT_SETTINGS, ...parseWithBytes<Partial<HouseSettings>>(await f.text()) })
      setSaved(`Loaded settings from ${f.name}.`)
    } catch {
      setSaved(`${f.name} is not a settings file.`)
    }
  }
  const built = builtInLabels(lang) as unknown as Record<string, string>
  // house settings shown as the house layer over the built-in defaults
  const resolved = resolve([layerFromSettings('house', '', s)])

  const houseRules = (
    <RuleList
      resolved={resolved}
      onSet={(r, v) => {
        if (!r.key) return
        if (r.key === 'cloudFix') { toggleCloudFix(Boolean(v ?? DEFAULT_SETTINGS.cloudFix)); return }
        update({ [r.key]: v ?? DEFAULT_SETTINGS[r.key] } as Partial<HouseSettings>)
      }}
    />
  )
  const headingSpaceKnown = s.headingSpaceAboveEm === 2 || s.headingSpaceAboveEm === 3 || s.headingSpaceAboveEm === 4.5
  return (
    <div className="flow" data-ui-state="ready">
      <div className="settings-tabs" role="tablist" aria-label="Settings">
        <button role="tab" aria-selected={pane === 'basic'} onClick={() => setPane('basic')}>Basic</button>
        <button role="tab" aria-selected={pane === 'clients'} onClick={() => setPane('clients')}>Clients</button>
        <button role="tab" aria-selected={pane === 'rules'} onClick={() => setPane('rules')}>Rules</button>
        <button role="tab" aria-selected={pane === 'admin'} onClick={() => setPane('admin')}>Admin</button>
      </div>
      {pane === 'basic' && (
        <section className="card">
          <p className="muted">These apply to every new book on this computer.</p>
          <div className="basic-switches">
            <label>
              <span>Default output</span>
              <select value={s.defaultProfile} onChange={(e) => update({ defaultProfile: e.target.value as HouseSettings['defaultProfile'] })}>
                <option value="accessible">Accessible e-book</option>
                <option value="standard">Standard e-book</option>
              </select>
            </label>
            <label>
              <span>Default book language</span>
              <select value={s.defaultLanguage} onChange={(e) => update({ defaultLanguage: e.target.value as HouseSettings['defaultLanguage'] })}>
                {LANGS.map(([code, name]) => (
                  <option key={code} value={code}>{name}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Space above chapter titles</span>
              <select value={String(s.headingSpaceAboveEm)} onChange={(e) => update({ headingSpaceAboveEm: Number(e.target.value) })}>
                {!headingSpaceKnown && <option value={String(s.headingSpaceAboveEm)}>Custom</option>}
                <option value="2">Compact</option>
                <option value="3">Normal</option>
                <option value="4.5">Large</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={s.clientWritesAlt} onChange={(e) => update({ clientWritesAlt: e.target.checked })} />
              <span>Client writes picture words</span>
              <small>Hide missing picture-word alerts when the client supplies descriptions separately</small>
            </label>
            <label className="check">
              <input type="checkbox" checked={s.cloudFix} onChange={(e) => toggleCloudFix(e.target.checked)} />
              <span>Allow optional online helper</span>
              <small>Off = everything stays on this computer. On = sends page text or pictures online only when you ask for an online suggestion.</small>
            </label>
          </div>
        </section>
      )}
      {pane === 'admin' && (
      <div className="admin-folds">
      <details className="flow-fold">
        <summary>Save, load, or reset settings</summary>
        <p className="muted">
          The house defaults under every client’s spec. Clients set their own rules in the <strong>House style</strong> step of each book; what they set there wins
          over these. Save the settings to a file to use them on another computer.
        </p>
        <div className="row">
          <button onClick={() => download(stringifyWithBytes(s, 2), 'house-settings.json', 'application/json')}>Save to a file</button>
          <label className="button">
            Load from a file
            <input type="file" accept=".json" hidden onChange={(e) => loadFile(e.target.files?.[0])} />
          </label>
          <button onClick={() => setConfirmReset(true)}>Reset to defaults</button>
          {saved && <span className="note small">{saved}</span>}
        </div>
      </details>

      <div className="admin-rule-search form">
        <label>
          <span>Find a rule</span>
          <input value={filter} placeholder="e.g. table, footnote, CSS" onChange={(e) => setFilter(e.target.value)} />
        </label>
      </div>

      <details className="flow-fold" open={filter.trim().length > 0 || undefined}>
        <summary>House rules ({RULES.length})</summary>
        <RuleList
          resolved={resolved}
          filter={filter}
          onSet={(r, v) => {
            if (!r.key) return
            if (r.key === 'cloudFix') { toggleCloudFix(Boolean(v ?? DEFAULT_SETTINGS.cloudFix)); return }
            update({ [r.key]: v ?? DEFAULT_SETTINGS[r.key] } as Partial<HouseSettings>)
          }}
        />
        {!s.houseCss && (
          <div className="row">
            <button onClick={() => update({ houseCss: HOUSE_CSS })}>Edit the built-in house stylesheet (CSS-02)</button>
          </div>
        )}
        <Help title="Accessibility rules in the house defaults">
          Accessibility rules (TBL-01, A11Y-01) default to the accessible choice. A client who wants otherwise changes them in his own spec and ticks the waiver there,
          so the record shows it was his decision.
        </Help>
      </details>

      <details className="flow-fold">
        <summary>Lines removed from the copyright page</summary>
        <p className="muted">Removed already, before the phrases of rule FM-01:</p>
        <Help title="Built-in list">
          <ul>
            {PRINT_ONLY_EXAMPLES.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Help>
      </details>

      <details className="flow-fold">
        <summary>Words shown to readers (16 languages)</summary>
        <p className="muted">Names of pages and menus that readers and screen readers see. Leave a field empty to use the default.</p>
        <label className="row small">
          Language
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {LANGS.map(([c, n]) => (
              <option key={c} value={c}>{n}</option>
            ))}
          </select>
        </label>
        <div className="form">
          {LABEL_KEYS.map((k) => (
            <label key={k}>
              <span>{LABEL_HELP[k] ?? k}</span>
              <input value={s.labels[lang]?.[k] ?? ''} placeholder={built[k]} onChange={(e) => setLabel(k, e.target.value)} />
            </label>
          ))}
        </div>
      </details>

      <details className="flow-fold">
        <summary>Optional online helper settings</summary>
        <div className="admin-subpanel">
          <h3>AI (Groq)</h3>
          <p className="muted">
            Optional. Matches a client’s free-form requirement file (Word, Excel) to the rules when keyword matching is not enough. Only the requirement text is sent to
            Groq, never the book. Get a free key at <code>console.groq.com/keys</code>. The key stays in this browser and is not saved in settings or spec files.
          </p>
          <div className="form">
            <label>
              <span>Groq API key</span>
              <input type="password" autoComplete="off" value={ai.apiKey} placeholder="gsk_…" onChange={(e) => (setAi({ ...ai, apiKey: e.target.value }), saveAiConfig({ ...ai, apiKey: e.target.value }))} />
            </label>
            <label>
              <span>Model</span>
              <select value={ai.model} onChange={(e) => (setAi({ ...ai, model: e.target.value }), saveAiConfig({ ...ai, model: e.target.value }))}>
                {GROQ_MODELS.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div className="admin-subpanel">
          <h3>Online fix</h3>
          <p className="muted">
            Files stay on this computer. The optional online helper is off unless you switch it on in Settings. When it is on, “Fix with AI” and picture drafting send page text and pictures to an online service. A saved API key does not send anything while this is off.
          </p>
          <label className="row small">
            <input type="checkbox" checked={s.cloudFix} onChange={(e) => toggleCloudFix(e.target.checked)} />
            <span>Allow the optional online fix (sends page text and pictures to an online service)</span>
          </label>
        </div>

        <div className="admin-subpanel">
          <h3>Picture descriptions</h3>
          <p className="muted">
            Optional. A vision model drafts a short description of each picture that does not have one yet. The picture and its caption are sent to the address below only when the online helper above is switched on.
            Groq is the default. OpenRouter, or any other OpenAI-compatible address, works too. The key stays in this browser and is never written into the book.
          </p>
          <div className="form">
            <label>
              <span>Provider</span>
              <select
                value={vision.baseUrl.includes('openrouter.ai') ? 'openrouter' : vision.baseUrl.includes('groq.com') ? 'groq' : 'custom'}
                onChange={(e) => {
                  const next = e.target.value === 'openrouter' ? { ...vision, baseUrl: OPENROUTER_BASE } : e.target.value === 'groq' ? { ...vision, baseUrl: GROQ_VISION_BASE, model: GROQ_VISION_MODEL } : vision
                  setVision(next)
                  saveVisionConfig(next)
                }}
              >
                <option value="groq">Groq</option>
                <option value="openrouter">OpenRouter</option>
                <option value="custom">Other</option>
              </select>
            </label>
            <label>
              <span>API base URL</span>
              <input value={vision.baseUrl} onChange={(e) => (setVision({ ...vision, baseUrl: e.target.value }), saveVisionConfig({ ...vision, baseUrl: e.target.value }))} />
            </label>
            <label>
              <span>Model</span>
              <input value={vision.model} onChange={(e) => (setVision({ ...vision, model: e.target.value }), saveVisionConfig({ ...vision, model: e.target.value }))} />
            </label>
            <label>
              <span>API key</span>
              <input type="password" autoComplete="off" value={vision.apiKey} placeholder="Stored in this browser only" onChange={(e) => (setVision({ ...vision, apiKey: e.target.value }), saveVisionConfig({ ...vision, apiKey: e.target.value }))} />
            </label>
          </div>
          <p className="muted">
            {s.cloudFix
              ? vision.apiKey.trim()
                ? 'The online helper is on. Picture descriptions are sent to the address above with the key saved in this browser.'
                : 'The online helper is on. With no key here, picture descriptions use the app’s online service.'
              : 'The optional online helper is off, so no pictures are sent, even with a key saved here. Switch it on under Online fix.'}
          </p>
        </div>
      </details>

      <details className="flow-fold">
        <summary>Client styles and decision record ({clients.length} styles · {log.length} records)</summary>
        <p className="muted">
          Each client’s own rules, and the record of every change, waiver and acceptance (who, when, and the exact spec). Records are never changed or deleted.
        </p>
        {clients.length === 0 ? (
          <p className="muted small">No client has set a spec yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="styles">
              <thead>
                <tr>
                  <th>Applies to</th>
                  <th>Rules set</th>
                  <th>Waivers</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={`${c.level}|${c.name}`}>
                    <td>{LEVEL_LABEL[c.level]}: <strong>{c.name}</strong></td>
                    <td className="num">{Object.keys(c.values).length}</td>
                    <td>{Object.keys(c.waivers).join(', ') || '—'}</td>
                    <td className="small">{new Date(c.updatedAt).toLocaleString()}</td>
                    <td>
                      <button
                        className="link"
                        onClick={() => download(specWorkbook({ client: c.level === 'client' ? c.name : '', book: c.level === 'book' ? c.name : '', resolved: resolveSpec(s, [c]), decisions: log.filter((d) => d.client === c.name || d.book === c.name) }), `spec-${c.name.replace(/\W+/g, '-')}.xlsx`, XLSX)}
                      >
                        Excel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="row">
          {store() instanceof BrowserStore && <button onClick={() => download((store() as BrowserStore).exportAll(), 'spec-records-backup.json', 'application/json')}>Back up all specs and records</button>}
        </div>
        {log.length > 0 && (
          <details className="advanced">
            <summary>Decision record ({log.length})</summary>
            <ul className="log">
              {log.slice(0, 200).map((d) => (
                <li key={d.id}>
                  <span className="muted small">{new Date(d.at).toLocaleString()} · {d.actor} · {d.action} · {d.client || '—'} / {d.book || '—'} · spec {d.specHash}</span> {d.detail}
                </li>
              ))}
            </ul>
          </details>
        )}
      </details>
      </div>
      )}
      {pane === 'clients' && <ClientSetups />}
      {pane === 'rules' && <RulesPane house={houseRules} />}
      {confirmReset && (
        <ConfirmDialog
          title="Are you sure?"
          message="This resets every house setting back to the factory defaults. You cannot undo this reset."
          confirmLabel="Yes, reset to defaults"
          cancelLabel="Cancel"
          tone="danger"
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => { setConfirmReset(false); update(DEFAULT_SETTINGS) }}
        />
      )}
      {confirmCloudFix && (
        <ConfirmDialog
          title="Turn on optional online helper?"
          message="When this is on, page text or pictures are sent online only when you ask for a suggestion. You can turn it off again anytime in Settings."
          confirmLabel="Turn on"
          cancelLabel="Cancel"
          tone="warn"
          onCancel={() => setConfirmCloudFix(false)}
          onConfirm={() => { setConfirmCloudFix(false); update({ cloudFix: true }) }}
        />
      )}
    </div>
  )
}
