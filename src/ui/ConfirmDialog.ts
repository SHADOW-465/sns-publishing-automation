// "Are you sure?" before a destructive action. Written with createElement (no JSX) so the Node tests can render it
// in jsdom without a build step. Cancel takes focus: the safe choice is the one a stray keypress hits.
import { createElement as h, useEffect, useRef } from 'react'

export interface ConfirmDialogProps {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'danger' | 'warn'
  onConfirm: () => void
  onCancel: () => void
}

/** Modal: focus starts on Cancel, Escape or the backdrop cancels, Tab stays on the two buttons. Neither button is disabled. */
export function ConfirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'danger', onConfirm, onCancel }: ConfirmDialogProps) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.querySelector<HTMLElement>('[data-first]')?.focus()
    return () => before?.focus?.()
  }, [])
  const onKey = (e: { key: string; shiftKey: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
      return
    }
    if (e.key !== 'Tab' || !box.current) return
    const f = [...box.current.querySelectorAll<HTMLElement>('button')]
    if (!f.length) return
    e.preventDefault()
    const i = f.indexOf(document.activeElement as HTMLElement)
    const next = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : i < 0 || i >= f.length - 1 ? 0 : i + 1
    f[next].focus()
  }
  return h('div', { className: 'confirm-backdrop', onMouseDown: (e: { target: unknown; currentTarget: unknown }) => e.target === e.currentTarget && onCancel() },
    h('div', { ref: box, className: `confirm-dialog ${tone}`, role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-desc', onKeyDown: onKey, 'data-testid': 'confirm-dialog' },
      h('h2', { id: 'confirm-title' }, title),
      h('p', { id: 'confirm-desc' }, message),
      h('div', { className: 'confirm-actions' },
        h('button', { type: 'button', className: 'ghost', 'data-first': true, onClick: onCancel }, cancelLabel),
        h('button', { type: 'button', className: tone, onClick: onConfirm }, confirmLabel),
      ),
    ),
  )
}
