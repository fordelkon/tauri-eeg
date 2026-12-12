import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindSequencePlayback, type ClipEndObservation } from './effectSequencePlayback';
import type { VideoOnsetInfo } from '../../ui/videoFrameOnset';

function setup(slotMs: number | null = 3000, kind: 'music' | 'video' = 'music') {
  const events: string[] = [];
  const observations: ClipEndObservation[] = [];
  const frame = vi.fn<(at: number) => void>();
  const media = Object.assign(new EventTarget(), {
    readyState: 0,
    error: null,
    currentTime: 0,
    duration: 10,
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    requestVideoFrameCallback: vi.fn((callback: (at: number) => void) => {
      frame.mockImplementation(callback);
      return 1;
    }),
    cancelVideoFrameCallback: vi.fn(),
  });
  const onset = vi.fn((_info?: VideoOnsetInfo) => {
    events.push('onset');
  });
  const session = bindSequencePlayback(media as unknown as HTMLMediaElement, {
    slotMs,
    kind,
    onReady: () => events.push('ready'),
    onPresent: () => events.push('present'),
    onOnset: onset,
    onEnd: (skipped, media) => {
      observations.push(media);
      events.push(skipped ? 'skip' : 'end');
    },
    onError: () => events.push('error'),
  });
  function emit(name: string) {
    if (name === 'canplay') media.readyState = 3;
    media.dispatchEvent(new Event(name));
  }
  function start() {
    emit('canplay');
    session.start();
    emit('playing');
  }
  return { media, events, observations, onset, frame, session, emit, start };
}

describe('one v2 media slot', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('holds a prepared segment indefinitely until the explicit start', () => {
    const { emit, media, events, session } = setup();
    emit('canplay');
    vi.advanceTimersByTime(30000);
    expect(events).toEqual(['ready']);
    expect(media.play).not.toHaveBeenCalled();
    session.start();
    session.start();
    expect(media.play).toHaveBeenCalledTimes(1);
    session.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('queues autoplay for the next clip, reports the first video frame once and waits for ended', () => {
    const { media, frame, onset, events, session, emit } = setup(null, 'video');
    session.start();
    expect(media.play).not.toHaveBeenCalled();
    emit('canplay');
    expect(media.play).toHaveBeenCalledTimes(1);
    emit('playing');
    emit('playing');
    session.skip();
    expect(events).toEqual(['ready', 'present']);
    frame(45);
    frame(46);
    expect(onset).toHaveBeenCalledWith(expect.objectContaining({ source: 'video_frame' }));
    media.currentTime = media.duration;
    emit('ended');
    emit('ended');
    emit('error');
    expect(events).toEqual(['ready', 'present', 'onset', 'end']);
    expect(media.pause).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the onset callback, not play or canplay, as the fixed segment clock', () => {
    const { media, start, frame, events } = setup(3000, 'video');
    start();
    vi.advanceTimersByTime(250);
    frame(250);
    vi.advanceTimersByTime(2999);
    expect(events).toEqual(['ready', 'present', 'onset']);
    media.currentTime = 3.25;
    vi.advanceTimersByTime(1);
    expect(events[events.length - 1]).toBe('end');
    expect(media.pause).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds a small end discrepancy until the deadline, without replay or a second skip', () => {
    const { media, emit, session, events, start, observations } = setup();
    start();
    vi.advanceTimersByTime(2501);
    media.currentTime = 2.501;
    emit('ended');
    session.skip();
    emit('ended');
    vi.advanceTimersByTime(498);
    expect(events[events.length - 1]).toBe('onset');
    vi.advanceTimersByTime(1);
    expect(events[events.length - 1]).toBe('end');
    expect(observations).toEqual([
      { reason: 'ended', positionMs: 2501, durationMs: 10000, heldMs: 499 },
    ]);
    expect(media.play).toHaveBeenCalledTimes(1);
  });

  it('rejects a segment ending at least 500 ms early', () => {
    const { media, emit, events, start } = setup();
    start();
    vi.advanceTimersByTime(2500);
    media.currentTime = 2.5;
    emit('ended');
    vi.runAllTimers();
    expect(events[events.length - 1]).toBe('error');
    expect(events).not.toContain('end');
  });

  it('does not turn an early end without onset into an exposure', () => {
    const { frame, events, start, emit } = setup(null, 'video');
    start();
    emit('ended');
    frame(100);
    vi.runAllTimers();
    expect(events).toEqual(['ready', 'present', 'error']);
  });

  it('stops immediately on skip and ignores late errors, repeated skip and late playback', () => {
    const { session, events, start, emit } = setup();
    start();
    session.skip();
    session.skip();
    emit('error');
    emit('playing');
    vi.runAllTimers();
    expect(events).toEqual(['ready', 'present', 'onset', 'skip']);
  });

  it('cancels a pending frame and ignores late browser callbacks on exit', () => {
    const { frame, media, session, events, start, emit } = setup(null, 'video');
    start();
    session.dispose();
    frame(100);
    emit('ended');
    expect(media.cancelVideoFrameCallback).toHaveBeenCalled();
    expect(events).toEqual(['ready', 'present']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never resumes or reports completion after an interrupted active clip', () => {
    const { media, session, events, start, emit } = setup();
    start();
    session.dispose();
    session.start();
    emit('canplay');
    emit('playing');
    emit('error');
    emit('ended');
    vi.advanceTimersByTime(15000);
    expect(media.play).toHaveBeenCalledTimes(1);
    expect(media.pause).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['ready', 'present', 'onset']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores rejection of play() after leaving a clip', async () => {
    const { media, session, events, emit } = setup();
    media.play.mockRejectedValueOnce(new Error('aborted'));
    emit('canplay');
    session.start();
    session.dispose();
    await vi.runAllTimersAsync();
    expect(events).toEqual(['ready']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses actual clock movement for a long clip, ignoring repeated updates at the same time', () => {
    const { media, start, events, emit } = setup(null, 'music');
    start();
    for (let i = 1; i <= 3; i++) {
      vi.advanceTimersByTime(4000);
      media.currentTime = 4 * i;
      emit('timeupdate');
    }
    vi.advanceTimersByTime(4999);
    emit('timeupdate');
    expect(events).toEqual(['ready', 'present', 'onset']);
    vi.advanceTimersByTime(1);
    expect(events).toEqual(['ready', 'present', 'onset', 'error']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['loading', 'starting', 'stalled', 'deadline', 'failed'] as const)(
    'fails exactly once when %s',
    (reason) => {
      const { session, media, events, start, emit } = setup(reason === 'deadline' ? 2500 : 30000);
      if (reason === 'starting') {
        emit('canplay');
        session.start();
      } else if (reason !== 'loading') {
        start();
        if (reason === 'failed') emit('error');
      }
      vi.advanceTimersByTime(15000);
      expect(events[events.length - 1]).toBe('error');
      emit('playing');
      emit('ended');
      session.skip();
      expect(events.filter((name) => name === 'error')).toHaveLength(1);
      expect(events).not.toContain('end');
      expect(media.pause).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
