import { useEffect, useId, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import { open } from '@tauri-apps/plugin-dialog';
import { useAuth } from '../auth/AuthContext';
import { describeFriendlyError } from '../ui/friendlyError';
import { associateBdf, listRuns, type ArchiveResult, type ExperimentRun } from './api';
import { clearArchiveJob, startArchive, useArchiveBusy, useArchiveJob } from './archiveJobs';
import { canAssociateBdf } from './archiveView';
import RunLogActions from './RunLogActions';
import { formatRunTimestamp } from '../pages/home/effectHistoryView';
import styles from './ExperimentArchive.module.css';

type Props = {
  run: ExperimentRun;
  userId: string;
  onSaved: (run: ExperimentRun) => void;
  disabled?: boolean;
  onBusyChange?: (active: boolean) => void;
};

export function BdfAttachment({ run, userId, onSaved, disabled, onBusyChange }: Props) {
  const [operation, setOperation] = useState<'choose' | 'expected' | 'manual' | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [error, setError] = useState('');
  const titleId = useId();
  const job = useArchiveJob(userId, run.runId);
  const receipt = job?.state === 'finished' ? job.receipt : null;
  const completed = run.mode === 'formal' && run.status === 'completed' && run.userId === userId;
  useEffect(() => {
    // Recover an association that completed while navigating to the history page.
    if (!completed || !receipt) return;
    const current = JSON.stringify(run.bdfFiles);
    if (
      current === JSON.stringify(receipt.previousFiles) &&
      current !== JSON.stringify(receipt.savedFiles)
    ) {
      onSaved({ ...run, bdfFiles: receipt.savedFiles });
    }
  }, [completed, receipt, run, onSaved]);
  if (!canAssociateBdf(run) || run.userId !== userId) return null;
  const archiving = job?.state === 'pending';
  const busy = operation !== null || disabled || archiving;
  const replacing = run.bdfFiles.length > 0;
  const planned = run.expectedRecordingName?.trim();
  const absolute = (p: string) => /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(p);
  const expectedPath = planned && absolute(planned) ? planned : undefined;
  const previousPath = run.bdfFiles.find(absolute) ?? expectedPath;
  const defaultPath = previousPath?.replace(/[^\\/]+$/, '');
  const files = run.bdfFiles.length ? run.bdfFiles : planned ? [planned] : [];

  function archive(paths: string[]) {
    if (busy || !completed) return;
    setSelection([]);
    setError('');
    void startArchive(run, userId, paths);
  }

  function movePart(index: number, offset: -1 | 1) {
    const next = [...selection];
    const target = index + offset;
    [next[target], next[index]] = [next[index], next[target]];
    setSelection(next);
  }

  async function attach(action: 'choose' | 'expected' | 'manual') {
    if (busy) return;
    setOperation(action);
    onBusyChange?.(true);
    setError('');
    try {
      if (action === 'choose') {
        const paths = await open({
          multiple: true,
          defaultPath,
          filters: [{ name: 'BioSemi BDF', extensions: ['bdf'] }],
        });
        if (paths) setSelection(Array.isArray(paths) ? paths : [paths]);
        return;
      }
      const paths = action === 'expected' && expectedPath ? [expectedPath] : selection;
      if (!paths.length) return;
      setSelection([]);
      const saved = await associateBdf(run.runId, userId, paths);
      if (saved.runId !== run.runId || saved.userId !== userId) {
        throw new Error('返回的记录与当前实验不符，请刷新后核对。');
      }
      clearArchiveJob(userId, run.runId);
      onSaved(saved);
    } catch (failure) {
      setError(describeFriendlyError(failure, '关联 BDF'));
    } finally {
      setOperation(null);
      onBusyChange?.(false);
    }
  }
  return (
    <section className={styles.attachment} aria-label="BDF 归档">
      <div className={styles.attachmentHeading}>
        <h3 aria-live="polite">
          {replacing ? `已关联 BDF · ${run.bdfFiles.length} 个文件` : '关联 BDF 文件'}
        </h3>
        <span className={styles.meta}>
          {run.subjectId} · 编号 {run.runId.slice(0, 8)}
        </span>
        {run.hardwareTest && <span className={styles.testLabel}>空载联调</span>}
      </div>
      {!replacing && <p>先在 ActiView 停止保存。如有分卷，请一次选中全部文件。</p>}
      {completed && !receipt && (
        <p>核验标记、导出日志并按 2 秒分窗。每次归档都会新建目录并保留原文件。</p>
      )}
      {completed && receipt && <ArchiveReceipt {...receipt} />}
      {files.length > 0 && (
        <ul className={styles.fileList}>
          {files.map((path) => (
            <li key={path}>
              {!replacing && <span className={styles.expected}>预期文件</span>}
              {absolute(path) ? (
                <details className={styles.filePath}>
                  <summary title="展开完整路径">{path.split(/[\\/]/).pop()}</summary>
                  <code>{path}</code>
                </details>
              ) : (
                <code>{path}</code>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.fileActions}>
        {completed && (expectedPath || replacing || archiving) && (
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => archive(files)}
          >
            {archiving ? '归档中…' : '核验并归档'}
          </button>
        )}
        {expectedPath && !replacing && (
          <button
            type="button"
            className={completed ? styles.tool : styles.primary}
            disabled={busy}
            onClick={() => void attach('expected')}
          >
            {operation === 'expected' ? '核验中…' : '核验并关联本次 BDF'}
          </button>
        )}
        <button
          type="button"
          className={expectedPath || replacing ? styles.tool : styles.primary}
          disabled={busy}
          onClick={() => void attach('choose')}
        >
          {operation === 'manual' ? '核验中…' : replacing ? '重新选择 BDF 文件' : '选择 BDF 文件'}
        </button>
      </div>
      {selection.length > 0 && (
        <Dialog open onClose={() => setSelection([])} aria-labelledby={titleId}>
          <DialogTitle id={titleId}>核对本次实验的 BDF 文件</DialogTitle>
          <DialogContent className={styles.review}>
            <p>
              <strong>{run.subjectId}</strong> · {formatRunTimestamp(run.startedAt)} · 编号{' '}
              {run.runId.slice(0, 8)}
            </p>
            {planned && (
              <p>
                预期文件 <code>{planned}</code>
              </p>
            )}
            {replacing && (
              <p className={styles.warning}>
                确认后将替换原有的 {run.bdfFiles.length} 个文件关联，磁盘文件会保留。
                {completed && '选择「核验并归档」时，仅在标记核对通过后替换关联。'}
              </p>
            )}
            <p>
              已选 {selection.length} 个文件，请核对被试和实验编号。
              {selection.length > 1 && '请按采集顺序排列分卷，导出时会依次核对。'}
            </p>
            <ol>
              {selection.map((path, index) => (
                <li key={path}>
                  <code>{path}</code>
                  {selection.length > 1 && (
                    <div>
                      <Button
                        size="small"
                        aria-label={`上移第 ${index + 1} 卷`}
                        disabled={index === 0}
                        onClick={() => movePart(index, -1)}
                      >
                        上移
                      </Button>
                      <Button
                        size="small"
                        aria-label={`下移第 ${index + 1} 卷`}
                        disabled={index === selection.length - 1}
                        onClick={() => movePart(index, 1)}
                      >
                        下移
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </DialogContent>
          <DialogActions className={styles.reviewActions}>
            <Button autoFocus onClick={() => setSelection([])}>
              取消
            </Button>
            <Button
              variant={completed ? 'outlined' : 'contained'}
              disabled={busy}
              onClick={() => void attach('manual')}
            >
              {replacing ? '确认替换关联' : '核验并关联'}
            </Button>
            {completed && (
              <Button variant="contained" disabled={busy} onClick={() => archive(selection)}>
                核验并归档
              </Button>
            )}
          </DialogActions>
        </Dialog>
      )}
      {archiving && (
        <p role="status">
          正在核对 BDF 并生成本地分析结果，请勿关闭应用。可在本窗口的实验记录中查看结果。
        </p>
      )}
      {completed && job?.state === 'failed' && (
        <p role="alert" className={styles.error}>
          {job.error}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  );
}

function ArchiveReceipt({ path, bdfAudit, analysis }: Omit<ArchiveResult, 'run'>) {
  const done = bdfAudit.matched && analysis.status === 'completed';
  const analysisLabel = done
    ? 'MNE 分窗完成'
    : analysis.status === 'failed'
      ? 'MNE 分窗失败'
      : '已跳过 MNE 分窗';
  return (
    <div className={styles.receipt} role={done ? 'status' : 'alert'}>
      <p className={bdfAudit.matched ? styles.notice : styles.warning}>
        <strong>BDF 标记{bdfAudit.matched ? '核对一致' : '需人工核对'}</strong>
        {' · '}实际 {bdfAudit.observed} / 预期 {bdfAudit.expected}
        <span>{bdfAudit.message}</span>
      </p>
      <p className={done ? styles.notice : styles.warning}>
        <strong>{analysisLabel}</strong>
        {done && analysis.epochCount !== undefined && ` · ${analysis.epochCount} 个窗口`}
        <span>{analysis.message}</span>
      </p>
      <p className={styles.folder}>
        归档目录 <code>{path}</code>
      </p>
    </div>
  );
}

export function ResultBdfAttachment({ runId }: { runId: string }) {
  const { currentUser } = useAuth();
  const userId = currentUser?.id;
  return userId ? (
    <ResultArchive key={JSON.stringify([userId, runId])} runId={runId} userId={userId} />
  ) : null;
}

function ResultArchive({ runId, userId }: { runId: string; userId: string }) {
  const [run, setRun] = useState<ExperimentRun | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [acting, setBusy] = useState(false);
  const busy = useArchiveBusy() || acting;
  useEffect(() => {
    let current = true;
    setError('');
    void Promise.resolve()
      .then(() => (current ? listRuns(userId) : []))
      .then((items) => {
        if (!current) return;
        const item = items.find((item) => item.runId === runId && item.userId === userId);
        if (!item) throw new Error('未找到此账号的实验记录。');
        setRun(item);
      })
      .catch((reason) => {
        if (current) setError(describeFriendlyError(reason, '读取实验记录'));
      });
    return () => {
      current = false;
    };
  }, [attempt, runId, userId]);
  if (error)
    return (
      <p role="alert">
        {error} <Button onClick={() => setAttempt((value) => value + 1)}>重试</Button>
      </p>
    );
  if (!run)
    return (
      <p className={styles.empty} role="status">
        正在读取本次实验记录…
      </p>
    );
  if (!canAssociateBdf(run)) return null;
  return (
    <div className={styles.resultArchive}>
      <BdfAttachment
        run={run}
        userId={userId}
        onSaved={setRun}
        disabled={busy}
        onBusyChange={setBusy}
      />
      {run.bdfFiles.length > 0 && (
        <RunLogActions
          key={JSON.stringify(run.bdfFiles)}
          run={run}
          userId={userId}
          disabled={busy}
          onBusyChange={setBusy}
        />
      )}
    </div>
  );
}
