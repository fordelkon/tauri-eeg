import { describe, expect, it } from 'vitest';
import { checkEffectMaterials } from './useEffectRegulationPool';

const video = { videoId: 'hidden', fileName: 'private.mp4', absolutePath: '/private.mp4' };
const induction = { kind: 'ready', entry: video } as const;
const calm = { kind: 'ready', entries: [video] } as const;
const missing = { kind: 'blocked', copy: '缺少视频' } as const;

describe('effect material preflight before run creation', () => {
  it('requires the induction and only the selected condition', () => {
    expect(checkEffectMaterials(induction, null, missing, 'empty')).toBe(induction);
    expect(checkEffectMaterials(induction, 'music', missing, 'ready')).toBe(induction);
    expect(checkEffectMaterials(induction, 'video', calm, 'empty')).toBe(induction);
    expect(checkEffectMaterials(missing, 'video', calm, 'ready')).toBe(missing);
    expect(checkEffectMaterials(induction, 'video', missing, 'ready')).toBe(missing);
  });

  it.each(['failed', 'empty', 'loading'] as const)(
    'allows generation for a single run with %s history but requires a ready playlist for a series',
    (status) => {
      expect(checkEffectMaterials(induction, 'music', missing, status)).toBe(induction);
      const result = checkEffectMaterials(induction, 'music', calm, status, true);
      expect(result.kind).toBe('blocked');
      expect(result).toEqual({ kind: 'blocked', copy: expect.stringContaining('音乐') });
      expect(JSON.stringify(result)).not.toMatch(/private|hidden|焦虑|抑郁|恐惧/);
    },
  );
});
