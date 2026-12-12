import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleConditionTimer } from '../../src/pages/home/effectConditionTimer';
import { createEffectEvaluationFlowState } from '../../src/pages/home/effectEvaluationFlow';

describe('effect condition timer', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const started = () => ({
    ...createEffectEvaluationFlowState(),
    durationMinutes: 1,
    regulationStartedAtMs: Date.now(),
    regulationStartedAtMonotonicMs: performance.now(),
  });

  it('wakes once over a silent 30 minute window and ignores wall-clock changes', () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const elapsed = vi.fn();
    scheduleConditionTimer({ ...started(), durationMinutes: 30 }, elapsed);
    vi.setSystemTime(Date.now() + 9_000_000);
    vi.advanceTimersByTime(1_799_999);
    expect(elapsed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(elapsed).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aligns visible digits to the original onset even when mounted late', () => {
    const state = started();
    const digits = vi.fn();
    const elapsed = vi.fn();
    vi.advanceTimersByTime(58_450);
    scheduleConditionTimer(state, elapsed, digits);
    vi.advanceTimersByTime(549);
    expect(digits.mock.calls).toEqual([[2]]);
    vi.advanceTimersByTime(1);
    expect(digits.mock.calls).toEqual([[2], [1]]);
    vi.advanceTimersByTime(1_000);
    expect(digits.mock.calls).toEqual([[2], [1], [0]]);
    expect(elapsed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks the monotonic clock and reschedules an early timeout', () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const elapsed = vi.fn();
    scheduleConditionTimer(started(), elapsed);
    now = 59_999.7;
    vi.advanceTimersByTime(60_000);
    expect(elapsed).not.toHaveBeenCalled();
    now = 60_000;
    vi.advanceTimersByTime(1);
    expect(elapsed).toHaveBeenCalledTimes(1);
  });

  it('does not start before onset or fire after cancellation', () => {
    const elapsed = vi.fn();
    scheduleConditionTimer(createEffectEvaluationFlowState(), elapsed);
    expect(vi.getTimerCount()).toBe(0);
    const cancel = scheduleConditionTimer(started(), elapsed);
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(elapsed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
