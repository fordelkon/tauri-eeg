import { deqItems, isDeqRating, type DeqItemId, type DeqRatings } from '../instruments/deq';
import { isImeKey, type ImeKey } from '../../ui/imeKey';

/** Follow the questionnaire order, including gaps before the current word. */
export function nextUnansweredDeqItem(
  ratings: DeqRatings,
  after?: DeqItemId,
): DeqItemId | undefined {
  const start = deqItems.findIndex(({ id }) => id === after) + 1;
  for (let offset = 0; offset < deqItems.length; offset++) {
    const { id } = deqItems[(start + offset) % deqItems.length];
    if (!isDeqRating(ratings[id])) return id;
  }
}

type RatingKey = ImeKey &
  Pick<KeyboardEvent, 'repeat' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** Holding a key must never answer subsequent rows as focus advances. */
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
