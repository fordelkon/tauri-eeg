import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ParadigmRunLifecycle } from '../../src/paradigm/paradigmRunLifecycle';
import { getParadigmSessionStatus as status } from '../../src/paradigm/paradigmSessionStatus';
import type { ParadigmStartRequest } from '../../src/paradigm/ParadigmSetupPanel';

const ipc = vi.hoisted(() => ({
  createRun: vi.fn(),
  finishRun: vi.fn(),
  saveTrial: vi.fn(),
  emitEvent: vi.fn(),
}));
vi.mock('../../src/experiment/api', () => ipc);

const plan: ParadigmStartRequest = {
  subjectId: 'subject-1',
  sessionKind: 'personal_calibration',
  dryRun: true,
  sessionRunId: 'run-1',
  queue: [
    { trialIndex: 0, emotion: 'calm', triggerClass: 3, videoId: 'calm', videoPath: '/calm.mp4' },
  ],
};

let lifecycle: ParadigmRunLifecycle;
beforeEach(() => {
  lifecycle = new ParadigmRunLifecycle();
  ipc.createRun.mockResolvedValue({ runId: 'created' });
  ipc.finishRun.mockResolvedValue({});
  ipc.saveTrial.mockResolvedValue({});
  ipc.emitEvent.mockResolvedValue({});
});
afterEach(async () => {
  await lifecycle.leave();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function running() {
  const { execution } = await lifecycle.start(plan, 'user');
  execution.start();
  execution.start();
  await vi.waitFor(() => expect(execution.getSnapshot().operation).toBe('idle'));
  return execution;
}

describe('paradigm navigation lock follows backend ownership', () => {
  test('another start cannot take over the lock while the worker is starting', async () => {
    const pending = lifecycle.start(plan, 'user');
    await expect(new ParadigmRunLifecycle().start(plan, 'user')).rejects.toThrow('当前实验');
    await pending;
    expect(ipc.createRun).toHaveBeenCalledOnce();
    expect(status()).toMatchObject({ active: true, phase: 'starting' });
  });

  test('a formal start still requires recording confirmation for this exact plan', async () => {
    await expect(lifecycle.start({ ...plan, dryRun: false }, 'user')).rejects.toThrow('BDF');
    expect(ipc.createRun).not.toHaveBeenCalled();
    expect(status().active).toBe(false);
  });

  test('locks synchronously and unlocks after a failed start', async () => {
    ipc.createRun.mockRejectedValueOnce(new Error('device busy'));
    const pending = lifecycle.start(plan, 'user');
    expect(status()).toMatchObject({ active: true, phase: 'starting' });
    await expect(pending).rejects.toThrow('device busy');
    expect(status().active).toBe(false);
    expect(ipc.finishRun).not.toHaveBeenCalled();
  });

  test('a late start after navigation aborts exactly once without starting any trial', async () => {
    const pending = lifecycle.start(plan, 'user');
    void lifecycle.leave();
    await expect(pending).rejects.toThrow('离开');
    expect(ipc.finishRun.mock.calls).toEqual([['created', 'aborted', expect.any(String)]]);
    expect(ipc.saveTrial).not.toHaveBeenCalled();
    expect(status().active).toBe(false);
  });

  test('does not strand a run if a formal recording confirmation cannot be consumed', async () => {
    const preferences = {
      mode: 'formal',
      externalRecordingConfirmed: true,
      expectedRecordingName: 'one.bdf',
      recordingPlanKey: JSON.stringify([
        'user',
        'subject-1',
        1,
        'personal_calibration',
        null,
        null,
      ]),
    };
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: () => JSON.stringify(preferences),
        setItem: () => {
          throw new Error('write failed');
        },
      },
    });
    await expect(lifecycle.start({ ...plan, dryRun: false }, 'user')).rejects.toThrow();
    expect(ipc.finishRun.mock.calls).toEqual([['created', 'aborted', expect.any(String)]]);
    expect(status().active).toBe(false);
  });

  test('leaving before first render releases the run without scheduling a trial', async () => {
    await lifecycle.start(plan, 'user');
    await lifecycle.leave();
    await lifecycle.leave();
    expect(ipc.finishRun).toHaveBeenCalledTimes(1);
    expect(ipc.saveTrial).not.toHaveBeenCalled();
    expect(status().active).toBe(false);
  });

  test('unmount during a trial interrupts it once and holds the lock until the worker closes', async () => {
    await running();
    expect(status()).toMatchObject({ active: true, phase: 'running', trialIndex: 1 });
    expect(ipc.saveTrial).toHaveBeenCalledTimes(1);
    const leaving = lifecycle.leave();
    expect(status().active).toBe(true);
    await leaving;
    expect(ipc.saveTrial.mock.lastCall?.[1].presentationStatus).toBe('interrupted');
    expect(ipc.finishRun).toHaveBeenCalledTimes(1);
    expect(status()).toMatchObject({ active: false, phase: 'idle' });
  });

  test('releases the lock and keeps the error phase when an abort fails', async () => {
    const execution = await running();
    ipc.finishRun.mockRejectedValueOnce(new Error('worker offline'));
    const pending = execution.abort();
    expect(status()).toMatchObject({ active: true, phase: 'closing' });
    await expect(pending).rejects.toThrow('worker offline');
    expect(status()).toMatchObject({ active: false, phase: 'error' });
    expect(execution.getSnapshot().state.errorMessage).toContain('worker offline');
  });

  test('navigation during the final acknowledgement never races an abort against completion', async () => {
    const execution = await running();
    let resolve = () => {};
    ipc.finishRun.mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    await execution.skipRehearsalTrial(execution.getSnapshot().state);
    await vi.waitFor(() => expect(ipc.finishRun).toHaveBeenCalledOnce());
    expect(status()).toMatchObject({ active: true, phase: 'closing' });
    await lifecycle.leave();
    expect(status().active).toBe(true);
    resolve();
    await vi.waitFor(() => expect(status()).toMatchObject({ active: false, phase: 'idle' }));
    expect(ipc.finishRun.mock.calls).toEqual([['created', 'completed']]);
  });
});
