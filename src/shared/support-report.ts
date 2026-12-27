import type { ArchiveErrorCode } from './usage-archive'

export type SupportReportSaveError = Extract<
  ArchiveErrorCode,
  'inside_data_folder' | 'disk_full' | 'in_use' | 'file_access' | 'unexpected'
>

export type SupportReportSave =
  | { outcome: 'saved' }
  | { outcome: 'canceled' }
  | { outcome: 'failed'; code: SupportReportSaveError }
