// Signed-in name is used automatically; the Start screen no longer explains the law.
// Node strips types in .ts files but not JSX, so actorName is run from its SpecStep source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setSignedInUser, signedInName } from '../src/auth/user.ts'

const specSrc = readFileSync(new URL('../src/ui/SpecStep.tsx', import.meta.url), 'utf8')
const sliceStart = specSrc.indexOf("const NAME_KEY = 'automation:actor'")
const sliceEnd = specSrc.indexOf('export function SpecStep')
if (sliceStart < 0 || sliceEnd < sliceStart) throw new Error('actorName was not found in SpecStep')
const prelude = specSrc.slice(sliceStart, sliceEnd).replace(/^export /gm, '')
const loaded = new Function('signedInName', `${prelude}\nreturn { actorName, hasSignedInName }`)(signedInName) as {
  actorName: () => string
  hasSignedInName: () => boolean
}
const { actorName, hasSignedInName } = loaded

const NAME_KEY = 'automation:actor'

test('signedInName is empty until set, then the trimmed name, then empty again', () => {
  setSignedInUser(null)
  assert.equal(signedInName(), '')
  assert.equal(hasSignedInName(), false)
  setSignedInUser('  Maria Lopez  ')
  assert.equal(signedInName(), 'Maria Lopez')
  assert.equal(hasSignedInName(), true)
  setSignedInUser('Maria Lopez')
  assert.equal(signedInName(), 'Maria Lopez')
  setSignedInUser(null)
  assert.equal(signedInName(), '')
  assert.equal(hasSignedInName(), false)
})

test('actorName prefers the signed-in name and falls back to the saved local name', () => {
  const mem = new Map<string, string>([[NAME_KEY, 'Saved Person']])
  const prev = globalThis.localStorage
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, v),
      removeItem: (k: string) => mem.delete(k),
    },
  })
  try {
    setSignedInUser(null)
    assert.equal(actorName(), 'Saved Person')
    setSignedInUser('Maria Lopez')
    assert.equal(actorName(), 'Maria Lopez')
    setSignedInUser(null)
    assert.equal(actorName(), 'Saved Person')
  } finally {
    setSignedInUser(null)
    Object.assign(globalThis, { localStorage: prev })
  }
})

test('the Start screen no longer shows the accessibility essay', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.equal(app.includes('European Accessibility Act'), false)
  assert.equal(app.includes('className="how"'), false)
  assert.equal(app.includes('className="hero"'), false)
  assert.match(app, /Make a finished e-book or accessible PDF/)
  assert.match(app, /Just check an e-book/)
  assert.match(app, /onClick=\{\(\) => onPick\('check'\)\}/)
  assert.match(specSrc, /signedInName\(\) \|\| localStorage\.getItem\(NAME_KEY\) \|\| ''/)
  assert.match(specSrc, /export const hasSignedInName = \(\) => !!signedInName\(\)/)
})

test('the Start screen title and lede share one block so no empty essay row remains', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  const home = app.slice(app.indexOf('className="home"'), app.indexOf('<AddBookStep'))
  assert.match(home, /<header className="home-lead">\s*<h1>Make a finished e-book or accessible PDF<\/h1>\s*<p className="muted">/)
  assert.equal(home.includes('<ol'), false)
  assert.equal(home.includes('className="how"'), false)
  assert.equal(home.includes('className="hero"'), false)
  assert.match(css, /\.home-lead h1 \{ margin: 0 0 6px;/)
  assert.match(css, /\.home-lead p \{ margin: 0;/)
  assert.match(css, /\.home > \.simple-steps \{ margin: 0; \}/)
})
