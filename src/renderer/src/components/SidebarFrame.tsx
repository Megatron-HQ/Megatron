import { useEffect } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AppBrand } from '@/components/AppBrand'
import { AppRail } from '@/components/AppRail'
import { ScreenTransition } from '@/components/ScreenTransition'
import { isSidebarShortcut } from '@/lib/sidebar-shortcut'
import { SIDEBAR_SLIDE } from '@/lib/transitions'
import { useSidebarCollapse } from '@/lib/use-sidebar-collapse'
import { cn } from '@/lib/utils'
import type { AppSection } from '../../../shared/ipc'

// Every section sidebar is this wide (their own w-[220px]); the slot reserves it while pinned.
const SIDEBAR_WIDTH_PX = 220
const INSTANT = { duration: 0 } as const
// Radix marks its open dialogs this way: Settings, ⌘K, onboarding, and every confirm.
const OPEN_DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

interface SidebarFrameProps {
  // Keeps a collapsed sidebar slid out while What's new rings a control inside it.
  holdOpen: boolean
  section: AppSection
  onSectionChange: (section: AppSection) => void
  onOpenSettings: () => void
  updateNotice: string | null
  children: React.ReactNode
}

// The rail and the section sidebar on the frame. The sidebar is one panel in both states, so its
// scroll position and tree survive collapsing: pinned, a slot beside the rail makes room for it;
// collapsed, the slot closes and the panel slides out over the sheet only while revealed.
export function SidebarFrame({
  holdOpen,
  section,
  onSectionChange,
  onOpenSettings,
  updateNotice,
  children
}: SidebarFrameProps): React.JSX.Element {
  const reduceMotion = useReducedMotion() === true
  const {
    collapsed,
    floating,
    toggle,
    containerRef,
    panelRef,
    railToggleRef,
    brandToggleRef,
    containerHandlers
  } = useSidebarCollapse({ holdOpen })

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Any open dialog owns the keyboard; the layout stays put underneath it.
      if (!isSidebarShortcut(event) || document.querySelector(OPEN_DIALOG_SELECTOR)) return
      event.preventDefault()
      toggle()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [toggle])

  const visible = !collapsed || floating
  const transition = reduceMotion ? INSTANT : SIDEBAR_SLIDE
  // Reduced motion keeps a fade for the floating panel and drops the slide.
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
        onToggleSidebar={toggle}
        sidebarToggleRef={railToggleRef}
      />
      <motion.div
        aria-hidden
        className="shrink-0"
        initial={false}
        animate={{ width: collapsed ? 0 : SIDEBAR_WIDTH_PX }}
        transition={transition}
      />
      <motion.div
        ref={panelRef}
        inert={!visible}
        className={cn(
          'absolute inset-y-0 left-14 flex w-[220px] flex-col bg-frame',
          // Ledger-Lies-Flat: only the floating panel is above the page, so only it casts a shadow.
          floating && 'border-r border-border shadow-lg'
        )}
        initial={false}
        animate={
          visible
            ? { ...panelTarget, visibility: 'visible' }
            : { ...panelTarget, transitionEnd: { visibility: 'hidden' } }
        }
        transition={transition}
      >
        <AppBrand floating={floating} onToggleSidebar={toggle} toggleRef={brandToggleRef} />
        <ScreenTransition
          screenKey={section}
          section={section}
          depth={0}
          className="flex min-h-0 flex-1"
        >
          {children}
        </ScreenTransition>
      </motion.div>
    </div>
  )
}
