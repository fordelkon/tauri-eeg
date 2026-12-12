import { useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import Button from '@mui/material/Button';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import { toPlayableVideoUrl } from '../../video/videoRegulationCatalog';
import styles from './EffectEvaluation.module.css';

type Props = {
  tracks: readonly GeneratedMusicHistoryItem[];
  remainingSeconds: number | null;
  interrupted?: boolean;
  onPlaying: (mediaId: string, details?: unknown) => void;
  onError: () => void;
};
export default function EffectRegulationPlayer({
  tracks,
  remainingSeconds,
  interrupted,
  onPlaying,
  onError,
}: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const onsetRef = useRef(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = tracks.find((item) => item.id === activeId);
  useEffect(() => {
    if (remainingSeconds === 0 || interrupted) audioRef.current?.pause();
  }, [remainingSeconds, interrupted]);
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
    };
  }, [activeId]);
  const start = () => {
    if (!ready || !active || interrupted) return;
    setRequested(true);
    void audioRef.current?.play().catch(() => {
      setError('音乐播放失败，本次实验中断。');
      onError();
    });
  };
  return (
    <section className={styles.regulationPlayer} aria-label="音乐调控准备与播放">
      <p className={styles.panelHint} role="status">
        {requested
          ? '播放开始后自动计时，本次曲目已锁定。'
          : '请选择一首音乐，预载完成后即可开始播放。'}
      </p>
      {tracks.length === 0 && !interrupted ? (
        <p role="alert">暂无可播放音乐，请先在音乐调控页生成素材，再开始新的实验。</p>
      ) : null}
      <ul className={styles.musicHistoryList}>
        {tracks.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              className={`${styles.musicHistoryItem} ${activeId === item.id ? styles.musicHistoryItemActive : ''}`}
              disabled={requested || interrupted}
              aria-pressed={activeId === item.id}
              onClick={() => {
                if (activeId === item.id) return;
                setReady(false);
                setActiveId(item.id);
              }}
            >
              曲目 {index + 1}
            </button>
          </li>
        ))}
      </ul>
      {active ? (
        <audio
          key={active.id}
          ref={audioRef}
          src={toPlayableVideoUrl(active.filePath, convertFileSrc)}
          preload="auto"
          loop
          onCanPlay={() => setReady(true)}
          onPlaying={() => {
            if (!onsetRef.current) {
              onsetRef.current = true;
              onPlaying(active.id, { path: active.filePath, prompt: active.prompt });
            }
          }}
          onError={() => {
            setError('音乐文件不可用，本次实验中断。');
            onError();
          }}
        />
      ) : null}
      {!requested ? (
        <Button variant="contained" disabled={!ready || interrupted} onClick={start}>
          {ready ? '开始播放并计时' : active ? '正在预载音乐…' : '请先选择音乐'}
        </Button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
