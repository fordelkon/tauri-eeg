import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { buildParadigmQueue } from './paradigmApi';
import { prepareQueuePreview, type QueuePreview } from './paradigmQueuePreview';
import { useMaterialLibraryLoader } from './useMaterialLibrary';
import { readStoredLibraryRootPath, writeStoredLibraryRootPath } from './paradigmStorage';
import { toLibraryErrorMessage } from './paradigmSessionKinds';
import type {
  ParadigmEmotion,
  ParadigmSessionKind,
  ParadigmVideoEntry,
  ParadigmVideoLibrary,
} from './types';
const QUEUE_PREVIEW_DEBOUNCE_MS = 300;
type QueuePreviewInputs = {
  library: ParadigmVideoLibrary;
  sessionRunId: string;
  sessionKind: ParadigmSessionKind;
  attempt: number;
};
export function useParadigmVideoLibrary(options: {
  sessionKind: ParadigmSessionKind;
  sessionRunId: string;
}) {
  const { sessionKind } = options;
  const sessionRunId = options.sessionRunId.trim();
  const { loader, state: libraryState } = useMaterialLibraryLoader();
  const library =
    libraryState.kind === 'ready' || libraryState.kind === 'invalid' ? libraryState.library : null;
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [choosingLibrary, setChoosingLibrary] = useState(false);
  const loadingLibrary = choosingLibrary || libraryState.kind === 'loading';
  const selectionGeneration = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    request: QueuePreviewInputs;
    preview: QueuePreview | null;
    error: string | null;
  } | null>(null);
  const [previewVideo, setPreviewVideo] = useState<{
    emotion: ParadigmEmotion;
    entry: ParadigmVideoEntry;
  } | null>(null);

  // Invalidate both badges and start data synchronously, including a
  // rescan of the very same directory. A cancelled picker keeps its scan.
  const request = useMemo(
    () => (library?.valid && sessionRunId ? { library, sessionRunId, sessionKind, attempt } : null),
    [library, sessionRunId, sessionKind, attempt],
  );
  const current = result?.request === request ? result : null;
  useEffect(() => {
    const storedRootPath = readStoredLibraryRootPath();
    if (storedRootPath) {
      void loader.load(storedRootPath).then((result) => {
        if (result?.kind === 'invalid') {
          writeStoredLibraryRootPath('');
        } else if (result?.kind === 'failed') {
          setLibraryError(toLibraryErrorMessage(result.error));
        }
      });
    }

    return () => {
      selectionGeneration.current += 1;
      loader.cancel();
    };
  }, [loader]);
  useEffect(() => {
    if (!request) {
      return;
    }

    let disposed = false;
    const timer = window.setTimeout(() => {
      const { library, sessionRunId, sessionKind } = request;
      buildParadigmQueue(library.rootPath, sessionRunId, sessionKind)
        .then((queue) => {
          if (!disposed) {
            const preview = prepareQueuePreview(library, sessionKind, queue);
            setResult({ request, preview, error: null });
          }
        })
        .catch((error) => {
          if (!disposed) {
            setResult({ request, preview: null, error: toLibraryErrorMessage(error) });
          }
        });
    }, QUEUE_PREVIEW_DEBOUNCE_MS);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [request]);

  const chooseLibraryRoot = useCallback(async () => {
    const selection = ++selectionGeneration.current;
    loader.cancel();
    setChoosingLibrary(true);
    setLibraryError(null);
    setPreviewVideo(null);

    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: '选择范式视频根目录',
      });

      if (selection !== selectionGeneration.current || typeof selected !== 'string') {
        return;
      }

      const result = await loader.load(selected);
      if (!result || selection !== selectionGeneration.current) return;
      if (result.kind === 'ready' || result.kind === 'invalid') {
        writeStoredLibraryRootPath(result.kind === 'ready' ? selected : '');
      }
      if (result.kind === 'failed') {
        setLibraryError(toLibraryErrorMessage(result.error));
      }
    } catch (error) {
      if (selection === selectionGeneration.current) setLibraryError(toLibraryErrorMessage(error));
    } finally {
      if (selection === selectionGeneration.current) setChoosingLibrary(false);
    }
  }, [loader]);

  return {
    chooseLibraryRoot,
    library,
    libraryError,
    loadingLibrary,
    previewVideo,
    queueError: current?.error,
    queuePreview: current?.preview,
    retryQueue: () => setAttempt((value) => value + 1),
    setPreviewVideo,
  };
}
