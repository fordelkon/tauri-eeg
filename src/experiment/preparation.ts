import type { ExperimentMode } from './api';
import { canUseRehearsalTools } from './buildMode';

export type PreparationStep = 'plan' | 'connection' | 'materials' | 'recording' | 'review';
export type ExperimentDestination = 'effect' | 'paradigm';

export type PreparationInput = {
  subjectId: string;
  mode: ExperimentMode;
  desktop: boolean;
  connected: boolean;
  /** A test pulse (254) has succeeded since the last trigger connect. */
  triggerTested: boolean;
  libraryValidated: boolean;
  externalRecordingConfirmed: boolean;
  activeRunId: string | null;
};

export type PreparationReadiness = {
  canEnter: boolean;
  blockers: string[];
  steps: Record<PreparationStep, 'ready' | 'pending' | 'optional'>;
};

export function getPreparationReadiness(input: PreparationInput): PreparationReadiness {
  const blockers: string[] = [];
  const subject = input.subjectId.trim();
  const rehearsal = canUseRehearsalTools(input.mode);
  if (!subject) blockers.push('请填写被试 ID。');
  if (!input.desktop) blockers.push('请在桌面应用中准备并开始实验。');
  if (input.activeRunId !== null) blockers.push('当前实验尚未结束，请先完成或中止当前实验。');
  if (!input.libraryValidated) blockers.push('请先选择素材库并完成验证。');
  if (!rehearsal) {
    if (!input.connected) blockers.push('请先连接触发盒。');
    if (!input.triggerTested)
      blockers.push('请先发送测试 Trigger（254），并在 ActiView/BDF 中确认收到标记。');
    if (!input.externalRecordingConfirmed)
      blockers.push('请先在 ActiView 开始保存 BDF，并确认保存秒数正在增加。');
  }
  const canEnter = blockers.length === 0;
  return {
    canEnter,
    blockers,
    steps: {
      plan: subject ? 'ready' : 'pending',
      connection: rehearsal
        ? 'optional'
        : input.connected && input.triggerTested
          ? 'ready'
          : 'pending',
      materials: input.libraryValidated ? 'ready' : 'pending',
      recording: rehearsal ? 'optional' : input.externalRecordingConfirmed ? 'ready' : 'pending',
      review: canEnter ? 'ready' : 'pending',
    },
  };
}
