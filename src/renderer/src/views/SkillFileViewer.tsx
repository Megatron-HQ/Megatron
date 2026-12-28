import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { TextLink } from '@/components/TextLink'
import { ArrowLeft, Search } from 'lucide-react'
import { FileTree } from '@/components/FileTree'
import { GlideTitle } from '@/components/GlideTitle'
import { LintFindingsPanel } from '@/components/LintFindingsPanel'
import { MarkdownView } from '@/components/MarkdownView'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TREE_WIDTH_MAX, TREE_WIDTH_MIN, TREE_WIDTH_STEP } from '@/lib/file-tree'
import { isMarkdownFile } from '@/lib/markdown'
import { getSkillDisplayName } from '@/lib/source-name'
import { skillTitleGlideId, useSettle } from '@/lib/transitions'
import { cn } from '@/lib/utils'
import type { SkillRow } from '../../../shared/ipc'

interface SkillFileViewerProps {
  skillId: number
  // The list's row for this skill, so the header (and its title glide) renders before the query.
  summary?: SkillRow
  treeWidth: number
  onTreeWidthChange: (width: number) => void
  onBack: () => void
}

export function SkillFileViewer({
  skillId,
  summary,
  treeWidth,
  onTreeWidthChange,
  onBack
}: SkillFileViewerProps): React.JSX.Element {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['skill-files', skillId],
    queryFn: () => window.api.openSkill(skillId)
  })

  const files = useMemo(() => data?.files ?? [], [data])
  const findings = useMemo(() => data?.findings ?? [], [data])
  const [explicitSelection, setExplicitSelection] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const settle = useSettle(isPending)

  const selectedFile = useMemo(() => {
    if (explicitSelection !== null) {
      return files.find((f) => f.relativePath === explicitSelection) ?? null
    }
    return files.find((f) => f.relativePath === 'SKILL.md') ?? files[0] ?? null
  }, [files, explicitSelection])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (searchQuery) {
        setSearchQuery('')
        return
      }
      onBack()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onBack, searchQuery])

  const draggingRef = useRef(false)
  const dragStartRef = useRef({ x: 0, width: treeWidth })

  const handleDividerPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      draggingRef.current = true
      dragStartRef.current = { x: event.clientX, width: treeWidth }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [treeWidth]
  )

  const handleDividerPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (!draggingRef.current) return
      const delta = event.clientX - dragStartRef.current.x
      const next = Math.min(
        TREE_WIDTH_MAX,
        Math.max(TREE_WIDTH_MIN, dragStartRef.current.width + delta)
      )
      onTreeWidthChange(next)
    },
    [onTreeWidthChange]
  )

  const handleDividerPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    draggingRef.current = false
    event.currentTarget.releasePointerCapture(event.pointerId)
  }, [])

  const handleDividerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onTreeWidthChange(Math.max(TREE_WIDTH_MIN, treeWidth - TREE_WIDTH_STEP))
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        onTreeWidthChange(Math.min(TREE_WIDTH_MAX, treeWidth + TREE_WIDTH_STEP))
      }
    },
    [onTreeWidthChange, treeWidth]
  )

  const titleSkill = data?.skill ?? summary
  if (isPending || isError || !data) {
    const status = isPending ? (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
    ) : isError ? (
      <div
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <p>Could not load these files.</p>
        <TextLink onClick={() => void refetch()}>Retry</TextLink>
        <TextLink onClick={onBack}>Back</TextLink>
      </div>
    ) : (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm font-medium">Skill not found</p>
        <p className="max-w-[320px] text-sm text-muted-foreground">
          It may have been removed since the last scan.
        </p>
        <Button
          onClick={onBack}
          className="mt-2 bg-accent-lime text-accent-lime-foreground hover:bg-accent-lime hover:opacity-90"
        >
          Back
        </Button>
      </div>
    )
    if (!titleSkill) return status
    return (
      <div className="flex flex-1 flex-col overflow-hidden">
        <FilesHeader skill={titleSkill} onBack={onBack} />
        {status}
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <FilesHeader skill={data.skill} onBack={onBack} />

      <motion.div {...settle} className="flex min-h-0 flex-1 flex-col">
        <LintFindingsPanel key={skillId} findings={findings} />

        <div className="flex min-h-0 flex-1">
          <div
            className="flex shrink-0 flex-col overflow-hidden border-r border-border"
            style={{ width: treeWidth }}
          >
            <div className="relative shrink-0 px-2 py-2">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Filter files…"
                aria-label="Filter skill files"
                className="h-7 pl-7 text-[13px]"
              />
            </div>
            <FileTree
              files={files}
              searchQuery={searchQuery}
              selectedPath={selectedFile?.relativePath ?? null}
              onSelectFile={setExplicitSelection}
            />
          </div>

          <div
            role="separator"
            aria-orientation="vertical"
            aria-valuenow={treeWidth}
            aria-valuemin={TREE_WIDTH_MIN}
            aria-valuemax={TREE_WIDTH_MAX}
            aria-label="Resize file tree"
            tabIndex={0}
            onPointerDown={handleDividerPointerDown}
            onPointerMove={handleDividerPointerMove}
            onPointerUp={handleDividerPointerUp}
            onKeyDown={handleDividerKeyDown}
            className={cn(
              'w-1 shrink-0 cursor-col-resize touch-none',
              'hover:bg-ring focus-visible:bg-ring focus-visible:outline-none'
            )}
          />

          {/* A tab stop, so the arrow keys can scroll a file that holds no links. */}
          <div
            key={selectedFile?.relativePath}
            role="region"
            aria-label={selectedFile?.relativePath ?? 'File content'}
            tabIndex={0}
            className="min-w-0 flex-1 overflow-auto p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {selectedFile === null ? (
              <p className="text-sm text-muted-foreground">No files found.</p>
            ) : selectedFile.status === 'ok' ? (
              isMarkdownFile(selectedFile.relativePath) ? (
                <MarkdownView
                  content={selectedFile.content ?? ''}
                  currentPath={selectedFile.relativePath}
                  files={files}
                  onSelectFile={setExplicitSelection}
                />
              ) : (
                <pre className="font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {selectedFile.content}
                </pre>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                {selectedFile.status === 'too_large'
                  ? 'File too large to preview.'
                  : selectedFile.status === 'preview_limit'
                    ? 'Preview limit reached. This file or part of the file tree is not included in this preview.'
                    : 'Binary or unreadable file — no preview available.'}
              </p>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  )
}

function FilesHeader({
  skill,
  onBack
}: {
  skill: SkillRow
  onBack: () => void
}): React.JSX.Element {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onBack}
        aria-label="Back to skill details"
        className="shrink-0 text-muted-foreground"
      >
        <ArrowLeft className="size-4" />
      </Button>
      <GlideTitle
        as="h2"
        glideId={skillTitleGlideId(skill.id)}
        level="files"
        className="min-w-0 truncate text-[13px] font-medium"
      >
        {getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}
      </GlideTitle>
    </div>
  )
}
