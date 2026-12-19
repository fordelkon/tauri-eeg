import GraphicEqRoundedIcon from '@mui/icons-material/GraphicEqRounded';
import { useEffect, useState, type CSSProperties } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { MUSIC_GENERATED_EVENT, deleteMusicHistoryItem } from '../../music/musicGenerationApi';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import { describeFriendlyError } from '../../ui/friendlyError';
import { isTauriAvailable } from '../../ui/tauriEnvironment';
import { MusicHistoryDrawer } from './MusicHistoryDrawer';
import { MusicPlayerCard } from './MusicPlayerCard';
import { MusicGenerator } from './MusicGenerator';
import { MAX_GENERATED_ITEMS } from './musicRegulationOptions';
import { RegulationSessionBanner } from './regulationSessionBanner';
import { useEffectRegulationContext } from './useEffectRegulationContext';
import { useMusicQueue } from './useMusicQueue';
import styles from './MusicRegulation.module.css';

export default function MusicRegulation() {
  const { currentUser } = useAuth();
  // Effect-evaluation session context (R4/F4): while this page hosts a live
  // regulation window, the banner shows the target emotion and remaining
  // time, and the window's zero tick keeps playback stopped.
  const regulationContext = useEffectRegulationContext('music', () => {
    audioRef.current?.pause();
  });
  const [error, setError] = useState<string | null>(null);
  const {
    activeAsset,
    activeIndex,
    assets,
    audioRef,
    handleTogglePlay,
    handleTrackChange,
    isPlaying,
    playActiveAudio,
    setActiveIndex,
    setGeneratedItems,
    setIsPlaying,
  } = useMusicQueue({
    userId: currentUser?.id,
    onLoadError: (reason: unknown) => setError(describeFriendlyError(reason, '加载生成记录')),
    onPlaybackError: (message: string) => setError(message),
  });
  const [isGenerating, setIsGenerating] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const coverStyle = activeAsset
    ? ({
        '--cover-accent': activeAsset.cover.accent,
        '--cover-angle': `${activeAsset.cover.angle}deg`,
        '--cover-primary': activeAsset.cover.primary,
        '--cover-secondary': activeAsset.cover.secondary,
      } as CSSProperties)
    : undefined;

  useEffect(() => {
    const handleGeneratedMusic = (event: Event) => {
      const item = (event as CustomEvent<GeneratedMusicHistoryItem>).detail;

      if (!item) {
        return;
      }

      setGeneratedItems((items) =>
        [item, ...items.filter((existing) => existing.id !== item.id)].slice(
          0,
          MAX_GENERATED_ITEMS,
        ),
      );
      setActiveIndex(0);
    };

    window.addEventListener(MUSIC_GENERATED_EVENT, handleGeneratedMusic);

    return () => window.removeEventListener(MUSIC_GENERATED_EVENT, handleGeneratedMusic);
  }, [setActiveIndex, setGeneratedItems]);

  useEffect(() => {
    if (!isHistoryOpen) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsHistoryOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isHistoryOpen]);

  const handleDeleteHistoryItem = async (itemId: string, index: number) => {
    if (!currentUser || deletingItemId) {
      return;
    }

    const audio = audioRef.current;
    const deletingActiveAsset = index === activeIndex;

    if (deletingActiveAsset) {
      audio?.pause();
    }

    setError(null);
    setDeletingItemId(itemId);

    try {
      await deleteMusicHistoryItem(currentUser.id, itemId);
      setGeneratedItems((items) => items.filter((item) => item.id !== itemId));
      setActiveIndex((currentIndex) => {
        if (index < currentIndex) {
          return currentIndex - 1;
        }

        if (index === currentIndex) {
          return Math.max(0, currentIndex - 1);
        }

        return currentIndex;
      });
    } catch (reason) {
      setError(describeFriendlyError(reason, '删除曲目'));
    } finally {
      setDeletingItemId(null);
    }
  };

  return (
    <section
      className={`${styles.workspace} mx-auto flex w-full flex-col`}
      aria-label="音乐调控工作区"
    >
      <header className={`${styles.header} flex items-start justify-between`}>
        <div>
          <div className={styles.eyebrow}>音乐调控播放器</div>
          <h1 className={styles.title}>WAV 音乐生成</h1>
        </div>
        <div className={`${styles.statusBar} flex flex-wrap items-center justify-end`}>
          <span
            className={`${styles.statusPill} inline-flex items-center ${isPlaying ? styles.playing : styles.idle}`}
          >
            <GraphicEqRoundedIcon fontSize="small" />
            {isGenerating ? '生成中' : isPlaying ? '播放中' : '就绪'}
          </span>
          <span>{assets.length} 首 WAV</span>
        </div>
      </header>

      <RegulationSessionBanner context={regulationContext} className={styles.effectSessionBanner} />

      {error ? (
        isTauriAvailable() ? (
          <div className={styles.errorBanner} role="alert">
            {error}
          </div>
        ) : (
          // Browser preview: generation and history live behind Tauri commands,
          // so the failure is the environment — degrade to a calm notice.
          <div className={styles.environmentNotice} role="status">
            当前为浏览器预览,音乐生成与生成记录需在桌面应用中使用。
          </div>
        )
      ) : null}

      <div className={`${styles.contentGrid} grid`}>
        <MusicGenerator
          onGeneratingChange={(busy) => {
            if (busy) setError(null);
            setIsGenerating(busy);
          }}
          onGenerated={() => {
            // The generated item arrives via MUSIC_GENERATED_EVENT before this callback.
            window.setTimeout(() => void playActiveAudio(), 0);
          }}
        />

        <div className={`${styles.lowerGrid} grid items-start`}>
          <div className="min-w-0">
            <MusicPlayerCard
              activeAsset={activeAsset}
              assetCount={assets.length}
              activeIndex={activeIndex}
              isPlaying={isPlaying}
              audioRef={audioRef}
              coverStyle={coverStyle}
              onTogglePlay={() => {
                void handleTogglePlay();
              }}
              onTrackChange={(nextIndex) => {
                void handleTrackChange(nextIndex);
              }}
              onOpenHistory={() => setIsHistoryOpen(true)}
            />
          </div>
        </div>
      </div>

      {isHistoryOpen ? (
        <MusicHistoryDrawer
          assets={assets}
          activeIndex={activeIndex}
          deletingItemId={deletingItemId}
          onClose={() => setIsHistoryOpen(false)}
          onSelectTrack={(index) => {
            setIsHistoryOpen(false);
            void handleTrackChange(index);
          }}
          onDeleteItem={(itemId, index) => {
            void handleDeleteHistoryItem(itemId, index);
          }}
        />
      ) : null}

      {activeAsset ? (
        <audio
          ref={audioRef}
          src={activeAsset.mediaUrl}
          preload="auto"
          onEnded={() => {
            void handleTrackChange(activeIndex + 1);
          }}
          onPause={() => setIsPlaying(false)}
          onPlay={() => setIsPlaying(true)}
          onError={() => setError('音频加载失败，请重新生成或选择其他曲目。')}
        />
      ) : null}
    </section>
  );
}
