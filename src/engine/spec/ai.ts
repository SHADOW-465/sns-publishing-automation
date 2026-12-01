// =============================================================================================
// Matching a client's free-form requirements to rules. No model runs and nothing leaves this computer:
// requirements are matched by their words (matchByKeywords in requirements.ts) or picked by hand.
// The hook for a later in-browser model is RequirementMatcher: pass one to matchRequirements and it takes over.
// =============================================================================================
import { RULES } from './rules.ts'
import { matchByKeywords, type Requirement, type Suggestion } from './requirements.ts'

/** The rule list as the model sees it: ID, meaning and allowed values, one line each. */
export function ruleCatalogue(): string {
  return RULES.filter((r) => r.type !== 'fixed').map((r) => {
    const values = r.type === 'choice' || r.type === 'multi' ? r.choices!.map(([v, l]) => `${v} (${l})`).join(' | ') : r.type === 'bool' ? 'true | false' : r.type === 'number' ? `number ${r.min}–${r.max} ${r.unit ?? ''}` : r.type === 'list' ? 'phrases separated by ;' : r.type === 'text' ? 'a short name' : 'CSS text'
    return `${r.id}: ${r.title}. ${r.help} Values: ${values}`
  }).join('\n')
}

/** A matcher that runs on this computer (a later in-browser model). It returns one suggestion per requirement, by: 'ai'. */
export type RequirementMatcher = (items: Requirement[]) => Promise<Suggestion[]>

/** The keyword rules, unless a local matcher is given. A matcher that fails leaves the keyword answer, never an error. */
export async function matchRequirements(items: Requirement[], matcher?: RequirementMatcher): Promise<Suggestion[]> {
  if (!matcher) return matchByKeywords(items)
  try {
    return await matcher(items)
  } catch {
    return matchByKeywords(items)
  }
}
