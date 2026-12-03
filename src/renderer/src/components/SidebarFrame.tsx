import { useCallback, useEffect } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AppBrand } from '@/components/AppBrand'
import { AppRail } from '@/components/AppRail'
import { ScreenTransition } from '@/components/ScreenTransition'
import { isSidebarShortcut } from '@/lib/sidebar-shortcut'
import { SIDEBAR_SLIDE } from '@/lib/transitions'
import { useSidebarCollapse } from '@/lib/use-sidebar-collapse'
import type { AppSection } from '../../../shared/ipc'

// Every section sidebar is this wide (their own w-[220px]); the slot makes room for it.
const SIDEBAR_WIDTH_PX = 220
const INSTANT = { duration: 0 } as const
// Radix marks its open dialogs this way: Settings, ⌘K, onboarding, and every confirm.
const OPEN_DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

interface SidebarFrameProps {
  // Keeps a collapsed sidebar out while What's new rings a control inside it.
  holdOpen: boolean
  section: AppSection
  onSectionChange: (section: AppSection) => void
  onOpenSettings: () => void
  updateNotice: string | null
  // A sidebar for any section: a hovered rail icon shows its own section's before it is chosen.
  renderSidebar: (section: AppSection) => React.ReactNode
}

// The rail and the section sidebar on the frame. The sidebar is one panel in every state, so its
// scroll position and tree survive collapsing, and whenever it shows, a slot beside the rail
// opens with it, so it pushes the sheet rather than covering it (Ledger-Lies-Flat: no shadow).
export function SidebarFrame({
  holdOpen,
  section,
  onSectionChange,
  onOpenSettings,
  updateNotice,
  renderSidebar
}: SidebarFrameProps): React.JSX.Element {
  const reduceMotion = useReducedMotion() === true
  const {
    collapsed,
    floating,
    previewSection,
    toggle,
    containerRef,
    panelRef,
    railToggleRef,
    brandToggleRef,
    containerHandlers,
    railHandlers,
    onPanelPointerEnter
  } = useSidebarCollapse({ holdOpen })

  // Pinning a previewed sidebar keeps that sidebar, so it takes its section's page with it.
  const toggleSidebar = useCallback((): void => {
    if (previewSection && previewSection !== section) onSectionChange(previewSection)
    toggle()
  }, [previewSection, section, onSectionChange, toggle])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Any open dialog owns the keyboard; the layout stays put underneath it.
      if (!isSidebarShortcut(event) || document.querySelector(OPEN_DIALOG_SELECTOR)) return
      event.preventDefault()
      toggleSidebar()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [toggleSidebar])

  const visible = !collapsed || floating
  const shownSection = previewSection ?? section
  const transition = reduceMotion ? INSTANT : SIDEBAR_SLIDE
  // Reduced motion keeps a fade for the panel and drops the slide.
  const panelTarget = reduceMotion
    ? { opacity: visible ? 1 : 0, x: 0 }
    : { opacity: 1, x: visible ? 0 : '-100%' }

  return (
    <div
      ref={containerRef}
      className="frame-surface relative z-20 flex shrink-0"
      {...containerHandlers}
    >
      <AppRail
        section={section}
        onSectionChange={onSectionChange}
        onOpenSettings={onOpenSettings}
        updateNotice={updateNotice}
        sidebarCollapsed={collapsed}
        onToggleSidebar={toggleSidebar}
        sidebarToggleRef={railToggleRef}
        previewSection={previewSection}
        {...railHandlers}
      />
      <motion.div
        aria-hidden
        className="shrink-0"
        initial={false}
        animate={{ width: visible ? SIDEBAR_WIDTH_PX : 0 }}
        transition={transition}
      />
      <motion.div
        ref={panelRef}
        inert={!visible}
        className="absolute inset-y-0 left-14 flex w-[220px] flex-col bg-frame"
        onPointerEnter={onPanelPointerEnter}
        initial={false}
        animate={
          visible
            ? { ...panelTarget, visibility: 'visible' }
            : { ...panelTarget, transitionEnd: { visibility: 'hidden' } }
        }
        transition={transition}
      >
        <AppBrand floating={floating} onToggleSidebar={toggleSidebar} toggleRef={brandToggleRef} />
        <ScreenTransition
          screenKey={shownSection}
          section={shownSection}
          depth={0}
          className="flex min-h-0 flex-1"
        >
          {renderSidebar(shownSection)}
        </ScreenTransition>
      </motion.div>
    </div>
  )
}
