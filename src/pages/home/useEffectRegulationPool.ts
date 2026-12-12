import { useMemo } from 'react';
import type { EffectRegulationMethod, InductionPoolStatus } from './effectEvaluationFlow';
import { describeRegulationPoolStatus, type RegulationPoolStatus } from './effectRegulationPool';
import {
  MUSIC_HISTORY_PLAYER_LIMIT,
  trimMusicHistoryForPlayer,
} from './effectRegulationPlayerModel';
import type { useEffectInductionPool } from './useEffectInductionPool';
import { useMusicHistory } from './useMusicHistory';

type MusicStatus = 'loading' | 'failed' | 'empty' | 'ready';

/** Gate run creation, before consuming the one-use formal recording confirmation. */
export function checkEffectMaterials(
  induction: InductionPoolStatus,
  method: EffectRegulationMethod | null,
  video: RegulationPoolStatus,
  music: MusicStatus,
): InductionPoolStatus {
  if (induction.kind !== 'ready') return induction;
  if (method === 'video' && video.kind === 'blocked') return video;
  if (method === 'music' && music !== 'ready') {
    const messages = {
      loading: '正在检查音乐素材…',
      failed: '音乐记录读取失败，请返回实验设置后重试。',
      empty: '当前账号没有可播放的音乐，请先在音乐调控页生成曲目，再从实验设置进入。',
    };
    return { kind: 'blocked', copy: messages[music] };
  }
  return induction;
}

export function useEffectRegulationPool(
  method: EffectRegulationMethod | null,
  materials: ReturnType<typeof useEffectInductionPool>,
) {
  const { calm, musicOwner } = materials;
  const regulationPoolStatus = useMemo(() => describeRegulationPoolStatus(calm), [calm]);
  const history = useMusicHistory({
    userId: method === 'music' ? musicOwner : undefined,
    limit: MUSIC_HISTORY_PLAYER_LIMIT,
  });
  const musicTracks = useMemo(
    () =>
      trimMusicHistoryForPlayer(
        history.items.filter(
          (item) => item?.id && typeof item.filePath === 'string' && item.filePath.trim(),
        ),
      ),
    [history.items],
  );
  const music = history.isLoading
    ? 'loading'
    : history.failed
      ? 'failed'
      : musicTracks.length
        ? 'ready'
        : 'empty';
  return {
    inductionStatus: checkEffectMaterials(
      materials.inductionStatus,
      method,
      regulationPoolStatus,
      music,
    ),
    isInductionPoolLoading: materials.isLoading || history.isLoading,
    isRegulationPoolLoading: method === 'video' && materials.isLoading,
    regulationPoolStatus,
    musicTracks,
  };
}
