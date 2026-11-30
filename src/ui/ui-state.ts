// UI readiness markers for automated screenshots and browser QA:
// Automated checks MUST wait for `[data-ui-state="ready"]` and verify zero
// `.progress-card` / `.spinner` elements before taking screenshots.

export type UiState = 'idle' | 'loading' | 'ready' | 'error'

export function flowUiState({
  busy,
  error,
  ready,
}: {
  busy?: boolean
  error?: boolean
  ready?: boolean
}): UiState {
  if (busy) return 'loading'
  if (error) return 'error'
  if (ready) return 'ready'
  return 'idle'
}
