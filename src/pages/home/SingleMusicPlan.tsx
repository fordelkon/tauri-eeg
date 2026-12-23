import { useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { toPlayableVideoUrl } from '../../video/videoRegulationCatalog';
import { useMusicHistory } from './useMusicHistory';
import {
  MUSIC_HISTORY_PLAYER_LIMIT,
  musicChoiceLabel,
  musicPlaybackHint,
} from './effectRegulationPlayerModel';
import styles from './ExperimentSettings.module.css';

type Props = {
  userId: string;
  selected?: string;
  disabled: boolean;
  minutes: number;
  onSelect: (id?: string) => void;
};

export function SingleMusicPlan({ userId, selected, disabled, minutes, onSelect }: Props) {
  const [open, setOpen] = useState(!!selected);
  const history = useMusicHistory({
    userId: open ? userId : undefined,
    limit: MUSIC_HISTORY_PLAYER_LIMIT,
  });
  const choices = history.items.filter((item) => item.id && item.filePath?.trim());
  const track = choices.find((item) => item.id === selected);
  if (!open)
    return (
      <button
        type="button"
        disabled={disabled}
        className={styles.ghostButton}
        onClick={() => setOpen(true)}
      >
        提前选曲
      </button>
    );
  return (
    <>
      <label>
        提前选曲
        <select
          aria-label="提前选曲"
          disabled={disabled || history.isLoading}
          value={track?.id ?? ''}
          onChange={(e) => onSelect(e.currentTarget.value || undefined)}
        >
          <option value="">诱发后再选或生成</option>
          {choices.map((item) => (
            <option key={item.id} value={item.id}>
              {musicChoiceLabel(item)}
            </option>
          ))}
        </select>
      </label>
      {history.isLoading ? (
        <p role="status">正在读取曲目…</p>
      ) : track ? (
        <TrackCheck
          key={track.id}
          path={track.filePath}
          hint={musicPlaybackHint(track.durationSeconds, minutes)}
        />
      ) : (
        <p className={styles.muted}>
          {history.failed
            ? '无法读取历史曲目。'
            : !choices.length
              ? '暂无可用曲目。'
              : '可先选定一首音乐并检查能否播放。'}
        </p>
      )}
      {selected && (
        <button
          type="button"
          disabled={disabled}
          className={styles.ghostButton}
          onClick={() => onSelect()}
        >
          取消预选
        </button>
      )}
    </>
  );
}

function TrackCheck({ path, hint }: { path: string; hint: string }) {
  const [message, setMessage] = useState('正在检查音频…');
  return (
    <>
      <audio
        preload="auto"
        src={toPlayableVideoUrl(path, convertFileSrc)}
        onCanPlay={() => setMessage('音频已就绪。' + hint)}
        onError={() => setMessage('无法读取音频。请更换曲目或取消预选。')}
      />
      <p className={styles.muted} role="status">
        {message}
      </p>
    </>
  );
}
