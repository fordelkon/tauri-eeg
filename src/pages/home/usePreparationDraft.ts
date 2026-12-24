import { useEffect, useState } from 'react';
import { readExperimentPreferences, writeExperimentPreferences } from '../../experiment/settings';
import { describeFriendlyError } from '../../ui/friendlyError';
import {
  readEffectDraft,
  reviseSingleHandoff,
  updatePendingSequence,
  type EffectPreparationDraft,
} from './effectPreparationHandoff';

export function usePreparationDraft(
  user: { id: string; username: string } | null,
  setError: (message: string) => void,
) {
  const [preferences, setPreferences] = useState(readExperimentPreferences);
  const [effectDraft, setEffectDraft] = useState(() => readEffectDraft(user, preferences.mode));
  const [reviewError, setReviewError] = useState('');

  useEffect(() => {
    if (effectDraft.sequence && !updatePendingSequence(effectDraft.sequence.seriesId, 'review'))
      setReviewError('未能锁定原计划，请返回效果评价核对实验状态。');
    else setReviewError('');
  }, [effectDraft.sequence]);

  function savePreferences(next: typeof preferences): boolean {
    try {
      setPreferences(writeExperimentPreferences(next));
      setError('');
      return true;
    } catch (failure) {
      setError(describeFriendlyError(failure, '写入实验偏好'));
      return false;
    }
  }

  // Revoke the old confirmation before accepting any change. If storage
  // fails, leave the displayed draft and the last approved plan intact.
  function updateEffectDraft(
    patch: Partial<EffectPreparationDraft>,
    mode = preferences.mode,
  ): boolean {
    if (!savePreferences({ mode, expectedRecordingName: '', externalRecordingConfirmed: false }))
      return false;
    const next = { ...effectDraft, ...patch, preparedBy: user?.id, sequence: undefined };
    if (
      next.options ||
      next.method !== 'music' ||
      next.condition !== 'regulation' ||
      next.subjectId !== effectDraft.subjectId
    )
      next.musicId = undefined;
    if (next.subjectId.trim() !== effectDraft.subjectId.trim()) next.session = 1;
    const revised = effectDraft.sequence
      ? updatePendingSequence(effectDraft.sequence.seriesId, 'discard')
      : reviseSingleHandoff(next);
    if (!revised) {
      setError('未能更新未开始的计划，请核对当前实验。');
      return false;
    }
    setEffectDraft(next);
    return true;
  }
  return {
    preferences,
    setPreferences,
    savePreferences,
    effectDraft,
    updateEffectDraft,
    reviewError,
  };
}
