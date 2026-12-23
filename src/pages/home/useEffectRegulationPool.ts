import { useMemo } from 'react';
import type { EffectRegulationMethod, InductionPoolStatus } from './effectEvaluationFlow';
import { describeRegulationPoolStatus, type RegulationPoolStatus } from './effectRegulationPool';
import {
  MUSIC_HISTORY_PLAYER_LIMIT,
  trimMusicHistoryForPlayer,
} from './effectRegulationPlayerModel';
import type { useEffectInductionPool } from './useEffectInductionPool';
import { useMusicHistory } from './useMusicHistory';
import { SEQUENCE_MUSIC_LIMIT, verifyRoundPool, type EffectSequence } from './effectSequence';

type MusicStatus = 'loading' | 'failed' | 'empty' | 'ready';

/** Gate run creation, before consuming the one-use formal recording confirmation. */
export function checkEffectMaterials(
  induction: InductionPoolStatus,
  method: EffectRegulationMethod | null,
  video: RegulationPoolStatus,
  music: MusicStatus,
  requiresPlaylist = false,
): InductionPoolStatus {
  if (induction.kind !== 'ready') return induction;
  if (method === 'video' && video.kind === 'blocked') return video;
  if (method === 'music' && requiresPlaylist && music !== 'ready') {
    const messages = {
      loading: '正在检查音乐素材…',
      failed: '音乐记录读取失败，请返回实验设置后重试。',
      empty: '未找到本轮计划的音乐，请返回实验设置核对曲目。',
    };
    return { kind: 'blocked', copy: messages[music] };
  }
  return induction;
}

export function useEffectRegulationPool(
  method: EffectRegulationMethod | null,
  materials: ReturnType<typeof useEffectInductionPool>,
  sequence?: EffectSequence,
  musicId?: string,
) {
  const { calm, musicOwner } = materials;
  const limit = sequence ? SEQUENCE_MUSIC_LIMIT : MUSIC_HISTORY_PLAYER_LIMIT;
  const regulationPoolStatus = useMemo(() => describeRegulationPoolStatus(calm), [calm]);
  const history = useMusicHistory({
    userId: method === 'music' ? musicOwner : undefined,
    limit,
  });
  const musicTracks = useMemo(
    () =>
      trimMusicHistoryForPlayer(
        history.items.filter(
          (item) => item?.id && typeof item.filePath === 'string' && item.filePath.trim(),
        ),
        limit,
      ),
    [history.items, limit],
  );
  const music = history.isLoading
    ? 'loading'
    : history.failed
      ? 'failed'
      : musicTracks.length
        ? 'ready'
        : 'empty';
  const status = checkEffectMaterials(
    materials.inductionStatus,
    method,
    regulationPoolStatus,
    music,
    Boolean(sequence),
  );
  return {
    inductionStatus:
      musicId && !musicTracks.some((t) => t.id === musicId)
        ? { kind: 'blocked' as const, copy: '未找到预选曲目，请返回实验设置重新选择或取消预选。' }
        : sequence && status.kind === 'ready'
          ? verifyRoundPool(
              sequence,
              musicOwner,
              materials.pool,
              method === 'music' ? musicTracks : calm,
            )
          : status,
    isInductionPoolLoading:
      materials.isLoading || Boolean((sequence || musicId) && history.isLoading),
    musicHistoryFailed: history.failed,
    isRegulationPoolLoading: method === 'video' && materials.isLoading,
    regulationPoolStatus,
    musicTracks,
  };
}
