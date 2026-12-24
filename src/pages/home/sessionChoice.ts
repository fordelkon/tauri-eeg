import type { EffectPreparationDraft } from './effectPreparationHandoff';
import { MIN_REGULATION_MINUTES } from './effectEvaluationFlow/constants';

export type SessionCondition = 'baseline' | 'video' | 'music';

/** The grid edits one draft. A no-op must not revoke its BDF confirmation. */
export function sessionChoice(
  draft: EffectPreparationDraft,
  emotion: EffectPreparationDraft['emotion'],
  key: SessionCondition,
): Partial<EffectPreparationDraft> | null {
  if (draft.options || draft.sequence) return null;
  const selected = draft.condition === 'natural_recovery' ? 'baseline' : draft.method;
  if (draft.emotion === emotion && selected === key) return null;
  return {
    emotion,
    condition: key === 'baseline' ? 'natural_recovery' : 'regulation',
    method: key === 'baseline' ? draft.method : key,
    durationMinutes:
      key === 'music'
        ? draft.durationMinutes
        : Math.max(MIN_REGULATION_MINUTES, draft.durationMinutes),
  };
}
