import { describe, expect, test } from 'vitest';
import { prepareQueuePreview } from './paradigmQueuePreview';
import {
  PARADIGM_TRIGGER_CLASSES,
  type ParadigmEmotion,
  type ParadigmTrialPlanItem,
  type ParadigmVideoLibrary,
} from './types';

function clips(emotion: ParadigmEmotion) {
  return Array.from({ length: 6 }, (_, index) => ({
    videoId: String(index),
    fileName: `${index}.mp4`,
    absolutePath: `C:/videos/${emotion}/${index}.mp4`,
  }));
}

const library: ParadigmVideoLibrary = {
  rootPath: 'C:/videos',
  valid: true,
  problems: [],
  readinessWarnings: [],
  calm: clips('calm'),
  depression: clips('depression'),
  anxiety: clips('anxiety'),
  fear: clips('fear'),
};

function queue(...emotions: ParadigmEmotion[]): ParadigmTrialPlanItem[] {
  return emotions.flatMap((emotion, block) =>
    [4, 1, 0, 2, 3].map((index, position) => ({
      trialIndex: block * 5 + position,
      emotion,
      triggerClass: PARADIGM_TRIGGER_CLASSES[emotion],
      videoPath: library[emotion][index].absolutePath,
      videoId: library[emotion][index].videoId,
    })),
  );
}

describe('queue preview for the current run', () => {
  test('keeps IPC order, including files with identical IDs in different classes', () => {
    const plan = queue('anxiety', 'depression', 'fear');
    const preview = prepareQueuePreview(library, 'held_out_generation', plan);
    expect(preview.queue).toBe(plan);
    expect(preview.positions.get(library.anxiety[4].absolutePath)).toBe(1);
    expect(preview.positions.get(library.depression[4].absolutePath)).toBe(6);
    expect(preview.positions.get(library.fear[4].absolutePath)).toBe(11);
    expect(preview.positions.has(library.calm[4].absolutePath)).toBe(false);
    expect(preview.positions.has(library.anxiety[5].absolutePath)).toBe(false);
  });

  test('shows the actual playback order of only the calibration block', () => {
    const preview = prepareQueuePreview(library, 'personal_calibration', queue('calm'));
    expect(preview.positions.size).toBe(5);
    expect(preview.positions.get(library.calm[3].absolutePath)).toBe(5);
  });

  test.each(
    [
      [],
      queue('fear'),
      queue('calm').reverse(),
      queue('calm').map((row) => ({ ...row, videoPath: 'C:/previous/file.mp4' })),
      queue('calm').map((row) => ({
        ...row,
        videoPath: library.calm[0].absolutePath,
        videoId: '0',
      })),
      queue('calm').map((row) => ({ ...row, triggerClass: 1 as const })),
    ].map((plan) => ({ plan })),
  )('rejects stale or inconsistent queue %#', ({ plan }) => {
    expect(() => prepareQueuePreview(library, 'personal_calibration', plan)).toThrow('队列');
  });
});
