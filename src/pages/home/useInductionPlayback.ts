import { useCallback, useEffect, useState } from 'react';

/**
 * Induction-video playback state for the effect-evaluation wizard page
 * (node ②): whether the operator started the induction video, the mid-run
 * failure flag, and the step-change reset.
 * Leaving the induction step (or resetting the flow) unmounts the player by
 * clearing the playing flag.
 */
export function useInductionPlayback(step: number) {
  // The induction video only mounts after the operator explicitly starts the
  // induction (EEG association + paradigm-session guard ride on that entry).
  const [isInductionPlaying, setIsInductionPlaying] = useState(false);
  const [inductionVideoFailed, setInductionVideoFailed] = useState(false);

  useEffect(() => {
    if (step !== 1) {
      setIsInductionPlaying(false);
      setInductionVideoFailed(false);
    }
  }, [step]);

  const startInductionPlayback = useCallback(() => {
    setIsInductionPlaying(true);
  }, []);

  return {
    inductionVideoFailed,
    isInductionPlaying,
    setInductionVideoFailed,
    startInductionPlayback,
  };
}
