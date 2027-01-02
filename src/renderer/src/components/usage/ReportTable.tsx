import { Fragment, type ReactNode } from 'react'
import { costText } from '@/lib/reports-view'
import { formatCount } from './chart-utils'
import { TokenValue } from './TokenValue'
import type { ReportGroup, ReportGrouping } from '../../../../shared/usage-report'

type Figures = Omit<ReportGroup, 'key'>
interface Column {
  label: string
  cell: (figures: Figures) => ReactNode | null
}

const PROMPTS: Column = {
  label: 'Prompts',
  cell: ({ prompts }) => (prompts === null ? null : formatCount(prompts))
}
const USAGE: Column[] = [
  {
    label: 'Tokens',
    cell: ({ tokens }) => (tokens === null ? null : <TokenValue value={tokens.total} />)
  },
  { label: 'Cost', cell: ({ cost }) => (cost === null ? null : costText(cost)) }
]
const RESPONSES: Column[] = [
  {
    label: 'Responses',
    cell: ({ responses }) => (responses === null ? null : formatCount(responses.count))
  },
  {
    label: 'Output tokens',
    cell: ({ responses }) =>
      responses === null ? null : <TokenValue value={responses.outputTokens} />
  }
]
// A grouping shows only what is recorded by it.
const REPORT_COLUMNS: Record<ReportGrouping, Column[]> = {
  project: [PROMPTS, ...USAGE],
  model: USAGE,
  effort: RESPONSES
}

export interface ReportTableRow extends Figures {
  id: string
  name: ReactNode
}

export function ReportTable({
  label,
  nameColumn,
  figures: grouping,
  rows
}: {
  label: string
  nameColumn: string
  figures: ReportGrouping // which figures this grouping has
  rows: ReportTableRow[]
}): React.JSX.Element {
  const columns = REPORT_COLUMNS[grouping]
  return (
    <table
      aria-label={label}
      className="w-full table-fixed text-right text-[13px] tabular-nums [&_tr]:border-b [&_tr]:border-border [&_th]:py-1.5 [&_th]:font-medium [&_th:first-child]:w-[40%] [&_th:first-child]:text-left"
    >
      <thead className="text-[11px] tracking-[0.04em] text-muted-foreground uppercase">
        <tr>
          <th scope="col">{nameColumn}</th>
          {columns.map((column) => (
            <th key={column.label} scope="col">
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ id, name, ...figures }) => (
          <tr key={id}>
            <th scope="row" className="truncate pr-3">
              {name}
            </th>
            {columns.map((column) => (
              <td key={column.label} className="truncate">
                {column.cell(figures) ?? <NotRecorded />}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function NotRecorded(): React.JSX.Element {
  return (
    <Fragment>
      <span aria-hidden className="text-muted-foreground">
        —
      </span>
      <span className="sr-only">Not recorded</span>
    </Fragment>
  )
}
