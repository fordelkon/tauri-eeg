import { describe, expect, it } from 'vitest';
import { getPreparationReadiness, type PreparationInput } from './preparation';

const prepared: PreparationInput = {
  subjectId: 'sub-001',
  mode: 'formal',
  desktop: true,
  connected: true,
  triggerTested: true,
  libraryValidated: true,
  externalRecordingConfirmed: true,
  activeRunId: null,
};
const ready = {
  plan: 'ready',
  connection: 'ready',
  materials: 'ready',
  recording: 'ready',
  review: 'ready',
};
const rehearsal = { ...ready, connection: 'optional', recording: 'optional' };

describe('experiment preparation readiness', () => {
  it('identifies the steps to revisit after changing the subject in formal mode', () => {
    expect(
      getPreparationReadiness({
        ...prepared,
        subjectId: '  ',
        externalRecordingConfirmed: false,
      }),
    ).toEqual({
      canEnter: false,
      blockers: ['请填写被试 ID。', '请先在 ActiView 开始保存 BDF，并确认保存秒数正在增加。'],
      steps: {
        plan: 'pending',
        connection: 'ready',
        materials: 'ready',
        recording: 'pending',
        review: 'pending',
      },
    });
  });

  it('allows a formal experiment after hardware, materials and recording are ready', () => {
    expect(getPreparationReadiness(prepared)).toEqual({
      canEnter: true,
      blockers: [],
      steps: ready,
    });
  });

  it('allows rehearsal without a trigger box or ActiView recording', () => {
    expect(
      getPreparationReadiness({
        ...prepared,
        mode: 'rehearsal',
        connected: false,
        triggerTested: false,
        externalRecordingConfirmed: false,
      }),
    ).toEqual({ canEnter: true, blockers: [], steps: rehearsal });
  });

  it('requires a subject in rehearsal too', () => {
    expect(getPreparationReadiness({ ...prepared, mode: 'rehearsal', subjectId: '' })).toEqual({
      canEnter: false,
      blockers: ['请填写被试 ID。'],
      steps: { ...rehearsal, plan: 'pending', review: 'pending' },
    });
  });

  it('prevents formal entry until the trigger test has passed since the last connect', () => {
    expect(getPreparationReadiness({ ...prepared, triggerTested: false })).toEqual({
      canEnter: false,
      blockers: ['请先发送测试 Trigger（254），并在 ActiView/BDF 中确认收到标记。'],
      steps: { ...ready, connection: 'pending', review: 'pending' },
    });
  });

  it('prevents formal entry when BDF saving has not been confirmed', () => {
    expect(getPreparationReadiness({ ...prepared, externalRecordingConfirmed: false })).toEqual({
      canEnter: false,
      blockers: ['请先在 ActiView 开始保存 BDF，并确认保存秒数正在增加。'],
      steps: { ...ready, recording: 'pending', review: 'pending' },
    });
  });

  it('prevents a second experiment while a run is active', () => {
    expect(
      getPreparationReadiness({ ...prepared, mode: 'rehearsal', activeRunId: 'run-1' }),
    ).toEqual({
      canEnter: false,
      blockers: ['当前实验尚未结束，请先完成或中止当前实验。'],
      steps: { ...rehearsal, review: 'pending' },
    });
  });

  it('requires validated materials even for rehearsal', () => {
    expect(
      getPreparationReadiness({ ...prepared, mode: 'rehearsal', libraryValidated: false }),
    ).toEqual({
      canEnter: false,
      blockers: ['请先选择素材库并完成验证。'],
      steps: { ...rehearsal, materials: 'pending', review: 'pending' },
    });
  });

  it('prevents browser entry even when the settings otherwise look ready', () => {
    expect(getPreparationReadiness({ ...prepared, desktop: false })).toEqual({
      canEnter: false,
      blockers: ['请在桌面应用中准备并开始实验。'],
      steps: { ...ready, review: 'pending' },
    });
  });

  it('shows all missing formal preparation actions together', () => {
    expect(
      getPreparationReadiness({
        ...prepared,
        connected: false,
        triggerTested: false,
        libraryValidated: false,
        externalRecordingConfirmed: false,
      }),
    ).toEqual({
      canEnter: false,
      blockers: [
        '请先选择素材库并完成验证。',
        '请先连接触发盒。',
        '请先发送测试 Trigger（254），并在 ActiView/BDF 中确认收到标记。',
        '请先在 ActiView 开始保存 BDF，并确认保存秒数正在增加。',
      ],
      steps: {
        ...ready,
        connection: 'pending',
        materials: 'pending',
        recording: 'pending',
        review: 'pending',
      },
    });
  });
});
