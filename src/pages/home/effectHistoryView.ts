import type { EffectHistoryEntryView } from '../../mentalScale/scaleRecordsApi';
import {
  EFFECT_EMOTION_OPTIONS,
  EFFECT_METHOD_OPTIONS,
  labelForCondition,
} from './effectEvaluationFlow';

/**
 * Pure view-model for the history review tab: subject grouping, filtering,
 * and display formatting. Free of React/Tauri/DOM access so the list rules
 * stay unit-testable in the node vitest environment.
 */

/** Completed runs grouped per subject, ready for the collapsible sections. */
export type HistorySubjectGroup = {
  /** Subject id; '' collects runs that were saved without a binding. */
  subjectId: string;
  /** Newest run first. */
  entries: EffectHistoryEntryView[];
};

const UNBOUND_SUBJECT_KEY = '';

// RFC3339 stamps share one offset (the backend writes UTC), so lexicographic
// order equals chronological order.
function compareRuns(a: EffectHistoryEntryView, b: EffectHistoryEntryView): number {
  if (a.postCreatedAt > b.postCreatedAt) {
    return -1;
  }
  if (a.postCreatedAt < b.postCreatedAt) {
    return 1;
  }
  return 0;
}

/**
 * Groups completed runs per subject. Subjects sort by their newest run
 * (newest first); the unbound group sorts last so named subjects lead.
 */
export function groupHistoryBySubject(
  entries: readonly EffectHistoryEntryView[],
): HistorySubjectGroup[] {
  const bySubject = new Map<string, EffectHistoryEntryView[]>();

  for (const entry of entries) {
    const key = entry.subjectId.trim().length > 0 ? entry.subjectId : UNBOUND_SUBJECT_KEY;
    const bucket = bySubject.get(key);

    if (bucket) {
      bucket.push(entry);
    } else {
      bySubject.set(key, [entry]);
    }
  }

  const groups = [...bySubject.entries()].map(([subjectId, groupEntries]) => ({
    subjectId,
    entries: [...groupEntries].sort(compareRuns),
  }));

  const newestOf = (group: HistorySubjectGroup) => group.entries[0]?.postCreatedAt ?? '';
  const unbound = groups.find((group) => group.subjectId === UNBOUND_SUBJECT_KEY);
  const bound = groups
    .filter((group) => group.subjectId !== UNBOUND_SUBJECT_KEY)
    .sort((a, b) => {
      if (newestOf(a) > newestOf(b)) {
        return -1;
      }
      if (newestOf(a) < newestOf(b)) {
        return 1;
      }
      return 0;
    });

  return unbound ? [...bound, unbound] : bound;
}

/** Case-insensitive substring match on the subject id; blank query keeps all. */
export function filterHistoryEntries(
  entries: readonly EffectHistoryEntryView[],
  query: string,
): EffectHistoryEntryView[] {
  const needle = query.trim().toLowerCase();

  if (needle.length === 0) {
    return [...entries];
  }

  return entries.filter((entry) => entry.subjectId.toLowerCase().includes(needle));
}

export function labelForEmotion(emotion: string | null): string {
  if (!emotion) {
    return '—';
  }

  // Metadata identifies the stimulus library category.
  if (emotion === 'depression') return '抑郁';
  return EFFECT_EMOTION_OPTIONS.find((option) => option.value === emotion)?.label ?? emotion;
}

export function labelForHistoryCondition(
  condition: string | null,
  method?: EffectHistoryEntryView['method'],
): string {
  if (condition === 'regulation' && method) {
    return (
      EFFECT_METHOD_OPTIONS.find((option) => option.value === method)?.label ??
      labelForCondition(condition)
    );
  }
  return labelForCondition(condition);
}

/** Local-time `YYYY-MM-DD HH:mm`; unparsable input echoes back unchanged. */
export function formatRunTimestamp(iso: string): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}
