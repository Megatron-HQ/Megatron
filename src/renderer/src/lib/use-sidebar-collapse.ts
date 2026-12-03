import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppSection } from '../../../shared/ipc'

// Long enough that crossing the rail on the way somewhere else doesn't push the sheet aside.
const REVEAL_DELAY_MS = 150
// Long enough to forgive a pointer that overshoots the panel's edge by a few pixels.
const HIDE_DELAY_MS = 300

export interface SidebarCollapse {
  collapsed: boolean
  // Collapsed, but out beside the rail because a section icon is hovered (or What's new holds it).
  floating: boolean
  // The section whose sidebar a hovered rail icon is showing; null shows the current section's.
  previewSection: AppSection | null
  toggle: () => void
  containerRef: React.RefObject<HTMLDivElement | null>
  panelRef: React.RefObject<HTMLDivElement | null>
  railToggleRef: React.RefObject<HTMLButtonElement | null>
  brandToggleRef: React.RefObject<HTMLButtonElement | null>
  containerHandlers: {
    onPointerEnter: () => void
    onPointerLeave: () => void
    onKeyDown: (event: React.KeyboardEvent) => void
  }
  railHandlers: {
    onSectionHover: (section: AppSection) => void
    onSectionHoverEnd: () => void
    onSettingsHover: () => void
  }
  onPanelPointerEnter: () => void
}

function isInside(container: HTMLElement | null, target: EventTarget | null): boolean {
  return container !== null && target instanceof Node && container.contains(target)
}

// Only the section icons reveal a collapsed sidebar, each its own; the logo, the rail's empty
// space and the Settings gear never do, and the gear puts it away. Keyboard focus never reveals
// it: Tab order runs through the whole rail before the panel, so a keyboard user pins instead.
// `holdOpen` keeps it out regardless of the pointer, while What's new rings a control inside it.
export function useSidebarCollapse({ holdOpen }: { holdOpen: boolean }): SidebarCollapse {
  const [collapsed, setCollapsed] = useState(() => window.api.getInitialSidebarCollapsed())
  const [previewSection, setPreviewSection] = useState<AppSection | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const railToggleRef = useRef<HTMLButtonElement | null>(null)
  const brandToggleRef = useRef<HTMLButtonElement | null>(null)
  // One timer, either a pending reveal or a pending hide; starting either cancels the other.
  const timerRef = useRef<number | undefined>(undefined)
  const pointerInsideRef = useRef(false)
  // Collapsing from the brand row leaves the pointer over the rail; it must leave once before a
  // hover may reveal the sidebar again, or the click would undo itself.
  const revealBlockedRef = useRef(false)
  // Set when a toggle had focus, so focus follows to the toggle that remains visible.
  const moveFocusRef = useRef(false)

  const revealed = previewSection !== null
  const floating = collapsed && (revealed || holdOpen)

  const clearTimer = useCallback((): void => {
    window.clearTimeout(timerRef.current)
    timerRef.current = undefined
  }, [])

  const hide = useCallback((): void => {
    clearTimer()
    // The panel turns inert when it hides; focus inside it would otherwise fall to <body>.
    if (isInside(panelRef.current, document.activeElement)) railToggleRef.current?.focus()
    setPreviewSection(null)
  }, [clearTimer])

  const scheduleHide = useCallback((): void => {
    clearTimer()
    timerRef.current = window.setTimeout(hide, HIDE_DELAY_MS)
  }, [clearTimer, hide])

  useEffect(() => clearTimer, [clearTimer])

  useEffect(() => {
    if (!moveFocusRef.current) return
    moveFocusRef.current = false
    ;(collapsed ? railToggleRef : brandToggleRef).current?.focus()
  }, [collapsed])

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
    setPreviewSection(null)
    revealBlockedRef.current = next && pointerInsideRef.current
    setCollapsed(next)
    void window.api.setSidebarCollapsed(next)
  }, [collapsed, clearTimer])

  const onPointerEnter = useCallback((): void => {
    pointerInsideRef.current = true
    // Back inside before a pending hide fired: keep the sidebar out.
    if (revealed) clearTimer()
  }, [revealed, clearTimer])

  const onPointerLeave = useCallback((): void => {
    pointerInsideRef.current = false
    revealBlockedRef.current = false
    if (!collapsed) return
    if (revealed) scheduleHide()
    else clearTimer()
  }, [collapsed, revealed, scheduleHide, clearTimer])

  const onSectionHover = useCallback(
    (section: AppSection): void => {
      if (!collapsed || revealBlockedRef.current) return
      clearTimer()
      // Already out: moving between icons swaps the sidebar at once.
      if (revealed) setPreviewSection(section)
      else timerRef.current = window.setTimeout(() => setPreviewSection(section), REVEAL_DELAY_MS)
    },
    [collapsed, revealed, clearTimer]
  )

  // Leaving an icon for the rail's empty space cancels a reveal that hasn't happened yet; a
  // sidebar already out stays, since the pointer may be on its way into it.
  const onSectionHoverEnd = useCallback((): void => {
    if (!revealed) clearTimer()
  }, [revealed, clearTimer])

  const onSettingsHover = useCallback((): void => {
    if (!collapsed) return
    if (revealed) scheduleHide()
    else clearTimer()
  }, [collapsed, revealed, scheduleHide, clearTimer])

  const onPanelPointerEnter = useCallback((): void => {
    if (revealed) clearTimer()
  }, [revealed, clearTimer])

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent): void => {
      if (event.key !== 'Escape' || !floating || holdOpen) return
      // Claimed here so a detail view underneath doesn't also go Back on the same key.
      event.preventDefault()
      revealBlockedRef.current = pointerInsideRef.current
      railToggleRef.current?.focus()
      hide()
    },
    [floating, holdOpen, hide]
  )

  return {
    collapsed,
    floating,
    previewSection: floating ? previewSection : null,
    toggle,
    containerRef,
    panelRef,
    railToggleRef,
    brandToggleRef,
    containerHandlers: { onPointerEnter, onPointerLeave, onKeyDown },
    railHandlers: { onSectionHover, onSectionHoverEnd, onSettingsHover },
    onPanelPointerEnter
  }
}
