import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BdfAttachment } from './BdfAttachment';
import { clearArchiveJob, startArchive } from './archiveJobs';
import type { ArchiveResult, ExperimentRun } from './api';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ currentUser: null }) }));
// Dialog interactions run in the browser smoke test. Keep this renderer independent
// of native webview APIs and MUI transitions.
vi.mock('@mui/material/Button', () => ({ default: 'button' }));
vi.mock('@mui/material/Dialog', () => ({ default: 'dialog' }));
vi.mock('@mui/material/DialogTitle', () => ({ default: 'h2' }));
vi.mock('@mui/material/DialogContent', () => ({ default: 'div' }));
vi.mock('@mui/material/DialogActions', () => ({ default: 'footer' }));
vi.mock('./RunLogActions', () => ({ default: () => null }));

const userId = 'operator';
const run: ExperimentRun = {
  userId,
  subjectId: 'test',
  runId: 'run-one',
  status: 'completed',
  mode: 'formal',
  kind: 'effect_evaluation',
  condition: 'regulation',
  emotion: 'anxiety',
  method: 'music',
  durationMinutes: 1,
  startedAt: '2026-03-02T10:00:00Z',
  endedAt: '2026-03-02T10:05:00Z',
  protocolVersion: 'external_bdf_v1',
  eventMappingVersion: 'biosemi_events_v1',
  externalRecordingConfirmedAt: null,
  expectedRecordingName: 'C:/preview/recording.bdf',
  bdfFiles: [],
};
const files = ['C:/preview/one.bdf', 'C:/preview/two.bdf'];
const result: ArchiveResult = {
  run: { ...run, bdfFiles: files },
  path: 'C:/preview/archive',
  bdfAudit: { matched: true, expected: 12, observed: 12, message: '序列一致' },
  analysis: { status: 'completed', epochCount: 31, message: '已保存至 mne。' },
};
function render(item = run, owner = userId) {
  return renderToStaticMarkup(
    createElement(BdfAttachment, { run: item, userId: owner, onSaved: vi.fn() }),
  );
}

afterEach(() => {
  clearArchiveJob(userId, run.runId);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('automatic BDF archive', () => {
  it('offers one-click handling for planned and linked paths while keeping manual operations', () => {
    expect(render()).toContain('核验并归档');
    expect(render()).toContain('核验并关联本次 BDF');
    expect(render(result.run)).toContain('核验并归档');
    expect(render(result.run)).toContain('重新选择 BDF 文件');
    const unplanned = render({ ...run, expectedRecordingName: null });
    expect(unplanned).not.toContain('核验并归档');
    expect(unplanned).toContain('选择 BDF 文件');
    expect(render(run, 'another')).toBe('');
  });

  it('ignores invalid attempts and keeps manual association for aborted runs', async () => {
    for (const item of [
      { ...run, status: 'aborted' },
      { ...run, status: 'running' },
      { ...run, mode: 'rehearsal' as const },
      { ...run, userId: 'other' },
    ]) {
      expect(render(item)).not.toContain('核验并归档');
      await startArchive(item, userId, files);
    }
    await startArchive(run, userId, []);
    expect(render({ ...run, status: 'aborted' })).toContain('核验并关联本次 BDF');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends volumes in operator order once and restores receipts across remounts only for that run', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(result);
    const pending = startArchive(run, userId, files);
    expect(render()).toContain('归档中…');
    const duplicate = startArchive(run, userId, [...files].reverse());
    await Promise.all([pending, duplicate]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('experiment_archive', {
      userId,
      runId: run.runId,
      bdfFiles: files,
    });
    const receipt = render(result.run);
    expect(receipt).toContain(result.path);
    expect(receipt).toContain('BDF 标记核对一致');
    expect(receipt).toContain('31 个窗口');
    expect(render({ ...run, userId: 'other' }, 'other')).not.toContain(result.path);
    expect(render({ ...run, runId: 'another' })).not.toContain(result.path);
    clearArchiveJob(userId, run.runId);
    expect(render(result.run)).not.toContain(result.path);
  });

  it('shows mismatch reports without claiming the files were linked', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      ...result,
      run,
      bdfAudit: { matched: false, expected: 12, observed: 11, message: '第 3 项不一致' },
      analysis: { status: 'skipped', message: '保留原关联' },
    });
    await startArchive(run, userId, files);
    const receipt = render();
    expect(receipt).toContain('role="alert"');
    expect(receipt).toContain('第 3 项不一致');
    expect(receipt).toContain('实际 11 / 预期 12');
    expect(receipt).toContain('已跳过 MNE 分窗');
    expect(receipt).toContain(result.path);
    expect(receipt).not.toContain('已关联 BDF');
  });

  it('keeps the audit visible on analysis failure, then allows a fresh attempt', async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({
        ...result,
        analysis: { status: 'failed', message: '本机缺少分析环境' },
      })
      .mockResolvedValueOnce({
        ...result,
        path: 'C:/preview/new',
        analysis: { status: 'completed', epochCount: 0, message: '只有注释' },
      });
    await startArchive(run, userId, files);
    const receipt = render(result.run);
    expect(receipt).toContain(result.path);
    expect(receipt).toContain('序列一致');
    expect(receipt).toContain('MNE 分窗失败');
    expect(receipt).toContain('本机缺少分析环境');
    await startArchive(result.run, userId, files);
    expect(render(result.run)).toContain('0 个窗口');
    expect(render(result.run)).not.toContain(result.path);
  });

  it('rejects a response for a different user and releases the lock on errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(invoke)
      .mockResolvedValueOnce({
        ...result,
        run: { ...result.run, userId: 'other' },
      })
      .mockRejectedValueOnce('BDF 尚未停止保存');
    await startArchive(run, userId, files);
    expect(render()).toContain('与当前实验不符');
    expect(render()).not.toContain(result.path);
    await startArchive(run, userId, files);
    expect(render()).toContain('BDF 尚未停止保存');
  });
});
