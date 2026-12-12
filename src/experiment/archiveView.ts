import type { ExperimentRun } from './api';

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
  return runs.filter(
    (run) =>
      run.subjectId.toLowerCase().includes(needle) ||
      run.runId.toLowerCase().includes(needle) ||
      archivedSeries(run)?.seriesId.toLowerCase().includes(needle),
  );
}
