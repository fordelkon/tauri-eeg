import { memo, useEffect, useRef, useState } from 'react';
import { scheduleConditionTimer } from './effectConditionTimer';
import {
  formatCountdown,
  remainingRegulationSeconds,
  type EffectEvaluationFlowState,
} from './effectEvaluationFlow';
import styles from './EffectEvaluation.module.css';

type ConditionCountdownProps = {
  /** Live flow state; the clock reads the window start + duration only. */
  state: EffectEvaluationFlowState;
  windowNoun: string;
  /** Fired once when the countdown first reads 0 — the page's finish-gate flip. */
  onElapsed: () => void;
  /** Subject-facing video stage only shows the time and state, not the long operator hint. */
  compact?: boolean;
  /** Keep timing active without drawing anything in a participant stimulus. */
  silent?: boolean;
};

/** Visible digits stay in this leaf. Hidden stimuli only need the expiry callback. */
export const ConditionCountdown = memo(function ConditionCountdown({
  compact = false,
  silent = false,
  state,
  windowNoun,
  onElapsed,
}: ConditionCountdownProps) {
  const [remainingSeconds, setRemainingSeconds] = useState(
    () => remainingRegulationSeconds(state, Date.now(), performance.now()) ?? 0,
  );
  const hasElapsed = remainingSeconds === 0;

  // The expiry report is one-shot per mount; the ref keeps the callback out
  // of the effect deps so an unstable handler cannot re-arm the report.
  const onElapsedRef = useRef(onElapsed);
  useEffect(() => {
    onElapsedRef.current = onElapsed;
  }, [onElapsed]);

  const hasReportedElapsedRef = useRef(false);
  useEffect(() => {
    return scheduleConditionTimer(
      state,
      () => {
        if (hasReportedElapsedRef.current) return;
        hasReportedElapsedRef.current = true;
        onElapsedRef.current();
      },
      silent ? undefined : setRemainingSeconds,
    );
  }, [state, silent]);

  if (silent) return null;

  const totalSeconds = state.durationMinutes * 60;
  const progressPercent =
    totalSeconds > 0
      ? Math.min(100, Math.max(0, 100 - (remainingSeconds / totalSeconds) * 100))
      : 100;

  return (
    <div className={compact ? styles.fullscreenCountdown : styles.countdownWrap}>
      <span
        role="status"
        className={`${styles.statusPill} ${hasElapsed ? styles.statusDone : styles.statusActive}`}
      >
        {hasElapsed ? `✓ ${windowNoun}时长已达成` : `● ${windowNoun}计时中`}
      </span>
      <span
        className={`${styles.countdownValue} ${hasElapsed ? styles.countdownDone : ''}`}
        aria-label={`剩余时间 ${formatCountdown(remainingSeconds)}`}
      >
        {formatCountdown(remainingSeconds)}
      </span>
      {!compact ? (
        <>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-label={`${windowNoun}计时进度`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
          >
            <div
              className={styles.progressBar}
              style={{ transform: `scaleX(${progressPercent / 100})` }}
            />
          </div>
          <p className={styles.panelHint} id="regulation-countdown-hint">
            {hasElapsed
              ? `${windowNoun}时长已达成，可结束${windowNoun}进入复测。`
              : `还剩 ${formatCountdown(remainingSeconds)}，计时结束后可进入复测。`}
          </p>
        </>
      ) : null}
    </div>
  );
});
