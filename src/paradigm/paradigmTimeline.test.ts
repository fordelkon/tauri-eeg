import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleTrialCountdown } from './paradigmTimeline';

describe('fixed trial stages', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('uses four scheduled callbacks across both rests and the visible hint', () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const display = vi.fn();
    const complete = vi.fn();
    scheduleTrialCountdown('baseline', display, complete);
    vi.advanceTimersByTime(4999);
    expect(display).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(complete).toHaveBeenCalledTimes(1);
    scheduleTrialCountdown('hint', display, complete);
    vi.advanceTimersByTime(1000);
    expect(display.mock.calls).toEqual([[1]]);
    vi.advanceTimersByTime(1000);
    expect(complete).toHaveBeenCalledTimes(2);
    scheduleTrialCountdown('video', display, complete);
    expect(vi.getTimerCount()).toBe(0);
    scheduleTrialCountdown('postRest', display, complete);
    vi.advanceTimersByTime(5000);
    expect(complete).toHaveBeenCalledTimes(3);
    expect(display.mock.calls).toEqual([[1]]);
    expect(timers).toHaveBeenCalledTimes(4);
  });

  it('rechecks early wakes and compensates late ones against the same monotonic deadline', () => {
    const display = vi.fn();
    const complete = vi.fn();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
    scheduleTrialCountdown('hint', display, complete);
    clock.mockReturnValue(1200);
    vi.advanceTimersByTime(1000);
    expect(display.mock.calls).toEqual([[1]]);
    clock.mockReturnValue(2099.5);
    vi.advanceTimersByTime(900);
    expect(complete).not.toHaveBeenCalled();
    clock.mockReturnValue(2100.5);
    vi.advanceTimersByTime(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(display.mock.calls).toEqual([[1]]);
  });

  it('cancels the next update on phase exit, including after a partial countdown', () => {
    const complete = vi.fn();
    const cancel = scheduleTrialCountdown('hint', vi.fn(), complete);
    vi.advanceTimersByTime(1000);
    cancel();
    vi.runAllTimers();
    expect(complete).not.toHaveBeenCalled();
  });
});
