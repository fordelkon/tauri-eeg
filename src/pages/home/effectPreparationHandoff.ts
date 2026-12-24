import { readExperimentPreferences } from '../../experiment/settings';
import { getParadigmSessionStatus } from '../../paradigm/paradigmSessionStatus';
import { readStoredSubjectId, writeStoredSubjectId } from '../../storage/currentSubject';
import type { SequenceOptions } from './effectSequencePlanner';
import type { EffectSequence } from './effectSequence';
import {
  createEffectEvaluationFlowState,
  FLOW_STORAGE_KEY,
  parseFlowState,
  readFlowStateFromStorage,
  serializeFlowState,
  type EffectEvaluationFlowState,
  type FlowStorage,
} from './effectEvaluationFlow';

export type EffectPreparationDraft = Pick<
  EffectEvaluationFlowState,
  | 'subjectId'
  | 'method'
  | 'condition'
  | 'emotion'
  | 'durationMinutes'
  | 'session'
  | 'hardwareTest'
  | 'musicId'
  | 'preparedBy'
> & { options?: SequenceOptions; sequence?: EffectSequence; durationChosen?: boolean };

export function readEffectDraft(
  user: { id: string; username: string } | null,
  mode: EffectEvaluationFlowState['runMode'],
  storage: FlowStorage = window.sessionStorage,
): EffectPreparationDraft {
  const saved = readFlowStateFromStorage(storage);
  if (
    saved &&
    (!saved.preparedBy || saved.preparedBy === user?.id) &&
    saved.subjectId.trim() &&
    !saved.runId &&
    saved.step <= 1
  ) {
    const { sequence } = saved;
    if (!sequence && saved.runMode === mode) return { ...saved, durationChosen: true };
    if (sequence && sequence.userId === user?.id && saved.runMode === mode) {
      return {
        ...saved,
        durationChosen: true,
        options: {
          rounds: sequence.rounds.length,
          inductionCount: sequence.rounds[0].induction.length,
          regulationCount: sequence.rounds[0].regulation.length || 2,
        },
      };
    }
  }
  return {
    ...createEffectEvaluationFlowState(),
    subjectId:
      user && /^sub-[a-z0-9]+$/i.test(user.username) ? user.username : readStoredSubjectId(),
  };
}

/** An edit revokes the previous single-run approval, including via sidebar navigation.
 * Step zero keeps the revised fields but cannot start a measurement. */
export function reviseSingleHandoff(
  draft: EffectPreparationDraft,
  storage: FlowStorage = window.sessionStorage,
): boolean {
  const saved = readFlowStateFromStorage(storage);
  if (!saved || saved.step === 5) return true;
  if (saved.runId || saved.step > 1 || saved.sequence) return false;
  const { subjectId, emotion, condition, method, durationMinutes } = draft;
  try {
    if (draft.options) storage.removeItem(FLOW_STORAGE_KEY);
    else
      storage.setItem(
        FLOW_STORAGE_KEY,
        serializeFlowState({
          ...createEffectEvaluationFlowState(),
          subjectId,
          session: draft.session ?? 1,
          hardwareTest: draft.hardwareTest,
          musicId: draft.musicId,
          preparedBy: draft.preparedBy,
          emotion,
          condition,
          method,
          durationMinutes,
          runMode: readExperimentPreferences().mode,
        }),
      );
    return true;
  } catch {
    return false;
  }
}

/** Back-navigation to preparation revokes the previous handoff. Only
 * unstarted rounds can be cancelled; existing run records are untouched. */
export function updatePendingSequence(
  seriesId: string,
  action: 'review' | 'discard',
  storage: FlowStorage = window.sessionStorage,
): boolean {
  const saved = readFlowStateFromStorage(storage);
  if (saved?.runId || saved?.step !== 1 || saved.sequence?.seriesId !== seriesId) return false;
  try {
    if (action === 'discard') storage.removeItem(FLOW_STORAGE_KEY);
    else if (!saved.sequencePending)
      storage.setItem(FLOW_STORAGE_KEY, serializeFlowState({ ...saved, sequencePending: true }));
    return true;
  } catch {
    return false;
  }
}

/** Store a prepared session. The participant creates the run at the first measurement. */
export function prepareEffectHandoff(
  draft: EffectPreparationDraft,
  storage: FlowStorage = window.sessionStorage,
): boolean {
  const existing = readFlowStateFromStorage(storage);
  if (getParadigmSessionStatus().active || (existing?.runId && existing.step < 5)) return false;

  const { subjectId, method, condition, emotion, durationMinutes, sequence } = draft;
  if (draft.options && !sequence) return false;
  const mode = readExperimentPreferences().mode;
  if (existing?.sequence && existing.step === 1 && !existing.runId && existing.sequence.round > 1) {
    if (
      existing.runMode !== mode ||
      (existing.session ?? 1) !== (draft.session ?? 1) ||
      Boolean(existing.hardwareTest) !== Boolean(draft.hardwareTest) ||
      existing.subjectId !== subjectId.trim() ||
      existing.emotion !== emotion ||
      existing.method !== method ||
      existing.durationMinutes !== durationMinutes ||
      existing.condition !== condition ||
      JSON.stringify(existing.sequence) !== JSON.stringify(sequence)
    )
      return false;
  }
  const prepared: EffectEvaluationFlowState = {
    ...createEffectEvaluationFlowState(),
    step: 1,
    subjectId: subjectId.trim(),
    session: draft.session ?? 1,
    hardwareTest: draft.hardwareTest,
    musicId: draft.musicId,
    preparedBy: draft.preparedBy,
    method,
    condition,
    emotion,
    durationMinutes,
    ...(sequence ? { sequence } : {}),
    runMode: mode,
  };
  if (!prepared.subjectId) return false;
  const serialized = serializeFlowState(prepared);
  const parsed = parseFlowState(serialized);
  if (!parsed || parsed.durationMinutes !== durationMinutes) return false;
  try {
    storage.setItem(FLOW_STORAGE_KEY, serialized);
  } catch {
    return false;
  }
  writeStoredSubjectId(prepared.subjectId);
  return true;
}
