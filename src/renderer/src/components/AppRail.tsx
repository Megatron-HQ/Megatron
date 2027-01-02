import { useEffect, useRef } from 'react'
import {
  BarChart3,
  Blocks,
  BrainCircuit,
  FolderGit2,
  LayoutDashboard,
  PanelLeftOpen,
  Plug,
  Settings,
  SlidersHorizontal,
  Workflow
} from 'lucide-react'
import { motion } from 'motion/react'
import appIcon from '../../../../build/icon-source/icon.svg'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useElementGlideHighlight } from '@/lib/use-glide-highlight'
import { SIDEBAR_SHORTCUT_ARIA, SIDEBAR_SHORTCUT_LABEL } from '@/lib/sidebar-shortcut'
import { cn } from '@/lib/utils'
import type { AppSection } from '../../../shared/ipc'

// Keep the section marks consistent with source badges and the Usage panel list.
const SECTIONS: { section: AppSection; label: string; Icon: typeof Blocks }[] = [
  { section: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { section: 'projects', label: 'Projects', Icon: FolderGit2 },
  { section: 'skills', label: 'Skills', Icon: BrainCircuit },
  { section: 'agents', label: 'Agents', Icon: Workflow },
  { section: 'plugins', label: 'Plugins', Icon: Blocks },
  { section: 'mcp', label: 'MCP servers', Icon: Plug },
  { section: 'configuration', label: 'Configuration', Icon: SlidersHorizontal },
  { section: 'usage', label: 'Usage', Icon: BarChart3 }
]

const RAIL_BUTTON =
  'relative flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring'

interface AppRailProps {
  section: AppSection
  onSectionChange: (section: AppSection) => void
  onOpenSettings: () => void
  updateNotice?: string | null
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  sidebarToggleRef: React.RefObject<HTMLButtonElement | null>
  // The section whose sidebar is out beside a collapsed rail, kept highlighted while it shows.
  previewSection: AppSection | null
  onSectionHover: (section: AppSection) => void
  onSectionHoverEnd: () => void
  onSettingsHover: () => void
}

export function AppRail({
  section,
  onSectionChange,
  onOpenSettings,
  updateNotice = null,
  sidebarCollapsed,
  onToggleSidebar,
  sidebarToggleRef,
  previewSection,
  onSectionHover,
  onSectionHoverEnd,
  onSettingsHover
}: AppRailProps): React.JSX.Element {
  const settingsLabel = updateNotice ? `Settings · ${updateNotice}` : 'Settings'
  const { containerRef, highlightRect, onItemHover, onMouseLeave, transition } =
    useElementGlideHighlight<HTMLElement>()
  const sectionButtonsRef = useRef(new Map<AppSection, HTMLButtonElement>())
  const pointerOnNavRef = useRef(false)
  // Collapsed, hovering a section icon slides its sidebar out to the right, exactly where these
  // tooltips open, so they would flash and vanish under it. The gear and logo never reveal it.
  const sectionTooltipClassName = cn(sidebarCollapsed && 'hidden')

  // The highlight names the section whose sidebar is out, even once the pointer is inside it.
  useEffect(() => {
    if (pointerOnNavRef.current) return
    if (previewSection) onItemHover(sectionButtonsRef.current.get(previewSection) ?? null)
    else onMouseLeave()
  }, [previewSection, onItemHover, onMouseLeave])

  return (
    <div className="relative z-10 flex w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-frame pb-2">
      {/* The logo's fixed slot, level with the sidebar's brand row, so section icons never move
          when the sidebar collapses. Collapsed, the logo is also the way back to pinned. */}
      <div className="flex h-14 shrink-0 items-center justify-center">
        {sidebarCollapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                ref={sidebarToggleRef}
                type="button"
                aria-label="Pin sidebar"
                aria-keyshortcuts={SIDEBAR_SHORTCUT_ARIA}
                onClick={onToggleSidebar}
                className={cn(
                  RAIL_BUTTON,
                  'group text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                )}
              >
                <img
                  src={appIcon}
                  alt=""
                  width={24}
                  height={24}
                  className="size-6 group-hover:hidden group-focus-visible:hidden"
                  draggable={false}
                />
                <PanelLeftOpen
                  aria-hidden="true"
                  className="hidden size-5 group-hover:block group-focus-visible:block"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Pin sidebar · {SIDEBAR_SHORTCUT_LABEL}</TooltipContent>
          </Tooltip>
        ) : (
          <img src={appIcon} alt="" width={24} height={24} className="size-6" draggable={false} />
        )}
      </div>

      <nav
        ref={containerRef}
        aria-label="Main navigation"
        className="relative flex flex-col items-center gap-1"
        onMouseEnter={() => (pointerOnNavRef.current = true)}
        onMouseLeave={() => {
          pointerOnNavRef.current = false
          if (previewSection) onItemHover(sectionButtonsRef.current.get(previewSection) ?? null)
          else onMouseLeave()
        }}
      >
        {highlightRect && (
          <motion.div
            className="pointer-events-none absolute z-0 rounded-md bg-accent"
            initial={false}
            animate={{
              top: highlightRect.top,
              left: highlightRect.left,
              width: highlightRect.width,
              height: highlightRect.height
            }}
            transition={transition}
          />
        )}
        {SECTIONS.map(({ section: itemSection, label, Icon }) => (
          <Tooltip key={itemSection}>
            <TooltipTrigger asChild>
              <button
                ref={(button) => {
                  if (button) sectionButtonsRef.current.set(itemSection, button)
                  else sectionButtonsRef.current.delete(itemSection)
                }}
                type="button"
                aria-label={label}
                aria-current={section === itemSection ? 'page' : undefined}
                onClick={() => onSectionChange(itemSection)}
                onMouseEnter={(event) => {
                  onItemHover(event.currentTarget)
                  onSectionHover(itemSection)
                }}
                onMouseLeave={onSectionHoverEnd}
                className={cn(
                  RAIL_BUTTON,
                  'z-10',
                  section === itemSection
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:text-accent-foreground'
                )}
              >
                <Icon aria-hidden="true" className="size-5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className={sectionTooltipClassName}>
              {label}
            </TooltipContent>
          </Tooltip>
        ))}
      </nav>

      <div className="mt-auto">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={settingsLabel}
              onClick={onOpenSettings}
              onMouseEnter={onSettingsHover}
              className={cn(
                RAIL_BUTTON,
                'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
              )}
            >
              <Settings aria-hidden="true" className="size-5" />
              {updateNotice && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-info"
                />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{settingsLabel}</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
