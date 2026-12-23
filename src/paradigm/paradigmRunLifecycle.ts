import { createRun, finishRun } from '../experiment/api';
import { requirePreparedRecording } from '../experiment/recordingPath';
import { consumeRecordingConfirmation, readExperimentPreferences } from '../experiment/settings';
import { ParadigmExecution } from './paradigmExecution';
import {
  defaultParadigmSessionStatus,
  getParadigmSessionStatus,
  setParadigmSessionStatus,
} from './paradigmSessionStatus';
import type { ParadigmStartRequest, StartedParadigmRequest } from './ParadigmSetupPanel';

export type ParadigmRun = {
  request: StartedParadigmRequest;
  execution: ParadigmExecution;
};

// One instance per start attempt. The navigation lock must outlive React
// when a late IPC reply still needs to be closed by the worker.
export class ParadigmRunLifecycle {
  private detached = false;
  private run: ParadigmRun | null = null;
  private unsubscribe?: () => void;

  async start(request: ParadigmStartRequest, userId: string | null): Promise<ParadigmRun> {
    if (this.detached || this.run || getParadigmSessionStatus().active) {
      throw new Error('请先结束当前实验。');
    }
    setParadigmSessionStatus({
      active: true,
      phase: 'starting',
      trialIndex: 0,
      totalTrials: request.queue.length,
    });
    let runId: string | undefined;
    try {
      const preferences = readExperimentPreferences();
      const dryRun = __EXPERIMENT_DEV__ && request.dryRun;
      if (!dryRun) {
        requirePreparedRecording(preferences, {
          userId: userId ?? '',
          subjectId: request.subjectId,
          kind: request.sessionKind,
        });
      }
      const started = await createRun({
        userId,
        subjectId: request.subjectId,
        flowKind: request.sessionKind,
        mode: dryRun ? 'rehearsal' : 'formal',
        externalRecordingConfirmed: preferences.externalRecordingConfirmed,
        expectedRecordingName: preferences.expectedRecordingName,
        remoteRecording: preferences.remoteRecording,
        materials: { sessionRunId: request.sessionRunId, queue: request.queue },
      });
      runId = started.runId;
      if (!dryRun) consumeRecordingConfirmation();
      if (this.detached) throw new Error('启动时已离开范式页面。');
      const prepared = { ...request, dryRun, runId };
      const execution = new ParadigmExecution(prepared);
      this.run = { request: prepared, execution };
      this.unsubscribe = execution.subscribe(() => {
        const { state, summary, closing } = execution.getSnapshot();
        if (state.phase === 'setup' || state.phase === 'idle') return;
        const finishing = closing || (state.phase === 'finished' && !summary);
        const active = finishing || state.phase === 'running';
        if (!active) this.unsubscribe?.();
        setParadigmSessionStatus(
          !active && this.detached
            ? defaultParadigmSessionStatus
            : {
                active,
                phase: finishing ? 'closing' : state.phase,
                trialIndex: state.currentTrialIndex + 1,
                totalTrials: state.queue.length,
              },
        );
      });
      return this.run;
    } catch (failure) {
      try {
        if (runId) await finishRun(runId, 'aborted', '范式未能进入试次');
      } finally {
        setParadigmSessionStatus(defaultParadigmSessionStatus);
      }
      throw failure;
    }
  }

  async leave(): Promise<void> {
    if (this.detached) return;
    this.detached = true;
    if (!this.run) return;
    const { request, execution } = this.run;
    const { state, closing } = execution.getSnapshot();
    if (closing || (state.phase === 'finished' && !execution.getSnapshot().summary)) return;
    if (state.phase === 'running') {
      await execution.abort();
      return;
    }
    this.unsubscribe?.();
    try {
      // The worker may have acknowledged start before the runner mounted.
      if (state.phase === 'idle') await finishRun(request.runId, 'aborted', '进入试次前离开页面');
    } finally {
      setParadigmSessionStatus(defaultParadigmSessionStatus);
    }
  }
}
