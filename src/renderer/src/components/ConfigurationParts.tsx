import { useEffect, useId, useState } from 'react'
import { ChevronRight, Copy, FolderOpen } from 'lucide-react'
import { TextLink } from '@/components/TextLink'
import { cn } from '@/lib/utils'
import type { ConfigCopyTarget } from '../../../shared/config-inspector'

const ROW_BUTTON =
  'flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset'

export function Message({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  )
}

type FileAction = 'reveal' | 'copy'
const COPIED_MESSAGE_MS = 2_000
const ACTION_FAILURES: Record<FileAction, string> = {
  reveal: 'The file is no longer there.',
  copy: 'Could not copy. Refresh and try again.'
}

export function FileActions({
  project,
  path,
  copy
}: {
  project: string | null
  path: string
  // Absent when there is nothing to copy, such as a hidden value.
  copy?: ConfigCopyTarget
}): React.JSX.Element {
  const [failure, setFailure] = useState<FileAction | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [copied])

  async function run(action: FileAction, request: Promise<boolean>): Promise<void> {
    const succeeded = await request.catch(() => false)
    setFailure(succeeded ? null : action)
    setCopied(succeeded && action === 'copy')
  }

  return (
    <span className="flex shrink-0 items-center gap-3 text-[11px]">
      {failure && (
        <span role="alert" className="text-destructive">
          {ACTION_FAILURES[failure]}
        </span>
      )}
      {copy && (
        <>
          <span role="status" className="text-muted-foreground">
            {copied && 'Copied.'}
          </span>
          <TextLink
            onClick={() => void run('copy', window.api.copyConfigText(project, copy))}
            className="gap-1"
          >
            <Copy aria-hidden="true" className="size-3" />
            Copy
            <span className="sr-only">{copy.kind === 'rule' ? copy.rule : copy.key}</span>
          </TextLink>
        </>
      )}
      <TextLink
        onClick={() => void run('reveal', window.api.revealConfigSource(project, path))}
        title={path}
        className="gap-1"
      >
        <FolderOpen aria-hidden="true" className="size-3" />
        Reveal file
        <span className="sr-only">{path}</span>
      </TextLink>
    </span>
  )
}

export function DisclosureRow({
  summary,
  children
}: {
  summary: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        onClick={() => setExpanded((current) => !current)}
        className={ROW_BUTTON}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
        {summary}
      </button>
      {expanded && (
        <div id={panelId} className="flex flex-col gap-3 px-4 pt-1 pb-3 pl-10 text-[13px]">
          {children}
        </div>
      )}
    </li>
  )
}
