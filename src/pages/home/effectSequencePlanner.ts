import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import type { ParadigmVideoLibrary, ParadigmVideoEntry } from '../../paradigm/types';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import { MAX_REGULATION_MINUTES } from './effectEvaluationFlow/constants';
import {
  isEffectSequence,
  MAX_SEQUENCE_ROUNDS,
  MAX_INDUCTION_CLIPS,
  MAX_REGULATION_CLIPS,
  type EffectSequence,
  type EffectSequenceClip,
} from './effectSequence';

export type SequenceOptions = { rounds: number; inductionCount: number; regulationCount: number };
export type SequencePlanInput = {
  draft: EffectPreparationDraft;
  userId: string;
  library: ParadigmVideoLibrary;
  music: readonly GeneratedMusicHistoryItem[];
  previous?: EffectSequence;
  signal: AbortSignal;
  measure: (path: string, kind: 'audio' | 'video', signal: AbortSignal) => Promise<number>;
  random?: () => number;
};

const pathKey = (path: string) => path.replace(/\\/g, '/').toLowerCase();
const videoClip = (video: ParadigmVideoEntry): EffectSequenceClip => ({
  mediaId: video.videoId,
  path: video.absolutePath,
});

function candidates(
  clips: EffectSequenceClip[],
  reserved: Set<string>,
  fixed: EffectSequenceClip[] | undefined,
  previous: EffectSequenceClip[] | undefined,
  random: () => number,
) {
  // Stored paths are only used as identifiers. Never probe a path that
  // isn't also in the fresh scan or the current account's music history.
  if (fixed) {
    const paths = new Map(clips.map((clip) => [clip.mediaId, clip.path]));
    for (const clip of fixed) {
      if (paths.get(clip.mediaId) !== clip.path) {
        throw new Error(
          `原计划中的 ${clip.path.split(/[\\/]/).pop()} 已不在当前素材库或音乐记录中，请恢复素材后重试。`,
        );
      }
    }
    return fixed;
  }
  const ids = new Set<string>();
  const paths = new Set(reserved);
  const unique = clips.filter(({ mediaId, path }) => {
    if (!path?.trim() || !mediaId?.trim() || ids.has(mediaId) || paths.has(pathKey(path)))
      return false;
    ids.add(mediaId);
    paths.add(pathKey(path));
    return true;
  });
  for (let i = unique.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [unique[i], unique[j]] = [unique[j], unique[i]];
  }
  // A redraw should change the order even if every clip is needed.
  if (previous?.length && unique.length > 1) {
    const index = unique.findIndex((clip) => clip.path === previous[0].path);
    if (index >= 0) unique.push(...unique.splice(index, 1));
  }
  return unique;
}

async function takePlayable(
  input: SequencePlanInput,
  pool: EffectSequenceClip[],
  count: number,
  label: string,
  minimumSeconds = 0,
  kind: 'audio' | 'video' = 'video',
) {
  if (pool.length < count) {
    throw new Error(
      `${label}需要 ${count} 段不重复素材，当前仅有 ${pool.length} 段。请补充素材或减少轮数和每轮段数。`,
    );
  }
  const selected: EffectSequenceClip[] = [];
  let unreadable = 0;
  // Keep at most four detached media elements alive. Never inspect an
  // unneeded tail of a large library or reorder by network response time.
  for (let index = 0; index < pool.length && selected.length < count;) {
    input.signal.throwIfAborted();
    const batch = pool.slice(index, index + Math.min(4, count - selected.length));
    const durations = await Promise.all(
      batch.map(({ path }) => input.measure(path, kind, input.signal)),
    );
    input.signal.throwIfAborted();
    durations.forEach((value, i) => {
      if (!Number.isFinite(value) || value <= 0) unreadable++;
      else if (value >= minimumSeconds) selected.push(batch[i]);
    });
    index += batch.length;
  }
  if (selected.length < count) {
    const threshold = minimumSeconds
      ? `，每段至少 ${Math.ceil(minimumSeconds * 1000) / 1000} 秒`
      : '';
    const short = pool.length - selected.length - unreadable;
    const causes = [short && `时长不足 ${short} 段`, unreadable && `无法读取 ${unreadable} 段`]
      .filter(Boolean)
      .join('，');
    const guidance = input.draft.sequence
      ? '请恢复原计划中的文件后重新检查。'
      : minimumSeconds
        ? '请补充足够长的素材、缩短条件时长或调整每轮段数。'
        : '请检查文件和格式，或减少轮数及诱发段数。';
    throw new Error(
      `${label}需要 ${count} 段${threshold}，可用 ${selected.length} 段，${causes}。${guidance}`,
    );
  }
  return selected;
}

export async function planEffectSequence(input: SequencePlanInput): Promise<EffectSequence> {
  const { draft, library, userId, previous, random = Math.random } = input;
  const { sequence, options, condition, durationMinutes, method, emotion } = draft;
  if (!userId || (sequence && sequence.userId !== userId)) throw new Error('请使用原计划的账号。');
  if (!library.valid) throw new Error('请先验证素材库。');
  const valid = (n: number, max: number) => Number.isInteger(n) && n > 0 && n <= max;
  if (
    !options ||
    !valid(options.rounds, MAX_SEQUENCE_ROUNDS) ||
    !valid(options.inductionCount, MAX_INDUCTION_CLIPS) ||
    !valid(durationMinutes, MAX_REGULATION_MINUTES) ||
    (condition === 'regulation' && !valid(options.regulationCount, MAX_REGULATION_CLIPS))
  ) {
    throw new Error('请检查轮数、每轮素材数量和条件时长。');
  }
  if (
    sequence &&
    (!isEffectSequence(sequence, condition) ||
      sequence.rounds.length !== options.rounds ||
      sequence.rounds[0].induction.length !== options.inductionCount ||
      (condition === 'regulation' &&
        sequence.rounds[0].regulation.length !== options.regulationCount))
  ) {
    throw new Error('原计划与当前轮数或素材数量不符。');
  }
  const remaining = sequence?.rounds.slice(sequence.round - 1);
  const rounds = remaining?.length ?? options.rounds;
  const inductionPool = candidates(
    library[emotion].map(videoClip),
    new Set(),
    remaining?.flatMap((round) => round.induction),
    previous?.rounds[0].induction,
    random,
  );
  const induction = await takePlayable(
    input,
    inductionPool,
    rounds * options.inductionCount,
    '诱发视频',
  );
  const regulationCount = condition === 'regulation' ? options.regulationCount : 0;
  let regulation: EffectSequenceClip[] = [];
  if (regulationCount > 0) {
    const audio = method === 'music';
    const regulationPool = candidates(
      audio
        ? input.music.map(({ id, filePath }) => ({ mediaId: id, path: filePath }))
        : library.calm.map(videoClip),
      new Set(induction.map(({ path }) => pathKey(path))),
      remaining?.flatMap((round) => round.regulation),
      previous?.rounds[0].regulation,
      random,
    );
    regulation = await takePlayable(
      input,
      regulationPool,
      rounds * regulationCount,
      audio ? '当前账号的音乐' : '平静调控视频',
      (durationMinutes * 60) / regulationCount,
      audio ? 'audio' : 'video',
    );
  }
  if (sequence) return sequence;
  const take = (clips: EffectSequenceClip[], n: number, i: number) =>
    clips.slice(i * n, (i + 1) * n);
  const planned: EffectSequence = {
    protocol: 'effect_sequence_v2',
    userId,
    seriesId: crypto.randomUUID(),
    round: 1,
    rounds: Array.from({ length: rounds }, (_, i) => ({
      induction: take(induction, options.inductionCount, i),
      regulation: take(regulation, regulationCount, i),
    })),
  };
  if (!isEffectSequence(planned, condition)) throw new Error('素材计划无效，请重新检查素材库。');
  return planned;
}
