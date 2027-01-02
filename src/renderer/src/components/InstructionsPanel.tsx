import { useState } from 'react'
import { DisclosureRow, FileActions } from '@/components/ConfigurationParts'
import { MarkdownView } from '@/components/MarkdownView'
import { TextLink } from '@/components/TextLink'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { SCOPE_LABELS } from '@/lib/config-view'
import {
  describeProblem,
  displayPath,
  GROUP_TITLES,
  groupByLoad,
  KIND_LABELS,
  loadReason,
  loadSummary,
  matchesSearch,
  NO_TEXT,
  problemTag,
  splitPath,
  type InstructionSection
} from '@/lib/instructions-view'
import { isMarkdownFile, splitFrontmatter } from '@/lib/markdown'
import { useInstructionText } from '@/lib/use-instructions'
import { cn } from '@/lib/utils'
import type { InstructionFile, InstructionsReport } from '../../../shared/instructions'

const FILE_COLUMNS = 'grid-cols-[minmax(0,6fr)_minmax(0,5fr)_3.5rem_5.5rem]'
const PLAIN_TEXT = 'font-mono text-xs break-words whitespace-pre-wrap select-text'

export function InstructionsPanel({
  report,
  onManageFolders,
  onOpenProject
}: {
  report: InstructionsReport
  onManageFolders: () => void
  // Absent for the user's own files, and for a folder without a page of its own.
  onOpenProject?: () => void
}): React.JSX.Element {
  const [search, setSearch] = useState('')
  const { projectPath, files } = report
  const shown = files.filter((file) => matchesSearch(file, projectPath, search))
  return (
    <>
      <section aria-label="About these files" className="border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-80 text-[13px] text-muted-foreground">
            Files that tell Claude how to work here. They add up: none replaces another.
          </p>
          {onOpenProject && (
            <TextLink onClick={onOpenProject} className="shrink-0 text-[13px]">
              Open project page
            </TextLink>
          )}
        </div>
        {report.unreadAbove !== null && (
          <div role="status" className="mt-2 flex min-w-0 items-baseline gap-3 text-[13px]">
            <p className="min-w-0 break-words">
              Claude Code also reads files in the folders above. Megatron may not read{' '}
              <span className="font-mono text-xs select-text">{report.unreadAbove}</span>
            </p>
            <TextLink onClick={onManageFolders} className="ml-auto shrink-0 text-[11px]">
              Open Project folders
            </TextLink>
          </div>
        )}
        {!report.isComplete && (
          <p role="status" className="mt-2 text-[13px]">
            Something couldn’t be read or searched to the end, so this page may be missing files.
          </p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Not shown: organization-managed instructions, auto-memory, and folders added for one
          session. Tokens are estimates from file size; <code className="font-mono">/context</code>{' '}
          measures them.
        </p>
      </section>
      {files.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          {report.isComplete ? 'No instruction files here.' : 'No instruction files could be read.'}
        </p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
            <Input
              type="search"
              aria-label="Search instruction files"
              placeholder="Search files…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-7 w-full max-w-60 text-[12px]"
            />
            <span role="status" className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {search.trim()
                ? `${shown.length.toLocaleString()} of ${files.length.toLocaleString()} files match`
                : `${files.length.toLocaleString()} ${files.length === 1 ? 'file' : 'files'}`}
            </span>
          </div>
          {groupByLoad(shown).map((section) => (
            <FileGroup
              key={section.group}
              section={section}
              project={projectPath}
              onManageFolders={onManageFolders}
            />
          ))}
        </>
      )}
    </>
  )
}

function FileGroup({
  section: { group, files: members, estimatedTokens },
  project,
  onManageFolders
}: {
  section: InstructionSection
  project: string | null
  onManageFolders: () => void
}): React.JSX.Element {
  const { title, hint } = GROUP_TITLES[group]
  return (
    <section aria-label={title}>
      <h3 className="flex items-baseline gap-2 border-b border-border bg-muted/50 px-4 py-1.5 text-xs font-medium">
        {title}
        <span className="font-mono text-muted-foreground tabular-nums">
          {members.length.toLocaleString()}
        </span>
        <span className="min-w-0 truncate font-normal text-muted-foreground">{hint}</span>
        {group === 'start' && (
          <span className="ml-auto shrink-0 font-normal text-muted-foreground tabular-nums">
            About {estimatedTokens.toLocaleString()} tokens
          </span>
        )}
      </h3>
      <ul className="divide-y divide-border border-b border-border">
        {members.map((file) => (
          <FileRow
            key={file.path}
            file={file}
            project={project}
            onManageFolders={onManageFolders}
          />
        ))}
      </ul>
    </section>
  )
}

function FileRow({
  file,
  project,
  onManageFolders
}: {
  file: InstructionFile
  project: string | null
  onManageFolders: () => void
}): React.JSX.Element {
  const tag = problemTag(file.problems)
  const shownPath = displayPath(file.path, project)
  const [folder, name] = splitPath(shownPath)
  const summary = loadSummary(file, project)
  const facts: [string, string | null, boolean][] = [
    ['Kind', KIND_LABELS[file.kind], false],
    [
      'Imported by',
      file.importedBy.map((path) => displayPath(path, project)).join(', ') || null,
      true
    ],
    [
      'Size',
      file.characters === null
        ? null
        : `${file.characters.toLocaleString()} characters, about ${(file.estimatedTokens ?? 0).toLocaleString()} tokens`,
      false
    ]
  ]
  return (
    <DisclosureRow
      summary={
        <span className={cn('grid min-w-0 flex-1 items-center gap-4', FILE_COLUMNS)}>
          <span className="flex min-w-0 font-mono text-xs" title={file.path}>
            <span className="sr-only">{shownPath}</span>
            <span aria-hidden="true" className="min-w-0 truncate">
              {folder}
            </span>
            <span aria-hidden="true" className="max-w-full shrink-0 truncate">
              {name}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            {summary && (
              <span
                title={summary}
                className={cn(
                  'truncate text-xs',
                  file.load.when === 'matching-file' ? 'font-mono' : 'text-muted-foreground'
                )}
              >
                <span className="sr-only">, </span>
                {summary}
              </span>
            )}
            {/* Keeps a row with a pill as tall as one without. */}
            {tag && (
              <Badge
                variant="outline"
                className={cn(
                  '-my-1 shrink-0 text-[11px] font-normal',
                  tag.isBroken ? 'text-warning' : 'text-muted-foreground'
                )}
              >
                <span className="sr-only">, </span>
                {tag.text}
              </Badge>
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            <span className="sr-only">, from </span>
            {SCOPE_LABELS[file.scope]}
          </span>
          <span className="truncate text-right text-xs text-muted-foreground tabular-nums">
            {file.estimatedTokens !== null && (
              <>
                <span className="sr-only">, about </span>
                {file.estimatedTokens.toLocaleString()} tokens
              </>
            )}
          </span>
        </span>
      }
    >
      <p>{loadReason(file, project)}</p>
      {file.problems.map((problem) => (
        <p key={`${problem.code} ${'path' in problem ? problem.path : ''}`}>
          {describeProblem(problem, project)}
        </p>
      ))}
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {facts.map(
          ([label, text, isPath]) =>
            text !== null && (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className={cn('break-words select-text', isPath && 'font-mono')}>{text}</dd>
              </div>
            )
        )}
      </dl>
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span
          className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
          title={file.path}
        >
          {file.path}
        </span>
        {file.status === 'needs-access' ? (
          <TextLink onClick={onManageFolders} className="shrink-0 text-[11px]">
            Open Project folders
          </TextLink>
        ) : (
          <FileActions project={project} path={file.path} />
        )}
      </div>
      {file.characters !== null && file.characters > 0 && (
        <FileText project={project} path={file.path} />
      )}
    </DisclosureRow>
  )
}

function FileText({ project, path }: { project: string | null; path: string }): React.JSX.Element {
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
