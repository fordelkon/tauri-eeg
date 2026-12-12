import Modal from '@mui/material/Modal';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { canUseRehearsalTools } from '../../experiment/buildMode';
import { isTauriAvailable } from '../../ui/tauriEnvironment';
import type { VideoOnsetInfo } from '../../ui/videoFrameOnset';
import { toPlayableVideoUrl } from '../../video/videoRegulationCatalog';
import type { EffectSequenceClip } from './effectSequence';
import {
  bindSequencePlayback,
  type ClipEndObservation,
  type SequencePlayback,
} from './effectSequencePlayback';
import { useParticipantFullscreen } from './useParticipantFullscreen';
import { TEST_SKIP_LABEL, useTestSkip } from './useTestSkip';
import fixation from './EffectRestFixation.module.css';
import shared from './EffectEvaluation.module.css';
import styles from './EffectSequencePlayer.module.css';

export type EffectSequencePlayerProps = {
  phase: 'induction' | 'condition';
  kind: 'video' | 'music';
  clips: readonly EffectSequenceClip[];
  index: number;
  slotMs: number | null;
  rehearsal: boolean;
  onOnset: (index: number, onset?: VideoOnsetInfo) => void;
  onEnd: (index: number, skipped: boolean, observation: ClipEndObservation) => void;
  onError: (index: number) => void;
  onExit: () => void;
};

type Stage = 'loading' | 'ready' | 'playing' | 'closed';
type MediaProps = Pick<EffectSequencePlayerProps, 'kind' | 'slotMs'> & {
  src: string;
  active: boolean;
  started: boolean;
  player: MutableRefObject<SequencePlayback | null>;
  onReady: () => void;
  onOnset: (info?: VideoOnsetInfo) => void;
  onEnd: (skipped: boolean, observation: ClipEndObservation) => void;
  onError: () => void;
};

/** Promotion from preload to active keeps the buffered DOM element. Only
 * the active element owns playback listeners, frame callbacks and clocks. */
function SequenceMedia(props: MediaProps) {
  const { kind, slotMs, src, active, started, player } = props;
  const element = useRef<HTMLMediaElement | null>(null);
  const latest = useRef(props);
  const attach = useCallback((node: HTMLMediaElement | null) => {
    if (!node && element.current) {
      element.current.removeAttribute('src');
      element.current.load();
    }
    element.current = node;
  }, []);

  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    const media = element.current;
    if (!active || !media) return;
    const session = bindSequencePlayback(media, {
      kind,
      slotMs,
      onReady: () => latest.current.onReady(),
      onPresent: () => {
        media.dataset.presenting = 'true';
      },
      onOnset: (info) => latest.current.onOnset(info),
      onEnd: (skipped, observation) => {
        delete media.dataset.presenting;
        latest.current.onEnd(skipped, observation);
      },
      onError: () => {
        delete media.dataset.presenting;
        latest.current.onError();
      },
    });
    player.current = session;
    return () => {
      session.dispose();
      if (player.current === session) player.current = null;
    };
  }, [active, kind, player, slotMs]);

  useLayoutEffect(() => {
    if (active && started) player.current?.start();
  }, [active, started, player]);

  const attributes = {
    ref: attach,
    src,
    preload: 'auto',
    'data-active': active || undefined,
    'data-preload': !active || undefined,
    'aria-hidden': !active || undefined,
    disableRemotePlayback: true,
  };
  return kind === 'music' ? (
    <audio {...attributes} />
  ) : (
    <video
      {...attributes}
      className={styles.video}
      playsInline
      disablePictureInPicture
      onContextMenu={(event) => event.preventDefault()}
    />
  );
}

/** Mounted once per phase. The executor alone chooses when index advances. */
export function EffectSequencePlayer({
  phase,
  kind,
  clips,
  index,
  slotMs,
  rehearsal,
  onOnset,
  onEnd,
  onError,
  onExit,
}: EffectSequencePlayerProps) {
  const [stage, setStage] = useState<Stage>('loading');
  const player = useRef<SequencePlayback | null>(null);
  const closed = useRef(false);
  const { enterFullscreen, leaveFullscreen } = useParticipantFullscreen();
  const music = kind === 'music';
  const started = stage === 'playing';
  const allowSkip = canUseRehearsalTools(rehearsal ? 'rehearsal' : 'formal');
  const clip = clips[index];

  const skip = useCallback(() => player.current?.skip(), []);
  useTestSkip(allowSkip && started, skip);

  const close = useCallback(
    (report: () => void) => {
      if (closed.current) return;
      closed.current = true;
      player.current?.dispose();
      setStage('closed');
      leaveFullscreen();
      report();
    },
    [leaveFullscreen],
  );

  useEffect(() => {
    if (!clip) close(() => onError(index));
  }, [clip, close, index, onError]);

  useEffect(() => {
    // Removing the start button can leave focus on document.body until the
    // modal trap runs. Abort even in that gap, before a clip deadline fires.
    function exit(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      close(onExit);
    }
    window.addEventListener('keydown', exit, true);
    return () => window.removeEventListener('keydown', exit, true);
  }, [close, onExit]);

  function start() {
    if (stage !== 'ready' || closed.current) return;
    setStage('playing');
    void enterFullscreen().then(() => {
      if (closed.current || !player.current) leaveFullscreen();
    });
  }

  return (
    <Modal open hideBackdrop>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={music ? '音乐呈现' : '视频呈现'}
        tabIndex={-1}
        data-playing={started || undefined}
        className={styles.screen}
      >
        {stage !== 'closed' &&
          clips
            .slice(index, index + 2)
            .map((item, offset) => (
              <SequenceMedia
                key={item.mediaId}
                src={toPlayableVideoUrl(item.path, isTauriAvailable() ? convertFileSrc : undefined)}
                kind={kind}
                active={offset === 0}
                started={started}
                player={player}
                slotMs={slotMs}
                onReady={() => setStage((current) => (current === 'loading' ? 'ready' : current))}
                onOnset={(onset) => onOnset(index, onset)}
                onEnd={(skipped, observation) => onEnd(index, skipped, observation)}
                onError={() => close(() => onError(index))}
              />
            ))}
        {started && music && <span className={fixation.cross} aria-hidden="true" />}
        {(stage === 'loading' || stage === 'ready') && (
          <div className={shared.fullscreenReadyCue}>
            <span role="status">{stage === 'ready' ? '准备就绪' : '正在加载素材…'}</span>
            <h2>{music ? '准备聆听音乐' : '准备观看视频'}</h2>
            <p>
              {music ? '聆听时请注视中央十字。' : '请保持注视屏幕。'}
              {clips.length > 1 && '各段将自动连续播放。'}
              {phase === 'induction' && '结束后请记录此刻的感受。'}
            </p>
            <p>按 Esc 将立即中止整轮实验。</p>
            {allowSkip && <p>排练中按 {TEST_SKIP_LABEL} 可跳过当前片段。</p>}
            <button
              type="button"
              className={shared.fullscreenStagePrimaryAction}
              disabled={stage !== 'ready'}
              onClick={start}
            >
              {music ? '开始播放音乐' : '开始播放视频'}
            </button>
          </div>
        )}
      </section>
    </Modal>
  );
}
