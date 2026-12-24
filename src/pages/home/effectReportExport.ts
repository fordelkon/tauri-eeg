/**
 * Pure helpers behind the effect-report export buttons: invoke-payload
 * assembly and save-dialog defaults. Kept free of Tauri/DOM access so the
 * validation and naming rules stay unit-testable in the node vitest
 * environment; the caller owns the save dialog and the invoke itself.
 */

export type ExportReportFormat = 'json' | 'csv';

export const DEFAULT_EXPORT_FORMAT: ExportReportFormat = 'json';

/** Maps any operator/format hint onto the two formats the backend writes. */
export function resolveExportFormat(raw: string | null | undefined): ExportReportFormat {
  return raw?.trim().toLowerCase() === 'csv' ? 'csv' : DEFAULT_EXPORT_FORMAT;
}

export type SingleReportPayload = {
  kind: 'single';
  userId: string;
  path: string;
  format: ExportReportFormat;
  baselineRecordId: string;
  postRecordId: string;
};

export type BatchReportPayload = {
  kind: 'batch';
  userId: string;
  path: string;
};

const FORBIDDEN_FILE_CHARS = new Set(['\\', '/', ':', '*', '?', '"', '<', '>', '|']);

function requireTrimmed(value: string | null | undefined, message: string): string {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) {
    throw new Error(message);
  }
  return trimmed;
}

/**
 * Assembles the `export_effect_report` payload for one run's report. Both
 * record ids must exist (the result step guarantees this, direct callers may
 * not); the save path comes from the dialog and is re-validated here so the
 * backend never sees blanks.
 */
export function buildSingleReportPayload(input: {
  userId: string | undefined;
  baselineRecordId: string | null | undefined;
  postRecordId: string | null | undefined;
  path: string | null | undefined;
  format?: string | null;
}): SingleReportPayload {
  return {
    kind: 'single',
    userId: requireTrimmed(input.userId, '请登录后导出报告。'),
    path: requireTrimmed(input.path, '保存路径为空，请重新选择保存位置。'),
    format: resolveExportFormat(input.format),
    baselineRecordId: requireTrimmed(input.baselineRecordId, '缺少基线量表记录，无法导出报告。'),
    postRecordId: requireTrimmed(input.postRecordId, '缺少调控后量表记录，无法导出报告。'),
  };
}

/** Export all completed participant runs, including retests, for the current account. */
export function buildBatchReportPayload(input: {
  userId: string | undefined;
  path: string | null | undefined;
}): BatchReportPayload {
  return {
    kind: 'batch',
    userId: requireTrimmed(input.userId, '请登录后导出报告。'),
    path: requireTrimmed(input.path, '保存路径为空，请重新选择保存位置。'),
  };
}

/** Collapses a subject id into a file-name-safe fragment (CJK preserved). */
export function slugifySubjectForFile(subjectId: string | null | undefined): string {
  const cleaned = (subjectId ?? '')
    .split('')
    .filter((char) => {
      const code = char.charCodeAt(0);
      // Control characters and the letters Windows/macOS forbid in names.
      return code >= 0x20 && !FORBIDDEN_FILE_CHARS.has(char);
    })
    .join('')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40);

  return cleaned.length > 0 ? cleaned : 'subject';
}

function formatFileStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
}

/**
 * Save-dialog default name, with subject and save time.
 * Production omits `now`; tests pass a fixed date for deterministic names.
 */
export function suggestReportFileName(options: {
  kind: 'single' | 'batch';
  format?: ExportReportFormat;
  subjectId?: string | null;
  now?: Date;
}): string {
  const stamp = formatFileStamp(options.now ?? new Date());

  if (options.kind === 'batch') {
    return `effect-summary-all-${stamp}.csv`;
  }

  const extension = resolveExportFormat(options.format);
  const subject = slugifySubjectForFile(options.subjectId);

  return `effect-report-${subject}-${stamp}.${extension}`;
}
