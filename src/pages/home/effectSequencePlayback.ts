import { armFirstVideoFrameOnset, type VideoOnsetInfo } from '../../ui/videoFrameOnset';

const LOAD_TIMEOUT_MS = 15000;
const STALL_TIMEOUT_MS = 5000;
const END_TOLERANCE_MS = 500;

/** Player telemetry, not a measurement of physical light or sound. */
export type ClipEndObservation = {
  reason: 'ended' | 'slot' | 'rehearsal_skip';
  durationMs: number | null;
  positionMs: number;
  heldMs: number;
};

type Callbacks = {
  kind: 'music' | 'video';
  slotMs: number | null;
  onReady: () => void;
  onPresent: () => void;
  onOnset: (onset?: VideoOnsetInfo) => void;
  onEnd: (skipped: boolean, observation: ClipEndObservation) => void;
  onError: () => void;
};

export type SequencePlayback = {
  start: () => void;
  skip: () => void;
  dispose: () => void;
};

/** Own the listeners and clocks for exactly one active clip. A preloaded
 * element is bound only after the execution layer has advanced its index. */
export function bindSequencePlayback(
  media: HTMLMediaElement,
  callbacks: Callbacks,
): SequencePlayback {
  const { kind, slotMs } = callbacks;
  let stage: 'loading' | 'ready' | 'starting' | 'observing' | 'playing' | 'holding' | 'closed' =
    'loading';
  let requested = false;
  let disposeFrame: (() => void) | undefined;
  let deadline = 0;
  let heldSince: number | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let progressAt = 0;
  let position = 0;

  function close() {
    if (stage === 'closed') return false;
    stage = 'closed';
    clearTimeout(deadlineTimer);
    clearTimeout(watchdog);
    disposeFrame?.();
    media.removeEventListener('canplay', ready);
    media.removeEventListener('playing', playing);
    media.removeEventListener('timeupdate', progress);
    media.removeEventListener('ended', ended);
    media.removeEventListener('error', fail);
    media.pause();
    return true;
  }

  function fail() {
    if (close()) callbacks.onError();
  }

  function finish(skipped: boolean) {
    if (!close()) return;
    callbacks.onEnd(skipped, {
      reason: skipped
        ? 'rehearsal_skip'
        : slotMs === null || heldSince !== undefined
          ? 'ended'
          : 'slot',
      durationMs: Number.isFinite(media.duration) ? media.duration * 1000 : null,
      positionMs: media.currentTime * 1000,
      heldMs: heldSince === undefined ? 0 : performance.now() - heldSince,
    });
  }

  function ready() {
    if (stage !== 'loading' || media.readyState < 3) return;
    stage = 'ready';
    clearTimeout(watchdog);
    callbacks.onReady();
    if (requested) start();
  }

  function start() {
    requested = true;
    if (stage !== 'ready') return;
    stage = 'starting';
    watchdog = setTimeout(fail, LOAD_TIMEOUT_MS);
    void media.play().catch(fail);
  }

  function progress() {
    if (stage !== 'playing' || media.currentTime <= position) return;
    position = media.currentTime;
    progressAt = performance.now();
  }

  // No React ticks. A progressing clip only wakes this guard every few seconds.
  function checkProgress() {
    if (stage !== 'playing') return;
    progress();
    const remaining = progressAt + STALL_TIMEOUT_MS - performance.now();
    if (remaining <= 0) fail();
    else watchdog = setTimeout(checkProgress, Math.ceil(remaining));
  }

  function checkDeadline() {
    if (slotMs === null || (stage !== 'playing' && stage !== 'holding')) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) {
      deadlineTimer = setTimeout(checkDeadline, Math.ceil(remaining));
    } else if (slotMs - media.currentTime * 1000 >= END_TOLERANCE_MS) {
      // A stalled decoder cannot satisfy a fixed slot on elapsed time alone.
      fail();
    } else {
      finish(false);
    }
  }

  function onset(info?: VideoOnsetInfo) {
    if (stage !== 'observing') return;
    stage = 'playing';
    clearTimeout(watchdog);
    progressAt = performance.now();
    position = media.currentTime;
    callbacks.onOnset(info);
    // The execution clock starts synchronously in onOnset. Its deadline
    // must never be later than the one that asks it to close this slot.
    if (stage !== 'playing') return;
    watchdog = setTimeout(checkProgress, STALL_TIMEOUT_MS);
    if (slotMs !== null) {
      deadline = performance.now() + slotMs;
      checkDeadline();
    }
  }

  function playing() {
    if (stage !== 'starting') return;
    stage = 'observing';
    callbacks.onPresent();
    if (kind === 'music') onset();
    else disposeFrame = armFirstVideoFrameOnset(media as HTMLVideoElement, onset);
  }

  function ended() {
    if (stage === 'closed' || stage === 'holding') return;
    if (stage !== 'playing') return fail();
    if (slotMs === null) {
      if ((media.duration - media.currentTime) * 1000 >= END_TOLERANCE_MS) return fail();
      return finish(false);
    }
    if (deadline - performance.now() >= END_TOLERANCE_MS) return fail();
    // A decoded file can finish just short of its slot (e.g. first-frame
    // delay). Keep the screen quiet until the fixed boundary. Never loop.
    stage = 'holding';
    heldSince = performance.now();
    clearTimeout(watchdog);
  }

  media.addEventListener('canplay', ready);
  media.addEventListener('playing', playing);
  media.addEventListener('timeupdate', progress);
  media.addEventListener('ended', ended);
  media.addEventListener('error', fail);
  watchdog = setTimeout(fail, LOAD_TIMEOUT_MS);
  if (media.error || (slotMs !== null && (!Number.isFinite(slotMs) || slotMs <= 0))) fail();
  else ready();

  return {
    start,
    skip: () => {
      if (stage === 'playing') finish(true);
    },
    dispose: close,
  };
}
