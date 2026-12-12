import { videoOnsetEventSource, type VideoOnsetInfo } from '../../ui/videoFrameOnset';
import type { EffectExecutionDependencies } from './effectExecutionDependencies';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow';

/** Keep observed frames and playing fallbacks distinguishable in the event log. */
function onsetSourceFromDetails(details: unknown): string | null {
  const onset = (details as { onset?: VideoOnsetInfo } | undefined)?.onset;
  return onset && typeof onset === 'object' ? videoOnsetEventSource(onset) : null;
}

export class EffectEventQueue {
  private events = new Map<string, Promise<void>>();
  private eventTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly dependencies: EffectExecutionDependencies,
    private readonly current: () => EffectEvaluationFlowState,
    private readonly fail: (error: unknown) => Promise<void>,
  ) {}

  has(id: string) {
    return this.events.has(id);
  }
  async clear() {
    await this.eventTail;
    this.events.clear();
  }

  send = (eventName: string, phase: string, mediaId?: string, details?: unknown): Promise<void> => {
    const { runId, interrupted } = this.current();
    if (!runId || interrupted)
      return Promise.reject(new Error('实验未启动或已中断，请重置后重新开始。'));
    const eventId = `${runId}:${phase}:${eventName}`;
    const existing = this.events.get(eventId);
    if (existing) return existing;
    const frontendMonotonicMs = this.dependencies.monotonicNow();
    const result = this.eventTail
      .then(async () => {
        if (this.current().interrupted) throw new Error('本次实验已中断。');
        const source =
          onsetSourceFromDetails(details) ??
          (eventName === 'music_regulation_start'
            ? 'html_audio_playing'
            : eventName.endsWith('video_start') || eventName === 'video_regulation_start'
              ? 'html_video_playing'
              : 'phase_transition');
        await this.dependencies.emitEvent({
          runId,
          eventId,
          phaseInstanceId: `${runId}:${phase}`,
          eventName,
          mediaId,
          details,
          source,
          frontendMonotonicMs,
        });
        if (this.current().interrupted) throw new Error('本次实验已中断。');
      })
      .catch(async (error) => {
        if (!this.current().interrupted) await this.fail(error);
        throw error;
      });
    this.events.set(eventId, result);
    this.eventTail = result.catch(() => {});
    return result;
  };
}
