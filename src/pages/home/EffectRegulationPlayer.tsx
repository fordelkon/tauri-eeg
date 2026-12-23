import { useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import Button from '@mui/material/Button';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import { toPlayableVideoUrl } from '../../video/videoRegulationCatalog';
import { EffectRestFixation } from './EffectRestFixation';
import { useParticipantFullscreen } from './useParticipantFullscreen';
import { canUseRehearsalTools } from '../../experiment/buildMode';
import { TEST_SKIP_LABEL } from './useTestSkip';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow';
import { MusicGenerator } from './MusicGenerator';
import {
  formatMusicDurationLabel,
  formatMusicHistoryTime,
  musicPlaybackHint,
  trimMusicHistoryForPlayer,
} from './effectRegulationPlayerModel';
import styles from './EffectEvaluation.module.css';

type Props = {
  tracks: readonly GeneratedMusicHistoryItem[];
  historyFailed: boolean;
  state: EffectEvaluationFlowState;
  onElapsed: () => void;
  onSkip: () => void;
  onExit: () => void;
  onPlaying: (mediaId: string, details?: unknown) => void;
  onError: () => void;
};
export default function EffectRegulationPlayer({
  tracks,
  historyFailed,
  state,
  onElapsed,
  onSkip,
  onExit,
  onPlaying,
  onError,
}: Props) {
  const { interrupted } = state;
  const { enterFullscreen } = useParticipantFullscreen();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const onsetRef = useRef(false);
  const [active, setActive] = useState<GeneratedMusicHistoryItem | null>(
    () => tracks.find((t) => t.id === state.musicId) ?? null,
  );
  const [history, setHistory] = useState(Boolean(state.musicId));
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<GeneratedMusicHistoryItem[]>([]);
  const choices = trimMusicHistoryForPlayer([
    ...generated,
    ...tracks.filter((track) => !generated.some((item) => item.id === track.id)),
  ]);
  const [ready, setReady] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = (complete: () => void) => {
    audioRef.current?.pause();
    complete();
  };
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
    };
  }, [active]);
  const select = (item: GeneratedMusicHistoryItem | null) => {
    if (requested || interrupted || active === item) return;
    setReady(false);
    setActive(item);
  };
  const start = () => {
    if (!ready || !active || interrupted || requested || !audioRef.current) return;
    setRequested(true);
    void enterFullscreen();
    void audioRef.current?.play().catch(() => {
      setError('音乐播放失败，本次实验中断。');
      onError();
    });
  };
  return (
    <section
      className={styles.regulationPlayer}
      aria-label="音乐调控准备与播放"
      data-music-preparation={(!requested && !interrupted) || undefined}
    >
      {requested && !interrupted && (
        <EffectRestFixation
          state={state}
          onElapsed={() => stop(onElapsed)}
          onSkip={() => stop(onSkip)}
          onExit={onExit}
        />
      )}
      {!requested && !interrupted && (
        <>
          <div className={styles.stageSecondaryRow}>
            {choices.length > 0 && (
              <Button
                disabled={generating}
                onClick={() => {
                  select(null);
                  setHistory(!history);
                }}
              >
                {history ? '生成新音乐' : '使用已有曲目'}
              </Button>
            )}
            {!history && active && <Button onClick={() => select(null)}>重新生成</Button>}
          </div>
          {historyFailed && !active && <p role="status">已有曲目读取失败，仍可生成新音乐。</p>}
          <div hidden={history || !!active}>
            <MusicGenerator
              embedded
              onGenerated={(item) => {
                setGenerated((items) => trimMusicHistoryForPlayer([item, ...items]));
                select(item);
              }}
              onGeneratingChange={(busy) => {
                setGenerating(busy);
                if (busy) {
                  select(null);
                  setHistory(false);
                }
              }}
            />
          </div>
          {active && !history && (
            <p className={styles.panelHint} role="status">
              已选中新生成的音乐 · {formatMusicDurationLabel(active.durationSeconds)}
            </p>
          )}
        </>
      )}
      {history && !requested && (
        <ul className={styles.musicHistoryList}>
          {choices.map((item, index) => (
            <li key={item.id}>
              <button
                type="button"
                className={`${styles.musicHistoryItem} ${active === item ? styles.musicHistoryItemActive : ''}`}
                disabled={interrupted}
                aria-label={`曲目 ${index + 1}`}
                aria-pressed={active === item}
                onClick={() => select(item)}
              >
                曲目 {index + 1}
                <span className={styles.musicHistoryItemMeta}>
                  {formatMusicHistoryTime(item.createdAt)} ·{' '}
                  {formatMusicDurationLabel(item.durationSeconds)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {active ? (
        <audio
          key={active.id}
          ref={audioRef}
          src={toPlayableVideoUrl(active.filePath, convertFileSrc)}
          preload="auto"
          loop
          onCanPlay={() => setReady(true)}
          onPlaying={() => {
            if (requested && !interrupted && !onsetRef.current) {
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
      {!requested && active ? (
        <>
          <p className={styles.panelHint}>
            {musicPlaybackHint(active.durationSeconds, state.durationMinutes)}
            播放时请睁眼注视中央十字，安静聆听。到时自动进入评分。按 Esc 可中止实验。
            {canUseRehearsalTools(state.runMode) && ` 排练可按 ${TEST_SKIP_LABEL} 跳过。`}
          </p>
          <Button variant="contained" disabled={!ready || interrupted} onClick={start}>
            {ready ? '开始播放并计时' : '正在预载音乐…'}
          </Button>
        </>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
