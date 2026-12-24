import { invoke } from '@tauri-apps/api/core';

export type ExperimentMode = 'formal' | 'rehearsal';
export type TriggerPortKind = 'bluetooth' | 'usb' | 'pci' | 'unknown';
export type TriggerPort = {
  portName: string;
  description: string;
  kind: TriggerPortKind;
  ftdi?: boolean;
};
export type TriggerStatus = {
  connected: boolean;
  /** True once a test pulse (254) has succeeded since the last connect. */
  tested: boolean;
  portName: string | null;
  activeRunId: string | null;
  lastError: string | null;
};
export type ExperimentRun = {
  session?: number;
  hardwareTest?: boolean;
  runId: string;
  userId: string | null;
  subjectId: string;
  kind: string;
  mode: ExperimentMode;
  status: string;
  emotion: string | null;
  condition: string | null;
  method: string | null;
  durationMinutes: number | null;
  startedAt: string;
  endedAt: string | null;
  protocolVersion: string;
  materials?: unknown;
  eventMappingVersion: string;
  externalRecordingConfirmedAt: string | null;
  expectedRecordingName: string | null;
  bdfFiles: string[];
};
export type CreateRunInput = {
  session?: number;
  hardwareTest?: boolean;
  remoteRecording?: boolean;
  userId: string | null;
  subjectId: string;
  flowKind: string;
  emotion?: string;
  condition?: string;
  method?: string;
  durationMinutes?: number;
  mode: ExperimentMode;
  externalRecordingConfirmed: boolean;
  expectedRecordingName?: string;
  materials?: unknown;
};
export type ExperimentEvent = {
  eventId: string;
  runId: string;
  event: string;
  sequence: number;
  code: number | null;
  result: 'written' | 'rehearsal' | 'logged' | 'failed' | 'unknown';
  error: string | null;
};
export type EmitEventInput = {
  runId: string;
  eventId: string;
  phaseInstanceId: string;
  eventName: string;
  trialId?: string;
  mediaId?: string;
  source: string;
  frontendMonotonicMs: number;
  details?: unknown;
};

export const listTriggerPorts = () => invoke<TriggerPort[]>('trigger_list_ports');
export type RecordingProbe =
  | { state: 'unreserved' | 'missing' | 'pending' | 'unavailable' | 'invalid' | 'finalized' }
  | { state: 'data'; bytes: number };

export function inspectReservedBdf(userId: string, subjectId: string, path: string) {
  return invoke<RecordingProbe>('inspect_reserved_bdf', { userId, subjectId, path });
}

export const getTriggerStatus = () => invoke<TriggerStatus>('trigger_status');
export const connectTrigger = (portName: string) =>
  invoke<TriggerStatus>('trigger_connect', { portName });
export const disconnectTrigger = () => invoke<TriggerStatus>('trigger_disconnect');
export const testTrigger = () => invoke<TriggerStatus>('trigger_test');

export function createRun({ flowKind, remoteRecording, ...input }: CreateRunInput) {
  if (!input.userId) return Promise.reject(new Error('请先登录再开始实验。'));
  if (!__EXPERIMENT_DEV__ && input.mode !== 'formal')
    return Promise.reject(new Error('发布版仅支持正式实验。'));
  return invoke<ExperimentRun>('experiment_start', {
    input: { ...input, kind: flowKind },
    ...(remoteRecording === true && input.mode === 'formal' ? { remoteRecording: true } : {}),
  });
}

export async function emitEvent({ eventName, frontendMonotonicMs, ...input }: EmitEventInput) {
  const event = await invoke<ExperimentEvent>('experiment_event', {
    input: { ...input, event: eventName, softwareTimeMs: frontendMonotonicMs },
  });
  if (event.result === 'failed' || event.result === 'unknown') {
    throw new Error(event.error ?? 'Trigger 发送未完成，当前实验已中断。');
  }
  return event;
}

export function finishRun(
  runId: string,
  status: 'completed' | 'aborted',
  reason = '操作者结束实验',
) {
  return status === 'completed'
    ? invoke<ExperimentRun>('experiment_finish', { runId })
    : invoke<ExperimentRun>('experiment_abort', { runId, reason });
}

export const listRuns = (userId?: string) => invoke<ExperimentRun[]>('experiment_list', { userId });
export type SessionExport = {
  path: string;
  total: number;
  included: number;
  windows: number;
  completeEmotions: number;
};
export const exportSession = (userId: string, subjectId: string, session: number) =>
  invoke<SessionExport>('experiment_session_summary', { userId, subjectId, session });
export const deleteRun = (runId: string, userId?: string) =>
  invoke<ExperimentRun>('experiment_delete', { runId, userId });
export const associateBdf = (runId: string, userId: string, bdfFiles: string[]) =>
  invoke<ExperimentRun>('experiment_associate_bdf', { runId, userId, bdfFiles });
export type BdfAudit = {
  matched: boolean;
  observed: number;
  expected: number;
  message: string;
};
export type ArchiveResult = {
  run: ExperimentRun;
  path: string;
  bdfAudit: BdfAudit;
  analysis: {
    status: 'completed' | 'skipped' | 'failed';
    message: string;
    epochCount?: number;
  };
};
export const archiveRun = (runId: string, userId: string, bdfFiles: string[]) =>
  invoke<ArchiveResult>('experiment_archive', { runId, userId, bdfFiles });
export const exportRun = (runId: string, path: string) =>
  invoke<{ path: string; bdfAudit?: BdfAudit }>('experiment_export', { runId, path });
export const saveTrial = <T extends { trialId: string }>(runId: string, trial: T) =>
  invoke<T>('experiment_save_trial', { runId, trial });
