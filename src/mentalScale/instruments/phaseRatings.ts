import type { EffectTargetEmotion } from '../../pages/home/effectEvaluationFlow/constants';
import type { ScalePhase } from '../scaleRecordsApi';

/** Local, phase-specific prompts for exploratory comparisons of the same target emotion. */
export const PHASE_SCALE_ID = 'effect_emotion_probe_zh_v1';
const targetLabels = { anxiety: '焦虑', depression: '悲伤', fear: '恐惧' } as const;
const phaseItems = {
  pre_induction: {
    id: 'beforeIntensity',
    question: (label: string) => `观看前，此刻你的${label}有多强？`,
  },
  baseline: {
    id: 'afterVideoIntensity',
    question: (label: string) => `看完视频后，你现在感受到多强的${label}？`,
  },
  post: {
    id: 'afterConditionIntensity',
    question: (label: string) => `本轮结束时，你此刻的${label}程度如何？`,
  },
} as const;

export const ratingAnchors = [
  '完全没有',
  '轻微',
  '有一些',
  '中等',
  '较强',
  '很强',
  '极其强烈',
] as const;
export type PhaseItemId = (typeof phaseItems)[ScalePhase]['id'];
export type PhaseRatings = Partial<Record<PhaseItemId, number>>;
export type PhaseAnswers = { ratings: PhaseRatings };

export function phaseQuestion(emotion: EffectTargetEmotion, phase: ScalePhase) {
  const { id, question } = phaseItems[phase];
  return { id, label: question(targetLabels[emotion]) };
}

export function isPhaseRating(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7;
}

export function buildPhaseMeasurement(
  { ratings }: PhaseAnswers,
  emotion: EffectTargetEmotion,
  phase: ScalePhase,
) {
  const target = emotion === 'depression' ? 'sadness' : emotion;
  const score = ratings[phaseItems[phase].id];
  if (Object.keys(ratings).length !== 1 || !isPhaseRating(score)) {
    throw new Error('请为本阶段的问题选择 1–7 的整数。');
  }
  return {
    scaleId: PHASE_SCALE_ID,
    dimensionScores: { [target]: score },
    rawAnswers: { ratings: { ...ratings }, timeframe: 'now' },
    measuredDimensions: [target],
  };
}
