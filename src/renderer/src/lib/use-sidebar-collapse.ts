import { useCallback, useEffect, useRef, useState } from 'react'

// Long enough that crossing the rail on the way somewhere else doesn't flash the sidebar open.
const REVEAL_DELAY_MS = 150
// Long enough to forgive a pointer that overshoots the panel's edge by a few pixels.
const HIDE_DELAY_MS = 300

export interface SidebarCollapse {
  collapsed: boolean
  // Collapsed, but slid out over the sheet because the user is hovering or tabbing through it.
  floating: boolean
  toggle: () => void
  containerRef: React.RefObject<HTMLDivElement | null>
  panelRef: React.RefObject<HTMLDivElement | null>
  railToggleRef: React.RefObject<HTMLButtonElement | null>
  brandToggleRef: React.RefObject<HTMLButtonElement | null>
  containerHandlers: {
    onPointerEnter: () => void
    onPointerLeave: () => void
    onFocus: (event: React.FocusEvent) => void
    onBlur: (event: React.FocusEvent) => void
    onKeyDown: (event: React.KeyboardEvent) => void
  }
}

function isInside(container: HTMLElement | null, target: EventTarget | null): boolean {
  return container !== null && target instanceof Node && container.contains(target)
}

// `holdOpen` keeps a collapsed sidebar slid out regardless of the pointer, while What's new rings
// a control inside it.
export function useSidebarCollapse({ holdOpen }: { holdOpen: boolean }): SidebarCollapse {
  const [collapsed, setCollapsed] = useState(() => window.api.getInitialSidebarCollapsed())
  const [revealed, setRevealed] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const railToggleRef = useRef<HTMLButtonElement | null>(null)
  const brandToggleRef = useRef<HTMLButtonElement | null>(null)
  const timerRef = useRef<number | undefined>(undefined)
  const pointerInsideRef = useRef(false)
  // Collapsing from the brand row leaves the pointer over the rail; it must leave once before a
  // hover may reveal the sidebar again, or the click would undo itself.
  const revealBlockedRef = useRef(false)
  // Set when a toggle had focus, so focus follows to the toggle that remains visible.
  const moveFocusRef = useRef(false)
  // Focus this hook moves itself must not count as the user tabbing into the rail.
  const quietFocusRef = useRef(false)

  const floating = collapsed && (revealed || holdOpen)

  const clearTimer = useCallback((): void => {
    window.clearTimeout(timerRef.current)
    timerRef.current = undefined
  }, [])

  const focusQuietly = useCallback((element: HTMLElement | null): void => {
    quietFocusRef.current = true
    element?.focus()
    quietFocusRef.current = false
  }, [])

  const hide = useCallback((): void => {
    clearTimer()
    // The panel turns inert when it hides; focus inside it would otherwise fall to <body>.
    if (isInside(panelRef.current, document.activeElement)) focusQuietly(railToggleRef.current)
    setRevealed(false)
  }, [clearTimer, focusQuietly])

  useEffect(() => clearTimer, [clearTimer])

  useEffect(() => {
    if (!moveFocusRef.current) return
    moveFocusRef.current = false
    focusQuietly((collapsed ? railToggleRef : brandToggleRef).current)
  }, [collapsed, focusQuietly])

  // A click on the sheet (or anywhere outside the rail and panel) puts the sidebar away at once.
  useEffect(() => {
    if (!floating || holdOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!isInside(containerRef.current, event.target)) hide()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [floating, holdOpen, hide])

  const toggle = useCallback((): void => {
    const next = !collapsed
    const active = document.activeElement
    moveFocusRef.current = active === railToggleRef.current || active === brandToggleRef.current
    clearTimer()
    setRevealed(false)
    revealBlockedRef.current = next && pointerInsideRef.current
    setCollapsed(next)
    void window.api.setSidebarCollapsed(next)
  }, [collapsed, clearTimer])

  const onPointerEnter = useCallback((): void => {
    pointerInsideRef.current = true
    if (!collapsed || revealBlockedRef.current) return
    clearTimer()
    timerRef.current = window.setTimeout(() => setRevealed(true), REVEAL_DELAY_MS)
  }, [collapsed, clearTimer])

  const onPointerLeave = useCallback((): void => {
    pointerInsideRef.current = false
    revealBlockedRef.current = false
    if (!collapsed) return
    clearTimer()
    timerRef.current = window.setTimeout(hide, HIDE_DELAY_MS)
  }, [collapsed, clearTimer, hide])

  // Keyboard only: a mouse click focuses rail buttons too, and hover already covers the mouse.
  const onFocus = useCallback(
    (event: React.FocusEvent): void => {
      if (!collapsed || quietFocusRef.current || !(event.target instanceof Element)) return
      if (!event.target.matches(':focus-visible')) return
      clearTimer()
      setRevealed(true)
    },
    [collapsed, clearTimer]
  )

  const onBlur = useCallback(
    (event: React.FocusEvent): void => {
      if (!collapsed || pointerInsideRef.current) return
      if (isInside(containerRef.current, event.relatedTarget)) return
      clearTimer()
      setRevealed(false)
    },
    [collapsed, clearTimer]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !floating || holdOpen) return
      // Claimed here so a detail view underneath doesn't also go Back on the same key.
      event.preventDefault()
      revealBlockedRef.current = pointerInsideRef.current
      focusQuietly(railToggleRef.current)
      hide()
    },
    [floating, holdOpen, hide, focusQuietly]
  )

  return {
    collapsed,
    floating,
    toggle,
    containerRef,
    panelRef,
    railToggleRef,
    brandToggleRef,
    containerHandlers: { onPointerEnter, onPointerLeave, onFocus, onBlur, onKeyDown }
  }
}
