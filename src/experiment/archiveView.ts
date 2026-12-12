import type { ExperimentRun } from './api';

export function isRunning(run: ExperimentRun): boolean {
  return run.status === 'running' || run.status === 'active';
}

export function canAssociateBdf(run: ExperimentRun): boolean {
  return run.mode === 'formal' && !isRunning(run);
}

export function filterArchive(runs: ExperimentRun[], query: string): ExperimentRun[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return runs;
  return runs.filter(
    (run) =>
      run.subjectId.toLowerCase().includes(needle) || run.runId.toLowerCase().includes(needle),
  );
}
