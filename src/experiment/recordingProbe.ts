import type { RecordingProbe } from './api';

export type ProbeMessage = { blocked: boolean; text: string };

export function describeRecordingProbe(probe: RecordingProbe | null, remote = false): ProbeMessage {
  if (remote && probe?.state === 'missing') {
    return { blocked: false, text: '本机没有对应文件，请在采集电脑人工核对完整文件名和保存秒数。' };
  }
  switch (probe?.state) {
    case 'unreserved':
      return { blocked: true, text: '预留记录与当前账号或被试不符。请返回第一步核对本轮设置。' };
    case 'missing':
      return {
        blocked: true,
        text: '在预留位置找不到 BDF。请用 Start File 粘贴上方完整路径，保存后重新检查。',
      };
    case 'invalid':
      return {
        blocked: true,
        text: '路径或 BDF 文件头异常。请核对预留文件，勿使用链接、其他格式或短测文件。',
      };
    case 'finalized':
      return {
        blocked: true,
        text: '文件头已有结束记录，可能是旧文件。请重新预留路径，勿覆盖已有数据。',
      };
    case 'pending':
      return {
        blocked: false,
        text: '文件已创建，暂未读到数据。可能已暂停或仍在缓冲。若显示 Paused，点击一次恢复保存。',
      };
    case 'data':
      return {
        blocked: false,
        text: `BDF 已有数据（${(probe.bytes / 1048576).toFixed(2)} MiB）。请继续核对保存秒数是否增长。`,
      };
    default:
      return {
        blocked: false,
        text: '暂时无法读取文件，可能正由 ActiView 独占。请手动核对文件名和保存计数。',
      };
  }
}
