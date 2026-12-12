import { canUseRehearsalTools } from '../../experiment/buildMode';
import type { VideoOnsetInfo } from '../../ui/videoFrameOnset';
import type { EffectEventQueue } from './effectEventQueue';
import type { EffectEvaluationFlowState } from './effectEvaluationFlow';
import type { EffectExecutionDependencies } from './effectExecutionDependencies';
import type { EffectSequenceClip } from './effectSequence';
import type { ClipEndObservation } from './effectSequencePlayback';

type Phase = 'induction' | 'condition';
type Ports = {
  send: EffectEventQueue['send'];
  active: () => boolean;
  clocks: Pick<EffectExecutionDependencies, 'monotonicNow' | 'wallNow'>;
  update: (index: number, patch: Partial<EffectEvaluationFlowState>, done: boolean) => void;
  fail: (mediaId: string, details: unknown) => Promise<void>;
  exit: () => Promise<void>;
};

/** One phase of a frozen v2 run. Edges are stamped on observation, but the
 * next clip only becomes eligible after the previous end was acknowledged. */
export class EffectSegmentExecution {
  readonly clips: EffectSequenceClip[];
  readonly slotMs: number | null;
  readonly kind: 'music' | 'video';
  readonly rehearsal: boolean;
  private readonly startName: string;
  private readonly endName: string;
  private index = 0;
  private onsetAt: number | null = null;
  private ending = false;

  constructor(
    readonly phase: Phase,
    state: EffectEvaluationFlowState,
    private readonly ports: Ports,
  ) {
    const plan = state.sequence;
    if (!plan) throw new Error('缺少本轮计划。');
    const induction = phase === 'induction';
    const round = plan.rounds[plan.round - 1];
    this.clips = induction ? round.induction : round.regulation;
    this.kind = induction ? 'video' : state.method;
    this.slotMs = induction ? null : (state.durationMinutes * 60000) / this.clips.length;
    this.startName = induction
      ? state.emotion + '_video_start'
      : state.method + '_regulation_start';
    this.endName = induction ? 'induction_video_end' : state.method + '_regulation_end';
    this.rehearsal = canUseRehearsalTools(state.runMode);
  }

  private current(index: number): boolean {
    return this.ports.active() && index === this.index && !this.ending;
  }

  onOnset = async (index: number, onset?: VideoOnsetInfo): Promise<void> => {
    if (!this.current(index) || this.onsetAt !== null) return;
    this.onsetAt = this.ports.clocks.monotonicNow();
    const clip = this.clips[index];
    const start = this.ports.send(this.startName, this.phase + ':' + index, clip.mediaId, {
      index,
      path: clip.path,
      slotMs: this.slotMs,
      onset,
    });
    if (this.phase === 'condition' && index === 0) {
      this.ports.update(
        index,
        {
          regulationStartedAtMs: this.ports.clocks.wallNow(),
          regulationStartedAtMonotonicMs: this.onsetAt,
        },
        false,
      );
    }
    await start.catch(() => {}); // The queue publishes the interruption and aborts.
  };

  onEnd = async (index: number, skipped: boolean, media?: ClipEndObservation): Promise<boolean> => {
    if (!this.current(index) || (skipped && !this.rehearsal)) return false;
    if (this.onsetAt === null) {
      if (!skipped) await this.onError(index);
      return false;
    }
    const elapsedMs = this.ports.clocks.monotonicNow() - this.onsetAt;
    if (!skipped && this.slotMs !== null && elapsedMs < this.slotMs) return false;
    this.ending = true;
    const phaseId = this.phase + ':' + index;
    const { mediaId } = this.clips[index];
    const done = index + 1 === this.clips.length;
    const induction = this.phase === 'induction';
    try {
      if (skipped)
        await this.ports.send('trial_skip', phaseId, mediaId, {
          index,
          reason: 'rehearsal_shortcut',
        });
      if (!this.ports.active()) return false;
      await this.ports.send(this.endName, phaseId, mediaId, {
        index,
        skipped,
        media,
        elapsedMs,
        slotMs: this.slotMs,
      });
      if (!this.ports.active()) return false;
      if (done) {
        const scale = induction ? 'pre_scale' : 'post_scale';
        await this.ports.send(scale + '_start', scale);
        if (!this.ports.active()) return false;
      }
      const patch: Partial<EffectEvaluationFlowState> = {};
      if (skipped && !induction) patch.regulationSkipped = true;
      if (done) patch.step = induction ? 2 : 4;
      this.onsetAt = null;
      this.index += 1;
      this.ending = done;
      this.ports.update(done ? 0 : this.index, patch, done);
      return true;
    } catch {
      return false;
    }
  };

  onError = async (index: number): Promise<void> => {
    if (!this.current(index)) return;
    this.ending = true;
    await this.ports.fail(this.clips[index].mediaId, { phase: this.phase, index });
  };

  onExit = async (): Promise<void> => {
    if (this.ports.active()) await this.ports.exit();
  };
}
