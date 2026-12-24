import {
  recordingPlanKey,
  reserveRecordingPath,
  triggerCheckPath,
  type RecordingPlan,
} from '../../experiment/recordingPath';
import type { ExperimentPreferences } from '../../experiment/settings';
import type { EffectPreparationDraft } from './effectPreparationHandoff';

// Preparation and execution must bind confirmation to exactly the same choices.
export function effectRecordingPlan(
  userId: string,
  draft: EffectPreparationDraft,
  sequence = draft.sequence,
): RecordingPlan {
  return {
    userId,
    subjectId: draft.subjectId.trim(),
    kind: 'effect_evaluation',
    session: draft.session ?? 1,
    emotion: draft.emotion,
    condition: draft.condition,
    method: draft.condition === 'regulation' ? draft.method : undefined,
    hardwareTest: Boolean(draft.hardwareTest),
    durationMinutes: draft.durationMinutes,
    musicId: draft.musicId,
    seriesId: sequence?.seriesId,
    round: sequence?.round,
  };
}

export async function copyRecordingDestination(
  plan: RecordingPlan,
  preferences: ExperimentPreferences,
  preparedPath: string,
  test: boolean,
  save: (next: ExperimentPreferences) => boolean,
): Promise<string> {
  if (!plan.subjectId || !plan.userId) throw new Error('请先填写被试 ID。');
  const path = preparedPath || (await reserveRecordingPath(plan)).path;
  if (
    !preparedPath &&
    !save({
      mode: preferences.mode,
      expectedRecordingName: path,
      recordingPlanKey: recordingPlanKey(plan),
      externalRecordingConfirmed: false,
    })
  )
    return '';
  try {
    await navigator.clipboard.writeText(test ? triggerCheckPath(path) : path);
    return '完整路径已复制。请在 ActiView 的 Start File 文件名栏中粘贴。';
  } catch {
    return '请从上方路径框中复制完整路径，粘贴到 ActiView 的 Start File 文件名栏。';
  }
}
