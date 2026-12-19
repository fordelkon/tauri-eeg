import { describe, expect, it } from 'vitest';
import { isImeKey } from '../../ui/imeKey';
import { ratingShortcut } from './ratingNavigation';

describe('rating navigation', () => {
  it('distinguishes normal Enter from IME keys at composition boundaries', () => {
    expect(isImeKey({ key: 'Enter', isComposing: false })).toBe(false);
    expect(isImeKey({ key: 'Process', isComposing: false })).toBe(true);
    expect(isImeKey({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeKey({ key: 'Enter', isComposing: true })).toBe(true);
  });

  const key = {
    key: '7',
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 55,
  };

  it('accepts only single digits in the active scale', () => {
    expect(ratingShortcut(key, 7)).toBe(7);
    expect(ratingShortcut({ ...key, key: '9' }, 7)).toBeUndefined();
    expect(ratingShortcut({ ...key, key: '9' }, 9)).toBe(9);
    expect(ratingShortcut({ ...key, key: '1' }, 7)).toBe(1);
    for (const input of ['0', '01', 'Enter', ' ']) {
      expect(ratingShortcut({ ...key, key: input }, 7)).toBeUndefined();
    }
  });

  it('ignores modifier shortcuts, held keys and IME composition', () => {
    for (const flag of ['shiftKey', 'altKey', 'metaKey', 'ctrlKey', 'repeat', 'isComposing']) {
      expect(ratingShortcut({ ...key, [flag]: true }, 7)).toBeUndefined();
    }
    expect(ratingShortcut({ ...key, keyCode: 229 }, 9)).toBeUndefined();
  });
});
