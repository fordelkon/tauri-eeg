import { describe, it, expect } from 'vitest';
import {
  createEffectEvaluationFlowState,
  nextConditionDraft,
  parseFlowState,
  serializeFlowState,
} from '../../src/pages/home/effectEvaluationFlow';
import { effectRecordingPlan } from '../../src/pages/home/effectRecording';
import { recordingPlanKey } from '../../src/experiment/recordingPath';
import { musicPlaybackHint } from '../../src/pages/home/effectRegulationPlayerModel';

const result = {
  ...createEffectEvaluationFlowState(),
  subjectId: 'sub-01',
  preparedBy: 'account',
  session: 2,
  runMode: 'formal' as const,
  step: 5 as const,
  condition: 'regulation' as const,
  method: 'music' as const,
  musicId: 'track-a',
  emotion: 'depression' as const,
  durationMinutes: 3,
  hardwareTest: true,
  eventLogStatus: 'saved' as const,
  runId: 'old',
  preInductionRecordId: 't0',
  baselineRecordId: 't1',
  postRecordId: 't2',
  regulationStartedAtMs: 1111,
};
describe('同一被试下一条件', () => {
  it('keeps the exact subject, purpose, emotion and duration but no approval, media or responses', () => {
    const draft = nextConditionDraft(result, 'account', 'formal');
    expect(draft).toMatchObject({
      subjectId: 'sub-01',
      step: 0,
      session: 2,
      runId: null,
      emotion: 'depression',
      durationMinutes: 3,
      hardwareTest: true,
      preInductionRecordId: null,
      baselineRecordId: null,
      postRecordId: null,
      regulationStartedAtMs: null,
      eventLogStatus: 'not-started',
    });
    expect(draft?.musicId).toBeUndefined();
    expect(parseFlowState(serializeFlowState(draft!))).toEqual(draft);
  });
  it('does not transfer a run between accounts, modes, or incomplete runs', () => {
    expect(nextConditionDraft(result, 'unrelated', 'formal')).toBeNull();
    expect(nextConditionDraft(result, 'account', 'rehearsal')).toBeNull();
    expect(nextConditionDraft({ ...result, interrupted: true }, 'account', 'formal')).toBeNull();
    expect(nextConditionDraft({ ...result, step: 4 }, 'account', 'formal')).toBeNull();
  });
  it('protects reservations against stale media and test flags', () => {
    const key = (patch: Partial<typeof result>) =>
      recordingPlanKey(effectRecordingPlan('account', { ...result, ...patch }));
    expect(key({ session: 3 })).not.toEqual(key({}));
    for (const session of [0, 1.5, 1000, '1'])
      expect(parseFlowState(JSON.stringify({ ...result, session }))).toBeNull();
    expect(key({ musicId: 'track-b' })).not.toEqual(key({}));
    expect(key({ hardwareTest: false })).not.toEqual(key({}));
    expect(parseFlowState(JSON.stringify({ ...result, hardwareTest: 'true' }))).toBeNull();
    expect(parseFlowState(JSON.stringify({ ...result, method: 'video' }))).toBeNull();
    expect(
      effectRecordingPlan('account', {
        ...result,
        condition: 'natural_recovery',
        musicId: undefined,
      }).method,
    ).toBeUndefined();
  });
  it('computes short-track loops and handles unreported duration', () => {
    expect(musicPlaybackHint(30, 1)).toContain('2 遍');
    expect(musicPlaybackHint(60, 1)).toContain('无需循环');
    expect(musicPlaybackHint(null, 1)).toContain('60 秒');
  });
});
