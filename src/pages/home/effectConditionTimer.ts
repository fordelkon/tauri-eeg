import { remainingRegulationMs, type EffectEvaluationFlowState } from './effectEvaluationFlow';

/** Wake only for visible digit changes or expiry. Always recheck the onset clock. */
export function scheduleConditionTimer(
  state: EffectEvaluationFlowState,
  onElapsed: () => void,
  onDigits?: (seconds: number) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function tick() {
    const ms = remainingRegulationMs(state, Date.now(), performance.now());
    if (ms === null) return;
    const seconds = Math.ceil(ms / 1000);
    onDigits?.(seconds);
    if (ms === 0) {
      onElapsed();
      return;
    }
    const delay = onDigits ? ms - (seconds - 1) * 1000 : ms;
    timer = setTimeout(tick, Math.ceil(delay));
  }
  tick();
  return () => clearTimeout(timer);
}
