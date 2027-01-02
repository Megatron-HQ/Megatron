import { DisclosureRow, FileActions } from '@/components/ConfigurationParts'
import { FILE_COLUMNS, FileText, PathCell } from '@/components/InstructionFileParts'
import { TextLink } from '@/components/TextLink'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  autoMemoryNotices,
  describeIndex,
  describeNote,
  displayPath
} from '@/lib/instructions-view'
import { useShowAutoMemory } from '@/lib/use-instructions'
import { cn } from '@/lib/utils'
import type { AutoMemory, AutoMemoryFile } from '../../../shared/instructions'

type ShownAutoMemory = Extract<AutoMemory, { status: 'shown' }>

export function AutoMemorySection({
  memory,
  project,
  search,
  onManageFolders
}: {
  memory: AutoMemory
  project: string | null
  search: string
  onManageFolders: () => void
}): React.JSX.Element {
  const show = useShowAutoMemory()
  const isShown = memory.status === 'shown'
  return (
    <section aria-label="Auto-memory">
      <h3 className="flex items-center gap-2 border-b border-border bg-muted/50 px-4 py-1 text-xs font-medium">
        Auto-memory
        <span className="min-w-0 truncate font-normal text-muted-foreground">
          Notes Claude writes for itself about this project.
        </span>
        {/* One button for both, and never `disabled`, so it keeps the focus. */}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-disabled={show.isPending}
          onClick={() => {
            if (!show.isPending) show.mutate(!isShown)
          }}
          className="-mr-2 ml-auto shrink-0"
        >
          {isShown ? 'Hide' : 'Show'}
          <span className="sr-only"> auto-memory</span>
        </Button>
      </h3>
      {show.isError && (
        <p role="alert" className="px-4 pt-3 text-[13px] text-destructive">
          Could not save your choice. Try again.
        </p>
      )}
      {isShown ? (
        <Notes
          memory={memory}
          project={project}
          search={search}
          onManageFolders={onManageFolders}
        />
      ) : (
        <p className="px-4 py-3 text-[13px] text-muted-foreground">
          They can be personal, so Megatron doesn’t open them until you choose Show. Your choice
          covers every project.
        </p>
      )}
    </section>
  )
}

function Notes({
  memory,
  project,
  search,
  onManageFolders
}: {
  memory: ShownAutoMemory
  project: string | null
  search: string
  onManageFolders: () => void
}): React.JSX.Element {
  const { folder, use, access, index, notes } = memory
  const wanted = search.trim().toLowerCase()
  const isWanted = ({ path }: AutoMemoryFile): boolean =>
    displayPath(path, folder).toLowerCase().includes(wanted)
  return (
    <>
      <div className="flex flex-col gap-1.5 border-b border-border px-4 py-3 text-[13px]">
        {autoMemoryNotices(memory).map((notice) => (
          <p key={notice}>{notice}</p>
        ))}
        <div className="flex min-w-0 items-center gap-3">
          <span
            className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
            title={folder}
          >
            {folder}
          </span>
          {access === 'needs-access' && (
            <TextLink onClick={onManageFolders} className="ml-auto shrink-0 text-[11px]">
              Open Project folders
            </TextLink>
          )}
        </div>
      </div>
      <ul className="divide-y divide-border border-b border-border empty:hidden">
        {index && isWanted(index) && (
          <NoteRow
            file={index}
            folder={folder}
            project={project}
            description={describeIndex(use, index.isCut)}
            size={
              index.estimatedTokens === null
                ? null
                : `${index.estimatedTokens.toLocaleString()} tokens`
            }
            isCut={index.isCut && use === 'on'}
          />
        )}
        {notes.filter(isWanted).map((note) => (
          <NoteRow
            key={note.path}
            file={note}
            folder={folder}
            project={project}
            description={describeNote(use)}
            size={`${note.bytes.toLocaleString()} bytes`}
          />
        ))}
      </ul>
    </>
  )
}

function NoteRow({
  file,
  folder,
  project,
  description,
  size,
  isCut = false
}: {
  file: AutoMemoryFile
  folder: string
  project: string | null
  description: { when: string; text: string }
  size: string | null
  isCut?: boolean
}): React.JSX.Element {
  return (
    <DisclosureRow
      summary={
        <span className={cn('grid min-w-0 flex-1 items-center gap-4', FILE_COLUMNS)}>
          <PathCell path={file.path} shownPath={displayPath(file.path, folder)} />
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-xs text-muted-foreground">
              <span className="sr-only">, </span>
              {description.when}
            </span>
            {isCut && (
              <Badge
                variant="outline"
                className="-my-1 shrink-0 text-[11px] font-normal text-warning"
              >
                <span className="sr-only">, </span>
                Cut short
              </Badge>
            )}
          </span>
          <span className="col-span-2 truncate text-right text-xs text-muted-foreground tabular-nums">
            {size && <span className="sr-only">, </span>}
            {size}
          </span>
        </span>
      }
    >
      <p>{description.text}</p>
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span
          className="min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text"
          title={file.path}
        >
          {file.path}
        </span>
        <FileActions project={project} path={file.path} />
      </div>
      <FileText project={project} path={file.path} />
    </DisclosureRow>
  )
}
