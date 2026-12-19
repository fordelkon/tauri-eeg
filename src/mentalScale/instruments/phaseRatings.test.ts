import { describe, expect, it } from 'vitest';
import { buildPhaseMeasurement, phaseQuestion } from './phaseRatings';

describe('single-item phase ratings', () => {
  it.each([
    ['anxiety', 'anxiety', '焦虑'],
    ['depression', 'sadness', '悲伤'],
    ['fear', 'fear', '恐惧'],
  ] as const)('asks about %s in each phase using distinct prompts', (emotion, target, label) => {
    for (const [phase, id, question, score] of [
      ['pre_induction', 'beforeIntensity', `观看前，此刻你的${label}有多强？`, 1],
      ['baseline', 'afterVideoIntensity', `看完视频后，你现在感受到多强的${label}？`, 7],
      ['post', 'afterConditionIntensity', `本轮结束时，你此刻的${label}程度如何？`, 3],
    ] as const) {
      expect(phaseQuestion(emotion, phase)).toEqual({ id, label: question });
      const ratings = { [id]: score };
      expect(buildPhaseMeasurement({ ratings }, emotion, phase)).toEqual({
        scaleId: 'effect_emotion_probe_zh_v1',
        dimensionScores: { [target]: score },
        rawAnswers: { ratings, timeframe: 'now' },
        measuredDimensions: [target],
      });
    }
  });

  it.each([undefined, 0, 8, 3.5, NaN])('rejects an invalid rating (%s)', (beforeIntensity) => {
    const ratings = { beforeIntensity };
    expect(() => buildPhaseMeasurement({ ratings }, 'fear', 'pre_induction')).toThrow();
  });

  it('rejects missing, extra or mismatched phase answers', () => {
    for (const ratings of [
      {},
      { beforeIntensity: 3 },
      { afterVideoIntensity: 2, beforeIntensity: 4 },
    ]) {
      expect(() => buildPhaseMeasurement({ ratings }, 'anxiety', 'baseline')).toThrow();
    }
  });
});
