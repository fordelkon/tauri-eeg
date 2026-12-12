import {
  PARADIGM_BLOCKS_BY_KIND,
  PARADIGM_TRIALS_PER_CLASS,
  PARADIGM_TRIGGER_CLASSES,
  type ParadigmSessionKind,
  type ParadigmTrialPlanItem,
  type ParadigmVideoLibrary,
} from './types';

export type QueuePreview = {
  queue: ParadigmTrialPlanItem[];
  positions: ReadonlyMap<string, number>;
};

// Queue builds can hit a cached scan. Keep the exact backend order, but
// never preview or start a queue from a different library snapshot.
export function prepareQueuePreview(
  library: ParadigmVideoLibrary,
  kind: ParadigmSessionKind,
  queue: ParadigmTrialPlanItem[],
): QueuePreview {
  const blocks = PARADIGM_BLOCKS_BY_KIND[kind];
  if (queue.length !== blocks.length * PARADIGM_TRIALS_PER_CLASS) {
    throw new Error('试次队列不完整，请核对素材库。');
  }
  const positions = new Map<string, number>();
  for (const [index, trial] of queue.entries()) {
    const emotion = blocks[Math.floor(index / PARADIGM_TRIALS_PER_CLASS)];
    if (
      trial.trialIndex !== index ||
      trial.emotion !== emotion ||
      trial.triggerClass !== PARADIGM_TRIGGER_CLASSES[emotion] ||
      positions.has(trial.videoPath) ||
      !library[emotion].some(
        (clip) => clip.absolutePath === trial.videoPath && clip.videoId === trial.videoId,
      )
    ) {
      throw new Error('试次队列与当前方案或素材库不符，请重新选择视频根目录后重试。');
    }
    positions.set(trial.videoPath, index + 1);
  }
  return { queue, positions };
}
