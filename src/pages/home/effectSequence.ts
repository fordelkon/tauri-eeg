import type { EffectCondition } from './effectEvaluationFlow/constants';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow/state';
import type { InductionPoolStatus } from './effectInductionPool';
import type { ParadigmVideoEntry } from '../../paradigm/types';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';

export const MAX_SEQUENCE_ROUNDS = 6;
export const MAX_INDUCTION_CLIPS = 3;
export const MAX_REGULATION_CLIPS = 12;
export const SEQUENCE_MUSIC_LIMIT = 100;

export type EffectSequenceClip = { mediaId: string; path: string };
export type EffectSequenceRound = {
  induction: EffectSequenceClip[];
  regulation: EffectSequenceClip[];
};
export type EffectSequence = {
  protocol: 'effect_sequence_v2';
  seriesId: string;
  userId: string;
  /** One-based; within a phase the player and event IDs use zero-based indices. */
  round: number;
  rounds: EffectSequenceRound[];
};

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0');
}

/** Session storage is untrusted. Validate every round, including future clips.
 * The live library/owner check is separate and runs before each acquisition. */
export function isEffectSequence(
  value: unknown,
  condition: EffectCondition,
): value is EffectSequence {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Partial<EffectSequence>;
  if (
    plan.protocol !== 'effect_sequence_v2' ||
    !nonempty(plan.seriesId) ||
    !nonempty(plan.userId) ||
    !Array.isArray(plan.rounds) ||
    !plan.rounds.length ||
    plan.rounds.length > MAX_SEQUENCE_ROUNDS ||
    typeof plan.round !== 'number' ||
    !Number.isInteger(plan.round) ||
    plan.round < 1 ||
    plan.round > plan.rounds.length
  )
    return false;

  const ids = { induction: new Set<string>(), regulation: new Set<string>() };
  const paths = new Set<string>();
  const first = plan.rounds[0];
  for (const round of plan.rounds) {
    if (
      !round ||
      !Array.isArray(round.induction) ||
      !Array.isArray(round.regulation) ||
      round.induction.length < 1 ||
      round.induction.length > MAX_INDUCTION_CLIPS ||
      round.regulation.length > MAX_REGULATION_CLIPS ||
      (round.regulation.length === 0) !== (condition === 'natural_recovery') ||
      round.induction.length !== first.induction.length ||
      round.regulation.length !== first.regulation.length
    )
      return false;

    for (const phase of ['induction', 'regulation'] as const) {
      for (const clip of round[phase]) {
        if (!clip || !nonempty(clip.mediaId) || !nonempty(clip.path)) return false;
        const path = clip.path.replace(/\\/g, '/').toLowerCase();
        if (ids[phase].has(clip.mediaId) || paths.has(path)) return false;
        ids[phase].add(clip.mediaId);
        paths.add(path);
      }
    }
  }
  return true;
}

export function sequenceRunMaterials(plan: EffectSequence) {
  const { protocol, seriesId, round, rounds } = plan;
  const { induction, regulation } = rounds[round - 1];
  return { protocol, seriesId, round, rounds: rounds.length, induction, regulation };
}

/** Match both identity and path; never play arbitrary paths from sessionStorage. */
export function verifyRoundPool(
  plan: EffectSequence,
  owner: string | undefined,
  induction: readonly ParadigmVideoEntry[] | null,
  regulation: readonly (ParadigmVideoEntry | GeneratedMusicHistoryItem)[] | null,
): InductionPoolStatus {
  const round = plan.rounds[plan.round - 1];
  const find = ({ mediaId, path }: EffectSequenceClip) =>
    induction?.find((video) => video.videoId === mediaId && video.absolutePath === path);
  const entry = find(round.induction[0]);
  if (
    owner !== plan.userId ||
    !entry ||
    !round.induction.every(find) ||
    !round.regulation.every(({ mediaId, path }) =>
      regulation?.some((item) =>
        'videoId' in item
          ? item.videoId === mediaId && item.absolutePath === path
          : item.id === mediaId && item.filePath === path,
      ),
    )
  ) {
    return { kind: 'blocked', copy: '本轮计划与当前账号或素材库不符。请返回实验设置核对素材。' };
  }
  return { kind: 'ready', entry };
}

export function nextEffectRound(
  state: EffectEvaluationFlowState,
): EffectEvaluationFlowState | null {
  const { sequence } = state;
  if (
    !sequence ||
    state.step !== 5 ||
    state.interrupted ||
    !state.runId ||
    !state.postRecordId ||
    state.eventLogStatus !== 'saved' ||
    sequence.round >= sequence.rounds.length
  )
    return null;
  return {
    ...state,
    step: 1,
    runId: null,
    eventLogStatus: 'not-started',
    preInductionRecordId: null,
    baselineRecordId: null,
    postRecordId: null,
    regulationStartedAtMs: null,
    regulationStartedAtMonotonicMs: null,
    regulationSkipped: false,
    sequence: { ...sequence, round: sequence.round + 1 },
    sequencePending: true,
  };
}
