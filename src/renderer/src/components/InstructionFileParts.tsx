import { MarkdownView } from '@/components/MarkdownView'
import { Skeleton } from '@/components/ui/skeleton'
import { displayPath, NO_TEXT, splitPath } from '@/lib/instructions-view'
import { isMarkdownFile, splitFrontmatter } from '@/lib/markdown'
import { useInstructionText } from '@/lib/use-instructions'
import { cn } from '@/lib/utils'

export const FILE_COLUMNS = 'grid-cols-[minmax(0,6fr)_minmax(0,5fr)_3.5rem_5.5rem]'
const PLAIN_TEXT = 'font-mono text-xs break-words whitespace-pre-wrap select-text'

export function PathCell({
  path,
  shownPath
}: {
  path: string
  shownPath: string
}): React.JSX.Element {
  const [folder, name] = splitPath(shownPath)
  return (
    <span className="flex min-w-0 font-mono text-xs" title={path}>
      <span className="sr-only">{shownPath}</span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {folder}
      </span>
      <span aria-hidden="true" className="max-w-full shrink-0 truncate">
        {name}
      </span>
    </span>
  )
}

export function FileText({
  project,
  path
}: {
  project: string | null
  path: string
}): React.JSX.Element {
  const { data, isError } = useInstructionText(project, path)
  if (isError) return <p className="text-muted-foreground">{NO_TEXT.unreadable}</p>
  if (data === undefined) return <Skeleton className="h-24 w-full" />
  if (data.status !== 'read') return <p className="text-muted-foreground">{NO_TEXT[data.status]}</p>
  return (
    <div
      role="region"
      aria-label={`Text of ${displayPath(path, project)}`}
      tabIndex={0}
      className="max-h-96 max-w-[820px] overflow-y-auto rounded-md border border-border px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {isMarkdownFile(path) ? (
        <MarkdownText text={data.text} />
      ) : (
        <pre className={PLAIN_TEXT}>{data.text}</pre>
      )}
    </div>
  )
}

// The settings block stays visible: a rule's `paths` decides when it loads.
function MarkdownText({ text }: { text: string }): React.JSX.Element {
  const { frontmatter, body } = splitFrontmatter(text)
  return (
    <>
      {frontmatter !== null && (
        <pre className={cn(PLAIN_TEXT, 'mb-3 text-muted-foreground')}>
          {`---\n${frontmatter}\n---`}
        </pre>
      )}
      {/* MarkdownView would take a second leading `---` for settings too. */}
      <MarkdownView
        content={`\n${body}`}
        currentPath=""
        files={[]}
        onSelectFile={() => undefined}
      />
    </>
  )
}
