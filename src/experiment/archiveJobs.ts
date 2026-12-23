import { useSyncExternalStore } from 'react';
import { describeFriendlyError } from '../ui/friendlyError';
import { archiveRun, type ArchiveResult, type ExperimentRun } from './api';

type Receipt = Omit<ArchiveResult, 'run'> & {
  previousFiles: string[];
  savedFiles: string[];
};
type Job =
  | { state: 'pending' }
  | { state: 'failed'; error: string }
  | { state: 'finished'; receipt: Receipt };

// An analysis can outlive a results screen. Keep the latest receipt per run in
// this window only, without retaining the run's materials or writing to storage.
const jobs = new Map<string, Job>();
const listeners = new Set<() => void>();
const key = (userId: string, runId: string) => JSON.stringify([userId, runId]);
let pending = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  listeners.forEach((listener) => listener());
}

export function useArchiveBusy(): boolean {
  const read = () => pending;
  return useSyncExternalStore(subscribe, read, read);
}

export function useArchiveJob(userId: string, runId: string): Job | undefined {
  const read = () => jobs.get(key(userId, runId));
  return useSyncExternalStore(subscribe, read, read);
}

export function clearArchiveJob(userId: string, runId: string): void {
  const id = key(userId, runId);
  if (jobs.get(id)?.state !== 'pending' && jobs.delete(id)) notify();
}

export async function startArchive(
  run: ExperimentRun,
  userId: string,
  files: string[],
): Promise<void> {
  if (
    pending ||
    !userId ||
    userId !== run.userId ||
    run.mode !== 'formal' ||
    run.status !== 'completed' ||
    files.length === 0
  )
    return;
  const id = key(userId, run.runId);
  pending = true;
  jobs.set(id, { state: 'pending' });
  notify();
  try {
    const { run: saved, path, bdfAudit, analysis } = await archiveRun(run.runId, userId, files);
    if (saved.userId !== userId || saved.runId !== run.runId) {
      throw new Error('返回的归档与当前实验不符，请刷新后核对。');
    }
    jobs.set(id, {
      state: 'finished',
      receipt: {
        path,
        bdfAudit,
        analysis,
        previousFiles: run.bdfFiles,
        savedFiles: saved.bdfFiles,
      },
    });
  } catch (failure) {
    jobs.set(id, { state: 'failed', error: describeFriendlyError(failure, '核验并归档') });
  } finally {
    pending = false;
    notify();
  }
}
