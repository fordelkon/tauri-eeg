import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { createRun, emitEvent, finishRun, listRuns } from '../../experiment/api';
import { nextSession } from '../../experiment/archiveView';
import { consumeRecordingConfirmation, readExperimentPreferences } from '../../experiment/settings';
import { getParadigmSessionStatus } from '../../paradigm/paradigmSessionStatus';
import { buildPhaseMeasurement } from '../../mentalScale/instruments/phaseRatings';
import { readStoredSubjectId, writeStoredSubjectId } from '../../storage/currentSubject';
import { savePhaseInstrumentRecord } from '../../mentalScale/scaleRecordsApi';
import {
  clearFlowStateFromStorage,
  nextConditionDraft,
  FLOW_STORAGE_KEY,
  serializeFlowState,
  createEffectEvaluationFlowState,
  readFlowStateFromStorage,
  writeFlowStateToStorage,
} from './effectEvaluationFlow';
import { EffectEvaluationExecution } from './effectEvaluationExecution';
import { useEffectInductionPool } from './useEffectInductionPool';
import { useEffectRegulationPool } from './useEffectRegulationPool';
import { useEffectResultReports } from './useEffectResultReports';

export function useEffectEvaluationFlow() {
  const { currentUser } = useAuth();
  const userIdRef = useRef(currentUser?.id ?? null);
  userIdRef.current = currentUser?.id ?? null;
  const [storedInitialState] = useState(() => readFlowStateFromStorage(window.sessionStorage));
  const [execution] = useState(
    () =>
      new EffectEvaluationExecution(
        storedInitialState
          ? {
              ...storedInitialState,
              runMode:
                storedInitialState.runId || storedInitialState.sequence
                  ? storedInitialState.runMode
                  : readExperimentPreferences().mode,
            }
          : {
              ...createEffectEvaluationFlowState(),
              subjectId: readStoredSubjectId(),
              runMode: readExperimentPreferences().mode,
            },
        {
          createRun,
          emitEvent,
          finishRun,
          preferences: readExperimentPreferences,
          consumeRecordingConfirmation,
          userId: () => userIdRef.current,
          paradigmActive: () => getParadigmSessionStatus().active,
          subjectSelected: writeStoredSubjectId,
          wallNow: Date.now,
          monotonicNow: () => performance.now(),
          saveScale: async (current, phase, answers) => {
            if (!current.runId) throw new Error('缺少本次实验编号，无法保存评分。');
            return savePhaseInstrumentRecord({
              userId: userIdRef.current,
              experimentRunId: current.runId,
              subjectId: current.subjectId.trim(),
              phase,
              ...buildPhaseMeasurement(answers, current.emotion, phase),
              emotion: current.emotion,
              condition: current.condition,
              durationMinutes: current.durationMinutes,
              regulationSkipped: phase === 'post' ? current.regulationSkipped : false,
            });
          },
        },
        storedInitialState !== null,
      ),
  );
  const snapshot = useSyncExternalStore(execution.subscribe, execution.getSnapshot);
  const { state } = snapshot;
  const nextDraft =
    state.step === 5 &&
    nextConditionDraft(state, currentUser?.id ?? null, readExperimentPreferences().mode);
  const [handoffError, setHandoffError] = useState('');
  const [continuing, setContinuing] = useState(false);
  const continueSubject = async (newVisit = false) => {
    if (!nextDraft) return false;
    const owner = currentUser?.id;
    if (!owner || continuing) return false;
    setContinuing(true);
    setHandoffError('');
    try {
      const session = newVisit
        ? nextSession(await listRuns(owner), owner, nextDraft.subjectId, nextDraft.session ?? 1)
        : nextDraft.session;
      if (session === null) {
        setHandoffError('Session 已达 999，请核对被试及现有访视。');
        return false;
      }
      if (userIdRef.current !== owner || execution.getSnapshot().state.runId !== state.runId)
        return false;
      consumeRecordingConfirmation();
      window.sessionStorage.setItem(
        FLOW_STORAGE_KEY,
        serializeFlowState({ ...nextDraft, session }),
      );
      return true;
    } catch {
      setHandoffError('无法准备下一轮，请检查访视记录与窗口存储后重试。');
      return false;
    } finally {
      setContinuing(false);
    }
  };
  // Bind errors to the run and phase that mounted the media element.
  const { runId, step, preInductionRecordId } = state;
  const playback = useMemo(
    () => execution.bindPlayback({ runId, step, preInductionRecordId }),
    [execution, runId, step, preInductionRecordId],
  );
  const materials = useEffectInductionPool(state, currentUser?.id);
  const preflight = useEffectRegulationPool(
    state.condition === 'regulation' ? state.method : null,
    materials,
    state.sequence,
    state.musicId,
  );
  const { inductionStatus, isInductionPoolLoading } = preflight;
  const resultReports = useEffectResultReports(state, currentUser?.id ?? null);

  useEffect(() => {
    writeFlowStateToStorage(window.sessionStorage, state);
  }, [state]);
  useEffect(() => {
    execution.recover();
    return execution.dispose;
  }, [execution]);

  const beginInduction = useCallback(
    () =>
      isInductionPoolLoading ? Promise.resolve(false) : execution.beginInduction(inductionStatus),
    [execution, inductionStatus, isInductionPoolLoading],
  );
  const resetFlow = useCallback(async () => {
    if (await execution.resetFlow()) {
      resultReports.clearResults();
      clearFlowStateFromStorage(window.sessionStorage);
      return true;
    }
    return false;
  }, [execution, resultReports]);

  return {
    ...resultReports,
    ...snapshot,
    beginInduction,
    resetFlow,
    continueSubject: nextDraft ? continueSubject : null,
    continuing,
    handoffError,
    ...preflight,
    isResumedRun: storedInitialState !== null && storedInitialState.runId !== null,
    ...playback,
    completeScaleMeasurement: execution.completeScaleMeasurement,
    finishRegulation: execution.finishRegulation,
    skipRemainingRegulation: execution.skipRemainingRegulation,
    regulationFinishMode: execution.regulationFinishMode,
    openRegulationPage: execution.openRegulationPage,
    startBaselineMeasurement: execution.startBaselineMeasurement,
    updateDraft: execution.updateDraft,
  };
}
export type EffectEvaluationFlow = ReturnType<typeof useEffectEvaluationFlow>;
