import { describe, expect, test, vi } from 'vitest';
import { isEffectSequence } from './effectSequence';
import { planEffectSequence, type SequencePlanInput } from './effectSequencePlanner';

const videos = (name: string, length: number) =>
  Array.from({ length }, (_, i) => ({
    videoId: String(i),
    fileName: `${i}.mp4`,
    absolutePath: `C:/root/${name}/${i}.mp4`,
  }));
const input: SequencePlanInput = {
  userId: 'operator',
  draft: {
    condition: 'regulation',
    durationMinutes: 1,
    emotion: 'anxiety',
    method: 'video',
    subjectId: 'sub01',
    options: { rounds: 2, inductionCount: 2, regulationCount: 2 },
  },
  library: {
    valid: true,
    rootPath: 'C:/root',
    anxiety: videos('anxiety', 4),
    depression: [],
    fear: [],
    calm: videos('calm', 5),
    problems: [],
    readinessWarnings: [],
  },
  music: [],
  signal: new AbortController().signal,
  measure: async () => 30,
  random: () => 0.999,
};

describe('effect sequence scheduling', () => {
  test('draws each file at most once, replaces too-short clips, preserves order and input', async () => {
    const measure = vi.fn(async (path: string) => (path === 'C:/root/calm/1.mp4' ? 29.999 : 30));
    const plan = await planEffectSequence({ ...input, measure });
    expect(isEffectSequence(plan, 'regulation')).toBe(true);
    expect(plan.rounds.map(({ regulation }) => regulation.map((clip) => clip.mediaId))).toEqual([
      ['0', '2'],
      ['3', '4'],
    ]);
    expect(input.library.calm[1].videoId).toBe('1');
    expect(measure).toHaveBeenCalledTimes(9);
    const next = await planEffectSequence({ ...input, measure, previous: plan });
    expect(next.rounds).not.toEqual(plan.rounds);
    expect(next.seriesId).not.toEqual(plan.seriesId);
  });

  test('supports six rounds, 18 induction videos and 72 tracks without a first-eight cutoff', async () => {
    const music = Array.from({ length: 100 }, (_, i) => ({
      id: String(i),
      filePath: 'C:/music/' + i + '.wav',
      durationSeconds: 30,
      modelVersion: 'x',
      createdAt: '',
      prompt: '',
    }));
    let active = 0;
    let peak = 0;
    const measure = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return 30;
    });
    const plan = await planEffectSequence({
      ...input,
      music,
      measure,
      library: { ...input.library, anxiety: videos('anxiety', 90) },
      draft: {
        ...input.draft,
        method: 'music',
        durationMinutes: 5,
        options: { rounds: 6, inductionCount: 3, regulationCount: 12 },
      },
    });
    expect(isEffectSequence(plan, 'regulation')).toBe(true);
    expect(plan.rounds).toHaveLength(6);
    expect(plan.rounds[5].regulation[11].mediaId).toBe('71');
    expect(measure).toHaveBeenCalledTimes(90);
    expect(peak).toBeLessThanOrEqual(4);
  });

  test('natural recovery consumes only induction clips', async () => {
    const plan = await planEffectSequence({
      ...input,
      draft: { ...input.draft, condition: 'natural_recovery' },
      library: { ...input.library, calm: [] },
    });
    expect(isEffectSequence(plan, 'natural_recovery')).toBe(true);
    expect(plan.rounds.every((round) => !round.regulation.length)).toBe(true);
  });

  test('counts duplicate paths only once before expensive probes', async () => {
    const anxiety = [...input.library.anxiety];
    anxiety[2] = { ...anxiety[2], absolutePath: 'C:\\ROOT\\ANXIETY\\1.mp4' };
    const measure = vi.fn(input.measure);
    await expect(
      planEffectSequence({ ...input, library: { ...input.library, anxiety }, measure }),
    ).rejects.toThrow(/诱发.*4.*3/);
    expect(measure).not.toHaveBeenCalled();
  });

  test('reports insufficient duration with the threshold and recovery guidance', async () => {
    await expect(planEffectSequence({ ...input, measure: async () => 29 })).rejects.toThrow(
      /平静.*30.*缩短/,
    );
  });

  test('preserves the series when continuing and refuses to replace missing future media', async () => {
    const initial = await planEffectSequence(input);
    const sequence = { ...initial, round: 2 };
    const measure = vi.fn(input.measure);
    const resume = { ...input, draft: { ...input.draft, sequence }, measure };
    expect(await planEffectSequence(resume)).toEqual(sequence);
    expect(measure).toHaveBeenCalledTimes(4);
    await expect(planEffectSequence({ ...resume, userId: 'someone-else' })).rejects.toThrow('账号');
    await expect(
      planEffectSequence({ ...resume, library: { ...input.library, calm: [] } }),
    ).rejects.toThrow('原计划');
    await expect(planEffectSequence({ ...resume, measure: async () => 29 })).rejects.toThrow('30');
  });

  test('cancels unused probes as soon as a request is invalidated', async () => {
    const controller = new AbortController();
    const measure = vi.fn(async () => {
      controller.abort();
      return 60;
    });
    await expect(
      planEffectSequence({ ...input, signal: controller.signal, measure }),
    ).rejects.toThrow();
    expect(measure.mock.calls.length).toBeLessThanOrEqual(4);
  });
});
