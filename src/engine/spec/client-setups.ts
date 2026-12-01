// Client setups: add, view, duplicate and delete the client layers the Settings screen lists. Rules are edited with setRule (session.ts)
// on the layer openSpec opens; fonts here. Shipped profiles (src/clients/*.json) are never removed: editing one saves an overlay under
// the same name, and deleting the overlay brings the shipped profile back. A brand-new client is simply removed.
import { CLIENT_FILES } from '../../clients/index.ts'
import { houseSettings, type FontFileSet } from '../settings.ts'
import { emptyLayer, specHash, type Layer } from './layers.ts'
import { bundledLayer, type ClientFile } from './clients.ts'
import { resolveSpec } from './session.ts'
import { store } from './store.ts'

export interface ClientSetup {
  name: string
  /** a profile that ships with the tool */
  shipped: boolean
  /** the layer saved in this browser / store (an overlay when `shipped`) */
  saved?: Layer
  /** what a build uses: the saved layer, else the shipped one */
  layer: Layer
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export async function listClientSetups(files: ClientFile[] = CLIENT_FILES): Promise<ClientSetup[]> {
  const saved = await store().listLayers('client')
  const out: ClientSetup[] = files.map((f) => {
    const mine = saved.find((l) => same(l.name, f.name))
    return { name: f.name, shipped: true, saved: mine, layer: mine ?? bundledLayer('client', f.name, files)! }
  })
  for (const l of saved) if (!files.some((f) => same(f.name, l.name))) out.push({ name: l.name, shipped: false, saved: l, layer: l })
  return out
}

const log = (name: string, detail: string, layer: Layer, actor: string) =>
  store().addDecision({ actor: actor || '(no name)', action: 'change', client: name, book: '', detail, specHash: specHash(resolveSpec(houseSettings(), [layer]).settings) })

const taken = async (name: string, files: ClientFile[]) => files.some((f) => same(f.name, name)) || (await store().listLayers('client')).some((l) => same(l.name, name))

export async function createClient(name: string, match: string, actor: string, files: ClientFile[] = CLIENT_FILES): Promise<Layer> {
  const n = name.trim()
  if (!n) throw new Error('Type a name for the client first.')
  if (await taken(n, files)) throw new Error(`There is already a client called “${n}”. Pick another name, or edit that one.`)
  const layer = { ...emptyLayer('client', n), ...(match.trim() ? { match: match.trim() } : {}) }
  await store().saveLayer(layer)
  await log(n, `Client setup “${n}” added${layer.match ? ` (also known as “${layer.match}”)` : ''}.`, layer, actor)
  return layer
}

/** A copy of a client's values, rules and fonts under a new name; the original is untouched. */
export async function duplicateClient(from: string, name: string, actor: string, files: ClientFile[] = CLIENT_FILES): Promise<Layer> {
  const n = name.trim()
  if (!n) throw new Error('Type a name for the copy first.')
  if (await taken(n, files)) throw new Error(`There is already a client called “${n}”. Pick another name.`)
  const src = (await store().getLayer('client', from)) ?? bundledLayer('client', from, files)
  if (!src) throw new Error(`There is no client called “${from}” to copy.`)
  const layer: Layer = { ...structuredClone(src), name: n, updatedAt: new Date().toISOString() }
  await store().saveLayer(layer)
  await log(n, `Client setup “${n}” made as a copy of “${from}”.`, layer, actor)
  return layer
}

export type DeleteResult = 'removed' | 'reverted' | 'built-in'

/** Remove what is saved for a client. A shipped profile comes back as shipped ('reverted'); with nothing saved it cannot go ('built-in'). */
export async function deleteClient(name: string, actor: string, files: ClientFile[] = CLIENT_FILES): Promise<DeleteResult> {
  const shipped = files.some((f) => same(f.name, name))
  const had = await store().deleteLayer('client', name)
  if (!had) return shipped ? 'built-in' : 'removed'
  await log(name, shipped ? `Saved changes to “${name}” removed: the profile that ships with the tool applies again.` : `Client setup “${name}” deleted.`, emptyLayer('client', name), actor)
  return shipped ? 'reverted' : 'removed'
}

export interface FontPatch { fontMap?: Record<string, string>; fontFiles?: Record<string, FontFileSet> }

/** Save a client's font choices (fallback per PDF font, real font files). The first save on a shipped profile creates its overlay. */
export async function saveClientFonts(name: string, patch: FontPatch, actor: string, files: ClientFile[] = CLIENT_FILES): Promise<Layer> {
  const base = (await store().getLayer('client', name)) ?? bundledLayer('client', name, files) ?? emptyLayer('client', name)
  const layer: Layer = { ...base, ...(patch.fontMap ? { fontMap: patch.fontMap } : {}), ...(patch.fontFiles ? { fontFiles: patch.fontFiles } : {}) }
  for (const k of ['fontMap', 'fontFiles'] as const) if (layer[k] && !Object.keys(layer[k]!).length) delete layer[k]
  await store().saveLayer(layer)
  const mapped = Object.keys(layer.fontMap ?? {}).length
  const real = Object.keys(layer.fontFiles ?? {}).length
  await log(name, `Fonts for “${name}”: ${mapped} fallback choice(s), ${real} real font(s) supplied.`, layer, actor)
  return layer
}
