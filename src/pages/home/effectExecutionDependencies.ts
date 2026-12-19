import type { CreateRunInput, EmitEventInput } from '../../experiment/api';
import type { ExperimentPreferences } from '../../experiment/settings';
import type { PhaseAnswers } from '../../mentalScale/instruments/phaseRatings';
import type { ScalePhase } from '../../mentalScale/scaleRecordsApi';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow';

export type EffectExecutionDependencies = {
  createRun(input: CreateRunInput): Promise<{ runId: string }>;
  emitEvent(input: EmitEventInput): Promise<unknown>;
  finishRun(runId: string, status: 'completed' | 'aborted'): Promise<unknown>;
  saveScale(
    state: EffectEvaluationFlowState,
    phase: ScalePhase,
    answers: PhaseAnswers,
  ): Promise<{ id: string }>;
  preferences(): ExperimentPreferences;
  consumeRecordingConfirmation(): void;
  userId(): string | null;
  paradigmActive(): boolean;
  subjectSelected(subjectId: string): void;
  wallNow(): number;
  monotonicNow(): number;
};
