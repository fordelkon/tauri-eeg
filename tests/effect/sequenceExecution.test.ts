import { describe, expect, it, vi } from 'vitest';
import type { CreateRunInput, EmitEventInput } from '../../src/experiment/api';
import { recordingPlanKey } from '../../src/experiment/recordingPath';
import type { PhaseAnswers } from '../../src/mentalScale/instruments/phaseRatings';
import {
  createEffectEvaluationFlowState,
  parseFlowState,
} from '../../src/pages/home/effectEvaluationFlow';
import { EffectEvaluationExecution } from '../../src/pages/home/effectEvaluationExecution';
import {
  nextEffectRound,
  verifyRoundPool,
  type EffectSequence,
} from '../../src/pages/home/effectSequence';

function plan(): EffectSequence {
  const clip = (mediaId: string) => ({ mediaId, path: 'C:/clips/' + mediaId + '.mp4' });
  return {
    protocol: 'effect_sequence_v2',
    userId: 'account',
    seriesId: 'plan-0123',
    round: 1,
    rounds: [0, 1].map((i) => ({
      induction: [clip('first' + i), clip('second' + i)],
      regulation: [clip('a' + i), clip('b' + i)],
    })),
  };
}

const answers = {
  pre_induction: { ratings: { beforeIntensity: 3 } },
  baseline: { ratings: { afterVideoIntensity: 5 } },
  post: { ratings: { afterConditionIntensity: 2 } },
} satisfies Record<string, PhaseAnswers>;
const pool = {
  kind: 'ready',
  entry: { videoId: 'first0', absolutePath: 'C:/clips/first0.mp4', fileName: 'first0.mp4' },
} as const;
function setup(method: 'music' | 'video' = 'video', formal = true, sequence = plan()) {
  let now = 500;
  const events: EmitEventInput[] = [];
  const input = {
    ...createEffectEvaluationFlowState(),
    subjectId: '01',
    step: 1 as const,
    condition: 'regulation' as const,
    method,
    durationMinutes: 1,
    sequence,
    runMode: formal ? ('formal' as const) : ('rehearsal' as const),
  };
  const prefs = {
    mode: input.runMode,
    externalRecordingConfirmed: formal,
    expectedRecordingName: 'C:/test.bdf',
    recordingPlanKey: recordingPlanKey({
      userId: 'account',
      subjectId: '01',
      kind: 'effect_evaluation',
      emotion: input.emotion,
      durationMinutes: input.durationMinutes,
      condition: 'regulation',
      method,
      seriesId: 'plan-0123',
      round: 1,
    }),
  };
  const deps = {
    createRun: vi.fn(async (_input: CreateRunInput) => ({ runId: 'run1' })),
    emitEvent: vi.fn(async (event: EmitEventInput) => {
      events.push(event);
    }),
    finishRun: vi.fn(async () => {}),
    saveScale: vi.fn(async () => ({ id: 'r' + events.length })),
    preferences: () => prefs,
    consumeRecordingConfirmation: vi.fn(),
    userId: () => 'account',
    paradigmActive: () => false,
    wallNow: () => now + 10000,
    monotonicNow: () => now,
    subjectSelected: vi.fn(),
  };
  const execution = new EffectEvaluationExecution(input, deps);
  return {
    execution,
    events,
    deps,
    prefs,
    input,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function start(run: ReturnType<typeof setup>) {
  const { execution } = run;
  expect(await execution.beginInduction(pool)).toBe(true);
  expect(await execution.completeScaleMeasurement('pre_induction', answers.pre_induction)).toBe(
    true,
  );
  return execution.bindPlayback().sequencePlayback!;
}
async function condition(run: ReturnType<typeof setup>) {
  const player = await start(run);
  for (const i of [0, 1]) {
    await player.onOnset(i);
    await player.onEnd(i, false);
  }
  await run.execution.completeScaleMeasurement('baseline', answers.baseline);
  return run.execution.bindPlayback().sequencePlayback!;
}

describe('multi-clip evaluation', () => {
  it('uses both the asset ID and path from the account and the active library', () => {
    const sequence = plan();
    const toVideo = ({ mediaId, path }: { mediaId: string; path: string }) => ({
      videoId: mediaId,
      absolutePath: path,
      fileName: path,
    });
    const initial = sequence.rounds[0];
    const induction = initial.induction.map(toVideo);
    const videos = initial.regulation.map(toVideo);
    const check = (name: string) => verifyRoundPool(sequence, name, induction, videos);
    expect(check('account')).toMatchObject({ kind: 'ready', entry: induction[0] });
    expect(check('other').kind).toBe('blocked');
    videos[1].absolutePath = 'C:/another/folder.mp4';
    expect(check('account').kind).toBe('blocked');
    expect(verifyRoundPool(sequence, 'account', induction, null).kind).toBe('blocked');
  });

  it('keeps natural recovery as one separate timed window after multiple inductions', async () => {
    const sequence = plan();
    sequence.rounds.forEach((r) => {
      r.regulation = [];
    });
    const run = setup('video', false, sequence);
    run.execution = new EffectEvaluationExecution(
      { ...run.input, condition: 'natural_recovery' },
      run.deps,
    );
    const next = await condition(run);
    expect(next).toBeUndefined();
    await run.execution.beginRegulation();
    run.advance(59999);
    expect(await run.execution.finishRegulation()).toBe(false);
    run.advance(1);
    expect(await run.execution.finishRegulation()).toBe(true);
    expect(run.events.slice(-3).map((e) => e.eventName)).toEqual([
      'natural_recovery_start',
      'natural_recovery_end',
      'post_scale_start',
    ]);
    expect(run.events.slice(-3, -1).every((e) => e.mediaId === undefined)).toBe(true);
  });

  it('does not advance after the operator stops with a pending clip boundary', async () => {
    const run = setup();
    const player = await start(run);
    await player.onOnset(0);
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    run.deps.emitEvent.mockImplementationOnce(() => pending);
    const closing = player.onEnd(0, false);
    await vi.waitFor(() => expect(run.deps.emitEvent).toHaveBeenCalledTimes(4));
    await player.onExit();
    release();
    expect(await closing).toBe(false);
    await player.onOnset(1);
    expect(run.execution.getSnapshot()).toMatchObject({
      clipIndex: 0,
      state: { interrupted: true },
    });
    expect(run.deps.finishRun).toHaveBeenCalledExactlyOnceWith('run1', 'aborted');
    expect(run.deps.emitEvent).toHaveBeenCalledTimes(4);
  });

  it('records a failed second clip once without inventing an onset or a rating', async () => {
    const run = setup();
    const player = await start(run);
    await player.onOnset(0);
    await player.onEnd(0, false);
    await Promise.all([player.onError(1), player.onError(1)]);
    await player.onOnset(1);
    expect(run.events.slice(-2).map((e) => e.eventName)).toEqual([
      'induction_video_end',
      'playback_error',
    ]);
    expect(run.events[run.events.length - 1]).toMatchObject({
      mediaId: 'second0',
      details: { phase: 'induction', index: 1 },
    });
    expect(run.deps.finishRun).toHaveBeenCalledExactlyOnceWith('run1', 'aborted');
  });
  for (const method of ['video', 'music'] as const) {
    it(
      'preserves all clip identities, scale boundaries and the minimum time for ' + method,
      async () => {
        const run = setup(method);
        const { execution, events, deps } = run;
        const player = await condition(run);
        expect(deps.createRun.mock.calls[0][0].materials).toEqual({
          protocol: 'effect_sequence_v2',
          seriesId: 'plan-0123',
          round: 1,
          rounds: 2,
          ...plan().rounds[0],
        });
        expect(deps.consumeRecordingConfirmation).toHaveBeenCalledTimes(1);
        await player.onOnset(1);
        await player.onOnset(
          0,
          method === 'video' ? { source: 'video_frame', deltaMs: 10 } : undefined,
        );
        await player.onOnset(0);
        await execution.beginRegulation('wrong');
        run.advance(29999);
        expect(await player.onEnd(0, false)).toBe(false);
        expect(await player.onEnd(0, true)).toBe(false);
        run.advance(1);
        await Promise.all([player.onEnd(0, false), player.onEnd(0, false)]);
        expect(execution.getSnapshot().clipIndex).toBe(1);
        await player.onError(0);
        await player.onOnset(0);
        run.advance(5000);
        await player.onOnset(1);
        run.advance(29999);
        expect(await execution.finishRegulation()).toBe(false);
        expect(await player.onEnd(1, false)).toBe(false);
        run.advance(1);
        await player.onEnd(1, false);
        expect(execution.getSnapshot().state.step).toBe(4);
        await execution.completeScaleMeasurement('post', answers.post);
        expect(events.map((e) => e.eventName)).toEqual([
          'pre_induction_scale_start',
          'pre_induction_scale_submit',
          'anxiety_video_start',
          'induction_video_end',
          'anxiety_video_start',
          'induction_video_end',
          'pre_scale_start',
          'pre_scale_submit',
          method + '_regulation_start',
          method + '_regulation_end',
          method + '_regulation_start',
          method + '_regulation_end',
          'post_scale_start',
          'post_scale_submit',
        ]);
        expect(events.filter((e) => e.mediaId).map((e) => e.mediaId)).toEqual([
          'first0',
          'first0',
          'second0',
          'second0',
          'a0',
          'a0',
          'b0',
          'b0',
        ]);
        expect(events[8]).toMatchObject({
          phaseInstanceId: 'run1:condition:0',
          source: method === 'video' ? 'html_video_frame' : 'html_audio_playing',
        });
        expect(events[10].phaseInstanceId).toBe('run1:condition:1');
        expect(new Set(events.map((e) => e.eventId)).size).toBe(events.length);
        expect(deps.finishRun).toHaveBeenCalledExactlyOnceWith('run1', 'completed');
        const next = nextEffectRound(execution.getSnapshot().state);
        expect(next).toMatchObject({
          sequencePending: true,
          step: 1,
          runId: null,
          sequence: { round: 2, seriesId: 'plan-0123' },
          preInductionRecordId: null,
          baselineRecordId: null,
          postRecordId: null,
        });
        expect(nextEffectRound(next!)).toBeNull();
        expect(
          nextEffectRound({ ...execution.getSnapshot().state, sequence: next!.sequence }),
        ).toBeNull();
        expect(await new EffectEvaluationExecution(next!, deps).beginInduction(pool)).toBe(false);
        expect(deps.createRun).toHaveBeenCalledTimes(1);
      },
    );
  }

  it('ignores callbacks from the previous phase or generation and stops after a failed boundary', async () => {
    const run = setup();
    const player = await start(run);
    await player.onOnset(0);
    run.deps.emitEvent.mockRejectedValueOnce(new Error('标记失败'));
    expect(await player.onEnd(0, false)).toBe(false);
    await player.onOnset(1);
    expect(run.execution.getSnapshot().state.interrupted).toBe(true);
    expect(run.deps.finishRun).toHaveBeenCalledExactlyOnceWith('run1', 'aborted');
    expect(run.events[run.events.length - 1]?.mediaId).toBe('first0');
    await run.execution.resetFlow();
    await player.onError(0);
    expect(run.execution.getSnapshot().state.interrupted).toBe(false);
  });

  it('only skips one segment in rehearsal and closes the run as aborted after T2', async () => {
    const run = setup('music', false);
    const player = await condition(run);
    expect(await player.onEnd(0, true)).toBe(false);
    await player.onOnset(0);
    await player.onEnd(0, true);
    expect(run.execution.getSnapshot()).toMatchObject({
      clipIndex: 1,
      state: { step: 3, regulationSkipped: true },
    });
    await player.onOnset(1);
    run.advance(30000);
    await player.onEnd(1, false);
    await run.execution.completeScaleMeasurement('post', answers.post);
    expect(run.events.filter((e) => e.eventName === 'trial_skip')).toMatchObject([
      { phaseInstanceId: 'run1:condition:0', mediaId: 'a0' },
    ]);
    expect(run.deps.finishRun).toHaveBeenCalledExactlyOnceWith('run1', 'aborted');
  });

  it('rejects invalid, repeated or stale plans without falling back to a single clip', async () => {
    const { input, deps } = setup();
    expect(parseFlowState(JSON.stringify(input))).toEqual(input);
    const repeated = plan();
    repeated.rounds[1].induction[0] = repeated.rounds[0].induction[0];
    for (const sequence of [
      repeated,
      { ...plan(), round: 0 },
      { ...plan(), round: 3 },
      { ...plan(), rounds: [] },
      null,
    ]) {
      expect(parseFlowState(JSON.stringify({ ...input, sequence }))).toBeNull();
    }
    for (const sequence of [
      { ...plan(), userId: 'other' },
      { ...plan(), round: 2 },
      { ...plan(), seriesId: 'replaced' },
    ]) {
      const exec = new EffectEvaluationExecution({ ...input, sequence }, deps);
      expect(await exec.beginInduction(pool)).toBe(false);
    }
    expect(deps.createRun).not.toHaveBeenCalled();
  });
});
