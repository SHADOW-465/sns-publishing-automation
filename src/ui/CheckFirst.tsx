import { useState } from 'react'
import { ROLES, ROLE_HELP, type Role, type StyleInfo } from '../engine/indesign/read.ts'
import { plainCard } from './plain-cards.ts'
import { targetId, keepStylePatch } from './needs.ts'
import { reviewList, rulesForTopic, acceptable, acceptAllIds, type CheckItem, type ReviewInput } from '../engine/review/confidence.ts'
import type { Spec } from '../engine/spec/session.ts'
import type { Rule, RuleValue } from '../engine/spec/rules.ts'
import { KIND } from './wizard.tsx'

// "Check these first": what the tool decided by itself and was not sure of, lowest confidence first. Each line
// carries the control that changes it, and — for a part of the book — the house rules that shape it, as a
// drop-down that can apply to this book only or to every book of the publisher.

const valueOf = (spec: Spec | undefined, r: Rule) => String((spec?.resolved.settings as unknown as Record<string, unknown> | undefined)?.[r.key as string] ?? '')

function RuleSelect({ rule, spec, onRule }: { rule: Rule; spec?: Spec; onRule: (id: string, level: 'book' | 'client', v: RuleValue) => void }) {
  const [scope, setScope] = useState<'book' | 'client'>('book')
  if (!rule.choices?.length) return null
  const from = spec?.resolved.from[rule.id]
  return (
    <div className="row small">
      <label title={rule.help}>
        {rule.title}{' '}
        <select value={valueOf(spec, rule)} onChange={(e) => onRule(rule.id, scope, rule.type === 'bool' ? e.target.value === 'true' : e.target.value)} aria-label={rule.title}>
          {rule.choices.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </label>
      <details>
        <summary className="small muted">Tech details</summary>
        <code className="tech-meta">{rule.id}</code>
      </details>
      <select value={scope} onChange={(e) => setScope(e.target.value as 'book' | 'client')} aria-label="Applies to">
        <option value="book">this book only</option>
        <option value="client" disabled={!spec?.layers.some((l) => l.level === 'client')}>every book of this publisher</option>
      </select>
      <span className="muted">{from && from.level !== 'default' ? `set by: ${from.level}${from.name ? ` (${from.name})` : ''}` : 'default'}</span>
    </div>
  )
}

export function CheckFirst({ input, review, setStyle, onType, onMeta, spec, onRule, standard, acked, onAck }: {
  input: ReviewInput
  /** same list the Next warning counts, so the two numbers cannot drift */
  review?: { items: CheckItem[]; sure: number; auto: number; banner: string[] }
  /** items a person accepted as they are (notes, pictures): they no longer block */
  acked?: Set<string>
  onAck?: (id: string) => void
  setStyle: (key: string, patch: Partial<StyleInfo>) => void
  onType: (index: number, type: string) => void
  onMeta: () => void
  spec?: Spec
  onRule: (id: string, level: 'book' | 'client', v: RuleValue) => void
  standard: boolean
}) {
  const { items, sure, auto, banner } = review ?? reviewList(input)
  const bulk = acceptAllIds(items, acked ?? new Set())
  const style = (k: string) => input.styles.find((s) => s.key === k)
  const control = (it: CheckItem) => {
    if (it.area === 'style') {
      const s = style(String(it.ref))!
      return (
        <><select value={s.role} onChange={(e) => setStyle(s.key, { role: e.target.value as Role, reason: 'chosen by the reviewer' })} aria-label={`Meaning of ${s.key}`}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_HELP[r]}</option>)}
        </select>
        {' '}<button onClick={() => setStyle(s.key, keepStylePatch(s.role))}>Keep as it is</button></>
      )
    }
    if (it.area === 'section') {
      return (
        <><select value={String(input.sections[Number(it.ref)].type)} onChange={(e) => onType(Number(it.ref), e.target.value)} aria-label="Kind of section">
          {Object.entries(KIND).filter(([k]) => k !== 'cover').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>{onAck && (acked?.has(it.id) ? <span className="muted small">kept as it is</span> : <button onClick={() => onAck(it.id)}>Keep as it is</button>)}</>
      )
    }
    if (it.area === 'meta') return <button onClick={onMeta}>Open Book details</button>
    if (acceptable(it) && onAck) return acked?.has(it.id) ? <span className="muted small">accepted as it is</span> : <button onClick={() => onAck(it.id)}>Accept as it is</button>
    return null
  }
  return (
    <section className="check-first" aria-label="Check these first">
      {banner.length > 0 && (
        <div className="err" role="alert">
          <strong>The book as a whole does not add up:</strong>
          <ul>{banner.map((m) => <li key={m}>{plainCard(m).title}</li>)}</ul>
        </div>
      )}
      <h3>Check these first</h3>
      <p className="muted small">
        {items.length ? `${items.length} thing${items.length === 1 ? '' : 's'} the tool was not sure about, least sure first.` : 'Nothing to check: the tool was sure of every decision.'} {sure} decision{sure === 1 ? '' : 's'} were clear-cut and are not listed.
        {auto > 0 ? ` ${auto} change${auto === 1 ? '' : 's'} were made automatically and are not in this list.` : ''}
      </p>
      {onAck && bulk.length > 1 && (
        <div className="row"><button onClick={() => bulk.forEach(onAck)}>Accept all {bulk.length} pictures, notes and sections as they are</button><span className="muted small">Styles and book details still need your choice.</span></div>
      )}
      <ol>
        {items.map((it) => (
          <li key={it.id} id={targetId(it.id)}>
            <span className={`flag ${it.confidence}`}>{it.confidence === 'low' ? 'not sure' : 'please look'}</span> <span className="muted small">{Math.round(it.score * 100)}%</span> <strong>{plainCard(it.title).title}</strong>
            <div className="muted small">{plainCard(it.why).title}</div>
            <div className="row">{control(it)}</div>
            {it.topic && (
              <details>
                <summary className="small">House rules for this part</summary>
                {rulesForTopic(it.topic, standard).map((r) => <RuleSelect key={r.id} rule={r} spec={spec} onRule={onRule} />)}
              </details>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
