import type { ExperimentRun } from './api';
import {
  EFFECT_EMOTION_OPTIONS,
  EFFECT_METHOD_OPTIONS,
  labelForCondition,
} from '../pages/home/effectEvaluationFlow/constants';

export function archiveCondition(run: ExperimentRun): string {
  const emotion = EFFECT_EMOTION_OPTIONS.find((item) => item.value === run.emotion)?.label;
  // Older baseline records can still contain the last selected regulation method.
  const condition =
    run.condition === 'regulation' && run.method
      ? (EFFECT_METHOD_OPTIONS.find((item) => item.value === run.method)?.label ?? run.method)
      : run.condition && labelForCondition(run.condition);
  return [emotion ?? run.emotion, condition].filter(Boolean).join(' · ');
}

export function hasSession(run: ExperimentRun): run is ExperimentRun & { session: number } {
  return (
    run.kind === 'effect_evaluation' &&
    typeof run.session === 'number' &&
    Number.isInteger(run.session) &&
    run.session >= 1 &&
    run.session <= 999
  );
}

export function sessionLabel(session: number): string {
  return `ses-${String(session).padStart(2, '0')}`;
}

export function subjectSessions(
  runs: readonly ExperimentRun[],
  userId: string,
  subjectId: string,
): number[] {
  const subject = subjectId.trim();
  const sessions = new Set<number>();
  if (!userId || !subject) return [];
  for (const run of runs) {
    if (
      run.userId === userId &&
      run.subjectId === subject &&
      run.mode === 'formal' &&
      hasSession(run)
    ) {
      sessions.add(run.session);
    }
  }
  return [...sessions].sort((a, b) => a - b);
}

/** Use explicit visits across all emotions and purposes, including aborted runs.
 * A legacy file name or run index never establishes a visit. */
export function nextSession(
  runs: readonly ExperimentRun[],
  userId: string,
  subjectId: string,
  current: number,
): number | null {
  if (!userId || !subjectId.trim() || !Number.isInteger(current) || current < 1) return null;
  const highest = Math.max(current, ...subjectSessions(runs, userId, subjectId));
  return highest >= 999 ? null : highest + 1;
}

export type SessionScope = {
  userId: string;
  subjectId: string;
  session: number;
  emotion: string;
  hardwareTest: boolean;
};

export function sessionProgress(runs: readonly ExperimentRun[], scope: SessionScope) {
  const counts = {
    baseline: { completed: 0, linked: 0 },
    video: { completed: 0, linked: 0 },
    music: { completed: 0, linked: 0 },
  };
  const subject = scope.subjectId.trim();
  if (!scope.userId || !subject || !scope.emotion) return counts;
  for (const run of runs) {
    if (
      !hasSession(run) ||
      run.userId !== scope.userId ||
      run.subjectId !== subject ||
      run.mode !== 'formal' ||
      run.status !== 'completed' ||
      run.session !== scope.session ||
      run.emotion !== scope.emotion ||
      (run.hardwareTest ?? false) !== scope.hardwareTest
    )
      continue;
    const condition =
      run.condition === 'natural_recovery' && run.method == null
        ? 'baseline'
        : run.condition === 'regulation' && (run.method === 'music' || run.method === 'video')
          ? run.method
          : null;
    if (!condition) continue;
    counts[condition].completed++;
    // One run can have several BDF volumes. Association alone does not prove a successful archive.
    if (run.bdfFiles.some((path) => path.trim())) counts[condition].linked++;
  }
  return counts;
}

export function sessionMatrix(
  runs: readonly ExperimentRun[],
  scope: Omit<SessionScope, 'emotion'>,
) {
  const rows = EFFECT_EMOTION_OPTIONS.map(({ value, label }) => {
    const counts = sessionProgress(runs, { ...scope, emotion: value });
    const completed = Object.values(counts).filter((cell) => cell.completed > 0).length;
    return { value, label, counts, completed };
  });
  return { rows, completed: rows.reduce((sum, row) => sum + row.completed, 0) };
}

export function isRunning(run: ExperimentRun): boolean {
  return run.status === 'running' || run.status === 'active';
}

export function canAssociateBdf(run: ExperimentRun): boolean {
  return run.mode === 'formal' && !isRunning(run);
}

export function archivedSeries(run: ExperimentRun) {
  if (run.protocolVersion !== 'effect_sequence_v2' || run.kind !== 'effect_evaluation') return null;
  const data = run.materials as Record<string, unknown> | null;
  if (
    !data ||
    typeof data.seriesId !== 'string' ||
    !data.seriesId.trim() ||
    typeof data.round !== 'number' ||
    typeof data.rounds !== 'number' ||
    !Number.isInteger(data.round) ||
    !Number.isInteger(data.rounds) ||
    data.round < 1 ||
    data.round > data.rounds
  )
    return null;
  return { seriesId: data.seriesId, round: data.round, rounds: data.rounds };
}

export function filterArchive(runs: ExperimentRun[], query: string): ExperimentRun[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return runs;
  const visit = /^(?:ses-|session\s*|访视\s*)(\d{1,3})$/.exec(needle);
  if (visit) return runs.filter((run) => hasSession(run) && run.session === Number(visit[1]));
  return runs.filter(
    (run) =>
      run.subjectId.toLowerCase().includes(needle) ||
      run.runId.toLowerCase().includes(needle) ||
      archiveCondition(run).toLowerCase().includes(needle) ||
      (run.hardwareTest && '空载联调'.includes(needle)) ||
      archivedSeries(run)?.seriesId.toLowerCase().includes(needle),
  );
}
