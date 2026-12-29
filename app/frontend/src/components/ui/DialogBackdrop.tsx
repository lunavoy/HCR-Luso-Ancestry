import { useEffect, useId, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const openDialogs: HTMLElement[] = []
let previousOverflow = ''
const focusableSelector = 'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

interface Props extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode
  onDismiss?: () => void
}

/** Shared dialog behavior: focus containment, Escape, scroll lock and restoration.
 * Portals prevent page-entry animations from clipping fixed overlays. Guard
 * dialogs can omit onDismiss while a save or destructive operation is pending.
 */
export function DialogBackdrop({ children, onDismiss, className = 'dialog-backdrop', ...props }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  const titleId = useId()

  useEffect(() => {
    const backdrop = ref.current!
    const dialog = backdrop.querySelector<HTMLElement>('.dialog') ?? backdrop
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.tabIndex = -1
    const heading = dialog.querySelector('h2')
    if (heading && !dialog.hasAttribute('aria-labelledby')) {
      heading.id ||= titleId
      dialog.setAttribute('aria-labelledby', heading.id)
    }
    for (const button of dialog.querySelectorAll('button')) {
      if (!button.textContent?.trim() && !button.hasAttribute('aria-label')) button.setAttribute('aria-label', button.getAttribute('title') || 'Fechar')
    }
    const targets = () => [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter(el => el.getClientRects().length > 0)
    if (!openDialogs.length) {
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    openDialogs.push(backdrop)
    ;(dialog.querySelector<HTMLElement>('[autofocus]') ?? targets()[0] ?? dialog).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (openDialogs.at(-1) !== backdrop) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        dismiss.current?.()
      }
      if (event.key === 'Tab') {
        const elements = targets(), first = elements[0], last = elements.at(-1)
        if (!first || (event.shiftKey && (document.activeElement === first || document.activeElement === dialog))) {
          event.preventDefault(); (last ?? dialog).focus()
        } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
          event.preventDefault(); first.focus()
        }
      }
    }
    const containFocus = (event: FocusEvent) => {
      if (openDialogs.at(-1) === backdrop && !dialog.contains(event.target as Node)) (targets()[0] ?? dialog).focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', containFocus)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', containFocus)
      const index = openDialogs.indexOf(backdrop)
      if (index >= 0) openDialogs.splice(index, 1)
      if (!openDialogs.length) document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus()
    }
  }, [titleId])

  return createPortal(<div {...props} ref={ref} className={className}>{children}</div>, document.body)
}
