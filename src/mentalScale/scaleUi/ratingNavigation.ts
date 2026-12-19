import { isImeKey, type ImeKey } from '../../ui/imeKey';

type RatingKey = ImeKey &
  Pick<KeyboardEvent, 'repeat' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** Ignore repeated, modified and composing keystrokes. */
export function ratingShortcut(event: RatingKey, max: number): number | undefined {
  if (
    event.repeat ||
    isImeKey(event) ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  if (/^[1-9]$/.test(event.key) && Number(event.key) <= max) return Number(event.key);
}
