import { canUseRehearsalTools } from '../../experiment/buildMode';
import type { EffectExecutionDependencies } from './effectExecutionDependencies';
export type { EffectExecutionDependencies } from './effectExecutionDependencies';
import { requirePreparedRecording } from '../../experiment/recordingPath';
import type { DeqAnswers } from '../../mentalScale/instruments/deq';
import type { ScalePhase } from '../../mentalScale/scaleRecordsApi';
import { describeFriendlyError } from '../../ui/friendlyError';
import { videoOnsetEventSource, type VideoOnsetInfo } from '../../ui/videoFrameOnset';
import {
  createEffectEvaluationFlowState,
  regulationFinishModeFromRemaining,
  remainingRegulationSeconds,
  setupBlockingReason,
  type EffectEvaluationFlowState,
  type EffectFlowStep,
} from './effectEvaluationFlow';
import type { InductionPoolStatus } from './effectInductionPool';

type Draft = Pick<
  EffectEvaluationFlowState,
  'subjectId' | 'emotion' | 'method' | 'condition' | 'durationMinutes'
>;

/** Keep observed frames and playing fallbacks distinguishable in the event log. */
function onsetSourceFromDetails(details: unknown): string | null {
  const onset = (details as { onset?: VideoOnsetInfo } | undefined)?.onset;
  return onset && typeof onset === 'object' ? videoOnsetEventSource(onset) : null;
}
type Snapshot = {
  state: EffectEvaluationFlowState;
  actionError: string | null;
  isSavingScale: boolean;
  isStartingRun: boolean;
  isWindowElapsed: boolean;
};

export class EffectEvaluationExecution {
  private snapshot: Snapshot;
  private listeners = new Set<() => void>();
  private events = new Map<string, Promise<void>>();
  private eventTail: Promise<void> = Promise.resolve();
  private playbackFailure: Promise<void> | null = null;
  private operation: { name: string; result: Promise<boolean> } | null = null;
  private abortPromise: Promise<unknown> | null = null;
  private recoveryPending: boolean;
  private disposed = false;
  private generation = 0;

  constructor(
    initial: EffectEvaluationFlowState,
    private readonly dependencies: EffectExecutionDependencies,
    restored = false,
  ) {
    this.recoveryPending = restored && initial.runId !== null && initial.step < 5;
    this.snapshot = {
      state: this.recoveryPending
        ? { ...initial, interrupted: true, eventLogStatus: 'interrupted' }
        : initial,
      actionError: null,
      isSavingScale: false,
      isStartingRun: false,
      isWindowElapsed: false,
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  bindPlayback = () => {
    const generation = this.generation;
    const phase = this.snapshot.state.step;
    return {
      inductionOnset: (mediaId: string, onset?: VideoOnsetInfo) =>
        generation === this.generation ? this.inductionOnset(mediaId, onset) : Promise.resolve(),
      completeInduction: () =>
        generation === this.generation ? this.completeInduction() : Promise.resolve(false),
      skipInduction: () =>
        generation === this.generation ? this.skipInduction() : Promise.resolve(false),
      beginRegulation: (mediaId?: string, details?: unknown) =>
        generation === this.generation ? this.beginRegulation(mediaId, details) : Promise.resolve(),
      playbackError: () =>
        generation === this.generation && phase === this.snapshot.state.step
          ? this.playbackError()
          : Promise.resolve(),
      conditionElapsed: () =>
        generation === this.generation ? this.conditionElapsed() : Promise.resolve(),
    };
  };

  private publish(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private changeState(patch: Partial<EffectEvaluationFlowState>) {
    this.publish({ state: { ...this.snapshot.state, ...patch } });
  }

  private allowed(step: EffectFlowStep) {
    return (
      !this.disposed &&
      !this.playbackFailure &&
      this.snapshot.state.step === step &&
      !this.snapshot.state.interrupted
    );
  }

  private abort() {
    const { runId } = this.snapshot.state;
    if (!runId) return Promise.resolve();
    this.abortPromise ??= this.dependencies.finishRun(runId, 'aborted').catch((error) => {
      this.abortPromise = null;
      throw error;
    });
    return this.abortPromise;
  }

  private async fail(error: unknown) {
    this.publish({ actionError: describeFriendlyError(error, '实验事件发送') });
    this.changeState({ interrupted: true, eventLogStatus: 'interrupted' });
    await this.abort().catch(() => {});
  }

  private event(
    eventName: string,
    phase: string,
    mediaId?: string,
    details?: unknown,
  ): Promise<void> {
    const { runId, interrupted } = this.snapshot.state;
    if (!runId || interrupted)
      return Promise.reject(new Error('实验未启动或已中断，请重置后重新开始。'));
    const eventId = `${runId}:${phase}:${eventName}`;
    const existing = this.events.get(eventId);
    if (existing) return existing;
    const frontendMonotonicMs = this.dependencies.monotonicNow();
    const result = this.eventTail
      .then(async () => {
        if (this.snapshot.state.interrupted) throw new Error('本次实验已中断。');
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
        if (this.snapshot.state.interrupted) throw new Error('本次实验已中断。');
      })
      .catch(async (error) => {
        if (!this.snapshot.state.interrupted) await this.fail(error);
        throw error;
      });
    this.events.set(eventId, result);
    this.eventTail = result.catch(() => {});
    return result;
  }

  private perform(name: string, action: () => Promise<boolean>): Promise<boolean> {
    if (this.operation)
      return this.operation.name === name ? this.operation.result : Promise.resolve(false);
    const result = Promise.resolve()
      .then(action)
      .finally(() => {
        this.operation = null;
      });
    this.operation = { name, result };
    return result;
  }

  recover = () => {
    this.disposed = false;
    if (!this.recoveryPending) return;
    this.recoveryPending = false;
    this.publish({
      actionError: '实验页面已重新加载，本次运行已中断。请重置并创建新实验，不能补发旧标记。',
    });
    void this.abort().catch((error) =>
      this.publish({ actionError: describeFriendlyError(error, '关闭中断实验') }),
    );
  };

  dispose = () => {
    this.disposed = true;
    if (
      this.snapshot.state.runId &&
      this.snapshot.state.step < 5 &&
      !this.snapshot.state.interrupted
    ) {
      this.changeState({ interrupted: true, eventLogStatus: 'interrupted' });
      void this.abort().catch(() => {});
    }
  };

  updateDraft = (patch: Partial<Draft>) => {
    if (this.snapshot.state.step === 0 && !this.snapshot.state.runId && !this.operation)
      this.changeState(patch);
  };

  startBaselineMeasurement = () => {
    if (!this.allowed(0)) return;
    const reason = setupBlockingReason(this.snapshot.state);
    if (reason) {
      this.publish({ actionError: reason });
      return;
    }
    if (this.dependencies.paradigmActive()) {
      this.publish({ actionError: '请先结束当前实验范式。' });
      return;
    }
    this.dependencies.subjectSelected(this.snapshot.state.subjectId.trim());
    this.publish({ actionError: null });
    this.changeState({ step: 1, runMode: this.dependencies.preferences().mode });
  };

  beginInduction = (pool: InductionPoolStatus): Promise<boolean> => {
    if (!this.allowed(1)) return Promise.resolve(false);
    if (this.snapshot.state.runId) return Promise.resolve(true);
    if (pool.kind !== 'ready') return Promise.resolve(false);
    return this.perform('begin-induction', async () => {
      this.publish({ isStartingRun: true, actionError: null });
      try {
        if (this.dependencies.paradigmActive()) throw new Error('请先结束当前实验范式。');
        const current = this.snapshot.state;
        const preferences = this.dependencies.preferences();
        if (preferences.mode === 'formal')
          requirePreparedRecording(preferences, {
            userId: this.dependencies.userId() ?? '',
            subjectId: current.subjectId,
            kind: 'effect_evaluation',
            condition: current.condition,
            method: current.method,
          });
        const run = await this.dependencies.createRun({
          ...preferences,
          subjectId: current.subjectId.trim(),
          userId: this.dependencies.userId(),
          flowKind: 'effect_evaluation',

          emotion: current.emotion,
          condition: current.condition,
          method: current.method,
          durationMinutes: current.durationMinutes,
          materials: [
            { mediaId: pool.entry.videoId, path: pool.entry.absolutePath, phase: 'induction' },
          ],
        });
        this.changeState({ runId: run.runId, runMode: preferences.mode, eventLogStatus: 'active' });
        // A storage failure must not leave a backend run without an owner.
        if (preferences.mode === 'formal') {
          try {
            this.dependencies.consumeRecordingConfirmation();
          } catch {
            await this.fail(
              new Error('录制确认状态未能更新。请检查存储并为下一次运行准备新的 BDF。'),
            );
            return false;
          }
        }
        if (this.disposed) this.changeState({ interrupted: true, eventLogStatus: 'interrupted' });
        if (this.snapshot.state.interrupted) {
          await this.abort().catch(() => {});
          return false;
        }
        await this.event('pre_induction_scale_start', 'pre_induction_scale');
        return true;
      } catch (error) {
        this.publish({ actionError: describeFriendlyError(error, '开始实验') });
        return false;
      } finally {
        this.publish({ isStartingRun: false });
      }
    });
  };

  private canPlayInduction() {
    const { runId, preInductionRecordId } = this.snapshot.state;
    return this.allowed(1) && !!runId && !!preInductionRecordId;
  }

  inductionOnset = (mediaId: string, onset?: VideoOnsetInfo): Promise<void> => {
    if (!this.canPlayInduction()) return Promise.resolve();
    return this.event(
      `${this.snapshot.state.emotion}_video_start`,
      'induction',
      mediaId,
      onset ? { onset } : undefined,
    ).catch(() => {});
  };

  completeInduction = (): Promise<boolean> => this.leaveInduction(false);

  skipInduction = (): Promise<boolean> => {
    const { runMode, runId, emotion } = this.snapshot.state;
    if (
      !canUseRehearsalTools(runMode) ||
      !this.events.has(`${runId}:induction:${emotion}_video_start`)
    )
      return Promise.resolve(false);
    return this.leaveInduction(true);
  };

  private leaveInduction(skipped: boolean): Promise<boolean> {
    if (!this.canPlayInduction()) return Promise.resolve(false);
    const { runId, emotion } = this.snapshot.state;
    if (!this.events.has(`${runId}:induction:${emotion}_video_start`)) {
      return this.playbackError().then(() => false);
    }
    return this.perform('complete-induction', async () => {
      try {
        if (skipped)
          await this.event('trial_skip', 'induction_skip', undefined, {
            reason: 'rehearsal_shortcut',
          });
        await this.event('induction_video_end', 'induction');
        await this.event('pre_scale_start', 'pre_scale');
        this.changeState({ step: 2 });
        return true;
      } catch {
        return false;
      }
    });
  }

  playbackError = (): Promise<void> => {
    if (this.playbackFailure) return this.playbackFailure;
    if (!this.canPlayInduction() && !this.allowed(3)) return Promise.resolve();
    this.playbackFailure = this.event('playback_error', 'playback_error')
      .then(() => this.fail(new Error('素材播放失败，本次实验已中断。')))
      .catch(() => {});
    return this.playbackFailure;
  };

  completeScaleMeasurement = (phase: ScalePhase, answers: DeqAnswers): Promise<boolean> => {
    const { runId, preInductionRecordId } = this.snapshot.state;
    const beforeInduction = phase === 'pre_induction';
    const step = beforeInduction ? 1 : phase === 'baseline' ? 2 : 4;
    if (!this.allowed(step) || !runId || (beforeInduction && preInductionRecordId))
      return Promise.resolve(false);
    return this.perform(`scale-${phase}`, async () => {
      this.publish({ isSavingScale: true, actionError: null });
      const current = this.snapshot.state;
      try {
        if (!current.runId) return false;
        const record = await this.dependencies.saveScale(current, phase, answers);
        if (this.snapshot.state.interrupted) return false;
        // DEQ records are saved and linked atomically by saveScale.
        if (beforeInduction) {
          await this.event('pre_induction_scale_submit', 'pre_induction_scale');
          if (this.snapshot.state.interrupted) return false;
          this.changeState({ preInductionRecordId: record.id });
          return true;
        }
        await this.event(
          phase === 'baseline' ? 'pre_scale_submit' : 'post_scale_submit',
          phase === 'baseline' ? 'pre_scale' : 'post_scale',
        );
        if (phase === 'post')
          await this.dependencies.finishRun(
            current.runId,
            current.regulationSkipped ? 'aborted' : 'completed',
          );
        if (this.snapshot.state.interrupted) return false;
        this.changeState(
          phase === 'baseline'
            ? { baselineRecordId: record.id, step: 3 }
            : { postRecordId: record.id, step: 5, eventLogStatus: 'saved' },
        );
        return true;
      } catch (error) {
        await this.fail(error);
        return false;
      } finally {
        this.publish({ isSavingScale: false });
      }
    });
  };

  beginRegulation = (mediaId?: string, details?: unknown): Promise<void> => {
    if (!this.allowed(3) || !this.snapshot.state.runId) return Promise.resolve();
    const current = this.snapshot.state;
    if (current.regulationStartedAtMs === null) {
      this.changeState({
        regulationStartedAtMs: this.dependencies.wallNow(),
        regulationStartedAtMonotonicMs: this.dependencies.monotonicNow(),
      });
    }
    return this.event(
      current.condition === 'natural_recovery'
        ? 'natural_recovery_start'
        : `${current.method}_regulation_start`,
      'condition',
      mediaId,
      details,
    ).catch(() => {});
  };

  regulationFinishMode = () =>
    regulationFinishModeFromRemaining(
      remainingRegulationSeconds(
        this.snapshot.state,
        this.dependencies.wallNow(),
        this.dependencies.monotonicNow(),
      ),
    );

  conditionElapsed = (): Promise<void> => {
    if (!this.allowed(3) || this.regulationFinishMode().mode !== 'finish') return Promise.resolve();
    if (!this.snapshot.isWindowElapsed) this.publish({ isWindowElapsed: true });
    return this.conditionEnd().catch(() => {});
  };

  private conditionEnd() {
    const current = this.snapshot.state;
    return this.event(
      current.condition === 'natural_recovery'
        ? 'natural_recovery_end'
        : `${current.method}_regulation_end`,
      'condition',
    );
  }

  finishRegulation = () => this.leaveRegulation(false);
  skipRemainingRegulation = () => this.leaveRegulation(true);

  private leaveRegulation(skipped: boolean): Promise<boolean> {
    if (skipped && !canUseRehearsalTools(this.snapshot.state.runMode))
      return Promise.resolve(false);
    if (!this.allowed(3) || this.snapshot.state.regulationStartedAtMs === null)
      return Promise.resolve(false);
    const elapsed = this.regulationFinishMode().mode === 'finish';
    if (!skipped && !elapsed) return Promise.resolve(false);
    // A rehearsal confirmation can remain open until the clock expires.
    const endedEarly = skipped && !elapsed;
    return this.perform('leave-regulation', async () => {
      try {
        if (endedEarly) await this.event('trial_skip', 'condition_skip');
        await this.conditionEnd();
        await this.event('post_scale_start', 'post_scale');
        this.changeState({ regulationSkipped: endedEarly, step: 4 });
        return true;
      } catch {
        return false;
      }
    });
  }

  resetFlow = (): Promise<boolean> =>
    this.perform('reset', async () => {
      await this.playbackFailure;
      const current = this.snapshot.state;
      try {
        if (current.runId && current.step < 5) {
          this.changeState({ interrupted: true, eventLogStatus: 'interrupted' });
          await this.abort();
          await this.eventTail;
        }
      } catch (error) {
        this.abortPromise = null;
        this.publish({ actionError: describeFriendlyError(error, '结束实验') });
        return false;
      }
      this.events.clear();
      this.playbackFailure = null;
      this.eventTail = Promise.resolve();
      this.abortPromise = null;
      this.generation += 1;
      this.publish({
        state: {
          ...createEffectEvaluationFlowState(),
          runMode: this.dependencies.preferences().mode,
        },
        actionError: null,
        isWindowElapsed: false,
      });
      return true;
    });

  openRegulationPage = () =>
    this.publish({
      actionError:
        '实验进行中已锁定当前播放器，避免流程与脑电标记中断。如需配置素材，请在实验开始前前往独立页面。',
    });
}
