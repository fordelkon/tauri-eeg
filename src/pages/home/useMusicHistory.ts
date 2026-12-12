import { useEffect, useMemo, useRef, useState } from 'react';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import { listMusicHistory } from '../../music/musicGenerationApi';

const emptyHistory: GeneratedMusicHistoryItem[] = [];

/**
 * Shared music-history loader for the regulation surfaces that play generated
 * tracks (the music regulation page and the effect-evaluation embedded
 * preflight). Hide a previous account's results immediately when a query
 * changes, before the new effect runs. Ignore late responses after cleanup.
 *
 * No user (logged out) clears the list instead of loading.
 */
export function useMusicHistory(options: {
  userId: string | undefined;
  limit?: number;
  reloadKey?: number;
  onError?: (reason: unknown) => void;
}): {
  items: GeneratedMusicHistoryItem[];
  setItems: React.Dispatch<React.SetStateAction<GeneratedMusicHistoryItem[]>>;
  isLoading: boolean;
  failed: boolean;
} {
  const { userId, limit, reloadKey = 0, onError } = options;
  const [items, setItems] = useState<GeneratedMusicHistoryItem[]>([]);
  const query = useMemo(() => ({ userId, limit, reloadKey }), [userId, limit, reloadKey]);
  const [settled, setSettled] = useState<{ query: typeof query; failed: boolean } | null>(null);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    const { userId, limit } = query;
    if (!userId) {
      setItems([]);
      setSettled(null);
      return undefined;
    }

    let isMounted = true;
    listMusicHistory(userId, limit)
      .then((loaded) => {
        if (!Array.isArray(loaded)) throw new Error('音乐历史记录格式错误');
        if (isMounted) {
          setItems(loaded);
          setSettled({ query, failed: false });
        }
      })
      .catch((reason: unknown) => {
        if (isMounted) {
          setItems([]);
          setSettled({ query, failed: true });
          onErrorRef.current?.(reason);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [query]);

  const current = settled?.query === query;
  return {
    items: current ? items : emptyHistory,
    setItems,
    isLoading: Boolean(userId) && !current,
    failed: current && settled.failed,
  };
}
