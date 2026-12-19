import { useEffect, useRef, useSyncExternalStore } from 'react';

type Request = { prompt: string; duration: number };
type Target = (request: Request) => string | null;

// Only a mounted experiment generator may accept an assistant confirmation.
// Keep the identity stable as the form is edited, and revoke it before playback.
let current: Target | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMusicGenerationTarget(): Target | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

export function useRegisterMusicGenerator(enabled: boolean, submit: Target): void {
  const handler = useRef(submit);
  useEffect(() => {
    handler.current = submit;
  });
  useEffect(() => {
    if (!enabled) return;
    const target: Target = (request) =>
      current === target ? handler.current(request) : '音乐准备已结束。';
    current = target;
    listeners.forEach((listener) => listener());
    return () => {
      if (current !== target) return;
      current = null;
      listeners.forEach((listener) => listener());
    };
  }, [enabled]);
}
