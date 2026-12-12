import { useEffect, useMemo, useState } from 'react';
import { useMaterialLibrary } from '../../paradigm/useMaterialLibrary';
import { readStoredLibraryRootPath } from '../../paradigm/paradigmStorage';
import { describeInductionPoolStatus, paradigmPoolKeyForEmotion } from './effectInductionPool';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow';

export function useEffectInductionPool(
  { emotion, step, runId }: EffectEvaluationFlowState,
  userId: string | undefined,
) {
  // Open both queries only on entering the prepared step. Keep their inputs
  // fixed through playback, even if the saved directory changes in the meantime.
  const [request, setRequest] = useState<{ root: string; userId?: string } | null>(null);
  useEffect(() => {
    if (step === 1 && !runId) setRequest({ root: readStoredLibraryRootPath(), userId });
    if (step === 0 || step >= 4) setRequest(null);
  }, [step, runId, userId]);

  // An empty root clears the loader's snapshot without issuing an IPC scan.
  const library = useMaterialLibrary(request?.root ?? '');
  const isLoading =
    (step === 1 && !runId && !request) ||
    Boolean(request?.root && (library.kind === 'idle' || library.kind === 'loading'));
  const pool =
    library.kind === 'ready' ? library.library[paradigmPoolKeyForEmotion(emotion)] : null;
  const inductionStatus = useMemo(
    () => describeInductionPoolStatus(emotion, pool),
    [emotion, pool],
  );
  return {
    inductionStatus,
    pool,
    isLoading,
    calm: library.kind === 'ready' ? library.library.calm : null,
    musicOwner: request?.userId === userId ? userId : undefined,
  };
}
