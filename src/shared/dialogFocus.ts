// Keep Tab inside overlays, then return focus to the control that opened them.
export function dialogFocus(node: HTMLElement, enabled = true) {
  if (!enabled) return
  const owner = document.activeElement
  const candidates = () => Array.from(node.querySelectorAll<HTMLElement>(
    'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex]'
  )).filter(el => el.tabIndex >= 0 && el.getClientRects().length && !el.closest('[inert]'))
  function trap(event: KeyboardEvent) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    const items = candidates()
    if (!items.length) {
      event.preventDefault()
      return
    }
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (i < 0 || (event.shiftKey ? i === 0 : i === items.length - 1)) {
      event.preventDefault()
      items[event.shiftKey ? items.length - 1 : 0].focus()
    }
  }
  const frame = requestAnimationFrame(() => candidates()[0]?.focus({ preventScroll: true }))
  document.addEventListener('keydown', trap, true)
  return {
    destroy() {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', trap, true)
      if (owner instanceof HTMLElement && owner.isConnected) owner.focus({ preventScroll: true })
    }
  }
}
