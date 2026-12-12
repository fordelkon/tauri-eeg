import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createEffectEvaluationFlowState,
  readFlowStateFromStorage,
  serializeFlowState,
} from '../../src/pages/home/effectEvaluationFlow';
import {
  prepareEffectHandoff,
  readEffectDraft,
  updatePendingSequence,
} from '../../src/pages/home/effectPreparationHandoff';
import { measureSequenceClip } from '../../src/pages/home/usePreparationSequence';
import type { EffectSequence } from '../../src/pages/home/effectSequence';

vi.mock('../../src/music/musicGenerationApi', () => ({
  toPlayableFileUrl: (path: string) => 'local:' + path,
}));

const user = { id: 'operator', username: 'sub-007' };
const sequence: EffectSequence = {
  protocol: 'effect_sequence_v2',
  userId: user.id,
  seriesId: 'series-1',
  round: 2,
  rounds: ['1', '2'].map((i) => ({
    induction: [{ mediaId: 'video-' + i, path: 'C:/video/' + i + '.mp4' }],
    regulation: [],
  })),
};
function store(runId: string | null = null) {
  let saved: string | null = serializeFlowState({
    ...createEffectEvaluationFlowState(),
    step: 1,
    runMode: 'rehearsal',
    subjectId: 'session-participant',
    sequence,
    runId,
  });
  return {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
    removeItem: () => {
      saved = null;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('unstarted series handoff', () => {
  test('only restores a series for the owning account in the original mode', () => {
    const storage = store();
    const draft = readEffectDraft(user, 'rehearsal', storage);
    expect(draft).toMatchObject({
      sequence,
      subjectId: 'session-participant',
      options: { rounds: 2, inductionCount: 1 },
    });
    expect(readEffectDraft(user, 'formal', storage)).not.toHaveProperty('sequence');
    expect(readEffectDraft({ ...user, id: 'other' }, 'rehearsal', storage)).not.toHaveProperty(
      'sequence',
    );
  });

  test('marks re-review pending until the exact original plan is re-confirmed', () => {
    const storage = store();
    const draft = readEffectDraft(user, 'rehearsal', storage);
    expect(updatePendingSequence(sequence.seriesId, 'review', storage)).toBe(true);
    expect(readFlowStateFromStorage(storage)?.sequencePending).toBe(true);
    for (const change of [
      { sequence: undefined },
      { subjectId: 'different' },
      { durationMinutes: 5 },
      { sequence: { ...sequence, round: 1 } },
      { sequence: { ...sequence, rounds: [...sequence.rounds].reverse() } },
    ]) {
      expect(prepareEffectHandoff({ ...draft, ...change }, storage)).toBe(false);
      expect(readFlowStateFromStorage(storage)?.sequencePending).toBe(true);
    }
    expect(prepareEffectHandoff(draft, storage)).toBe(true);
    expect(readFlowStateFromStorage(storage)).toMatchObject({ step: 1, runId: null, sequence });
    expect(readFlowStateFromStorage(storage)?.sequencePending).toBeUndefined();
  });

  test('discard only touches the specified unstarted series', () => {
    const active = store('active-run');
    expect(updatePendingSequence(sequence.seriesId, 'discard', active)).toBe(false);
    expect(readFlowStateFromStorage(active)?.runId).toBe('active-run');
    const pending = store();
    expect(updatePendingSequence('another-series', 'discard', pending)).toBe(false);
    expect(readFlowStateFromStorage(pending)?.sequence).toEqual(sequence);
    expect(updatePendingSequence(sequence.seriesId, 'discard', pending)).toBe(true);
    expect(readFlowStateFromStorage(pending)).toBeNull();
  });

  test('rejects a sequence draft before its media plan has been prepared', () => {
    const storage = store();
    storage.removeItem();
    const draft = readEffectDraft(user, 'rehearsal', storage);
    expect(
      prepareEffectHandoff(
        {
          ...draft,
          options: { rounds: 2, inductionCount: 1, regulationCount: 2 },
        },
        storage,
      ),
    ).toBe(false);
    expect(storage.getItem()).toBeNull();
  });
});

describe('media length check', () => {
  function probe() {
    vi.useFakeTimers();
    const element = Object.assign(new EventTarget(), {
      src: '',
      duration: 35.61,
      preload: '',
      load: vi.fn(),
      removeAttribute: vi.fn(),
    });
    const createElement = vi.fn(() => element);
    vi.stubGlobal('document', { createElement });
    const controller = new AbortController();
    const result = measureSequenceClip('C:/test.wav', 'audio', controller.signal);
    return { controller, element, result, createElement };
  }

  test('reads metadata only, then releases the file and timeout', async () => {
    const { createElement, element, result } = probe();
    expect(createElement).toHaveBeenCalledWith('audio');
    expect(element.preload).toBe('metadata');
    expect(element.src).toBe('local:C:/test.wav');
    element.dispatchEvent(new Event('loadedmetadata'));
    await expect(result).resolves.toBe(35.61);
    expect(element.removeAttribute).toHaveBeenCalledWith('src');
    expect(element.load).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(['timeout', 'cancel', 'decode failure'])(
    'releases on %s and ignores late metadata',
    async (cause) => {
      const { controller, element, result } = probe();
      if (cause === 'cancel') controller.abort();
      else if (cause === 'timeout') vi.runAllTimers();
      else element.dispatchEvent(new Event('error'));
      element.dispatchEvent(new Event('loadedmetadata'));
      await expect(result).resolves.toBe(0);
      expect(element.load).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
