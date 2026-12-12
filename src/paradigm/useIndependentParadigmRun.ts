import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { DEVELOPMENT_BUILD } from '../experiment/buildMode';
import { describeParadigmQueueProgress } from './paradigmBlockQueue';
import type { ParadigmRun } from './paradigmRunLifecycle';
import type { VideoOnsetInfo } from '../ui/videoFrameOnset';
import type { SelfReport } from './types';

export function useIndependentParadigmRun({
  request,
  execution,
  confirm,
}: ParadigmRun & {
  confirm: (options: { title: string; description: string }) => Promise<boolean>;
}) {
  const snapshot = useSyncExternalStore(execution.subscribe, execution.getSnapshot);
  useEffect(() => {
    execution.start();
  }, [execution]);
  const { state, blockGate, summary, summaryError, operation } = snapshot;
  const progress = useMemo(
    () => describeParadigmQueueProgress(state.queue, state.currentTrialIndex, blockGate),
    [state.queue, state.currentTrialIndex, blockGate],
  );

  return {
    closing: snapshot.closing,
    exitSession: execution.exitSession,
    state,
    progress,
    blockGate,
    setBlockGate: execution.setBlockGate,
    summary,
    summaryError,
    isStartingTrial: operation === 'begin',
    isEndingTrial: operation === 'end' || operation === 'skip',
    isFinalizing: operation === 'finalize',
    handleVideoFirstPlay: (onset: VideoOnsetInfo) => {
      void execution.videoFirstPlay(state, onset);
    },
    handleVideoEnded: () => {
      void execution.videoEnded(state);
    },
    handleVideoError: () => {
      void execution.videoError(state);
    },
    handleCountdownComplete: () => {
      void execution.countdownComplete(state);
    },
    handleSelfReportSubmit: (selfReport: SelfReport) =>
      execution.selfReportSubmit(state, selfReport),
    handleVideoDurationLoaded: (seconds: number | null) =>
      execution.videoDurationLoaded(state, seconds),
    handleRehearsalSkip: () => {
      void execution.skipRehearsalTrial(state);
    },
    handleSkipTrial:
      DEVELOPMENT_BUILD && request.dryRun
        ? () =>
            execution.skip(state, () =>
              confirm({
                title: '跳过该试次？',
                description: '记录播放失败和跳过事件，将试次标为拒收。',
              }),
            )
        : undefined,
    abortRun: execution.abort,
  };
}
