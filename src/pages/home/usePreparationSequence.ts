import { useEffect, useMemo, useState } from 'react';
import { listMusicHistory, toPlayableFileUrl } from '../../music/musicGenerationApi';
import type { ParadigmVideoLibrary } from '../../paradigm/types';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import { SEQUENCE_MUSIC_LIMIT, type EffectSequence } from './effectSequence';
import { planEffectSequence } from './effectSequencePlanner';

/** Probe the file on disk, not its requested generation length. A timeout
 * or unreadable clip is skipped in favour of the next shuffled candidate. */
export function measureSequenceClip(
  path: string,
  kind: 'audio' | 'video',
  signal: AbortSignal,
): Promise<number> {
  if (signal.aborted) return Promise.resolve(0);
  return new Promise((resolve) => {
    const media = document.createElement(kind);
    function finish() {
      const duration = media.duration;
      cleanup();
      resolve(duration);
    }
    function fail() {
      cleanup();
      resolve(0);
    }
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      media.removeEventListener('error', fail);
      media.removeEventListener('loadedmetadata', finish);
      media.removeAttribute('src');
      media.load();
    }
    const timer = setTimeout(fail, 8000);
    signal.addEventListener('abort', fail);
    media.addEventListener('error', fail);
    media.addEventListener('loadedmetadata', finish);
    media.preload = 'metadata';
    try {
      media.src = toPlayableFileUrl(path);
    } catch {
      fail();
    }
  });
}

type Request = {
  draft: EffectPreparationDraft;
  library: ParadigmVideoLibrary;
  userId: string;
  previous?: EffectSequence;
};
type Result = {
  request: Request;
  plan?: EffectSequence;
  titles?: Map<string, string>;
  error?: string;
};

export function usePreparationSequence(
  draft: EffectPreparationDraft,
  library: ParadigmVideoLibrary | null,
  userId: string,
  enabled: boolean,
) {
  const [draw, setDraw] = useState<{ previous?: EffectSequence }>({});
  const [result, setResult] = useState<Result | null>(null);
  // Request identity invalidates a stale schedule immediately. Switching
  // preparation steps (including going back to review) must not redraw it.
  const request = useMemo<Request | null>(
    () => (draft.options && library?.valid ? { draft, library, userId, ...draw } : null),
    [draft, library, userId, draw],
  );
  const current = result?.request === request ? result : null;
  const checking = enabled && !!request && !current;
  // Revalidating an unchanged directory checks the exact files again.
  // Only a new draft, another directory or an explicit redraw can replace them.
  const retained =
    request &&
    result?.request.draft === draft &&
    result.request.userId === userId &&
    result.request.library.rootPath === request.library.rootPath
      ? result.plan
      : undefined;
  useEffect(() => {
    if (!request || !checking) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function schedule(input: Request) {
      const { draft, userId } = input;
      const needsMusic = draft.condition === 'regulation' && draft.method === 'music';
      const history =
        needsMusic && userId
          ? await listMusicHistory(userId, SEQUENCE_MUSIC_LIMIT).catch(() => {
              throw new Error('无法读取当前账号的音乐记录，请重新检查。');
            })
          : [];
      signal.throwIfAborted();
      if (!Array.isArray(history)) throw new Error('音乐记录无效，请重新检查。');
      const music = history.filter(
        (item) => typeof item?.id === 'string' && typeof item.filePath === 'string',
      );
      const plan = await planEffectSequence({
        ...input,
        draft: retained ? { ...draft, sequence: retained } : draft,
        music,
        signal,
        measure: measureSequenceClip,
      });
      const titles = new Map(
        music.map(({ filePath, prompt }) => [
          filePath,
          typeof prompt === 'string' ? prompt.trim() : '',
        ]),
      );
      return { plan, titles };
    }
    queueMicrotask(() => {
      if (signal.aborted) return;
      void schedule(request)
        .then((prepared) => {
          if (!signal.aborted) setResult({ request, ...prepared });
        })
        .catch((cause) => {
          if (!signal.aborted)
            setResult({
              request,
              error: cause instanceof Error ? cause.message : '素材检查失败，请重试。',
            });
        });
    });
    return () => controller.abort();
  }, [checking, request, retained]);

  return {
    checking,
    error: current?.error,
    plan: current?.plan,
    titles: current?.titles,
    redraw: (previous?: EffectSequence) => setDraw({ previous }),
  };
}
