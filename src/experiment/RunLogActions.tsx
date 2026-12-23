import { useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { deleteRun, exportRun, type ExperimentRun } from './api';
import { canAssociateBdf, isRunning } from './archiveView';
import { describeFriendlyError } from '../ui/friendlyError';
import { useConfirmDialog } from '../ui/useConfirmDialog';
import styles from './ExperimentArchive.module.css';

type Props = {
  run: ExperimentRun;
  userId: string;
  disabled: boolean;
  onBusyChange: (active: boolean) => void;
  onDeleted?: () => void;
};

export default function RunLogActions({ run, userId, disabled, onBusyChange, onDeleted }: Props) {
  const { confirm, confirmDialogElement } = useConfirmDialog();
  const [error, setError] = useState('');
  const [exported, setExported] = useState<Awaited<ReturnType<typeof exportRun>> | null>(null);
  const [action, setAction] = useState('');

  async function perform(label: string, task: () => Promise<void>) {
    if (disabled) return;
    onBusyChange(true);
    setAction(label);
    setError('');
    try {
      await task();
    } catch (failure) {
      setError(describeFriendlyError(failure, label));
    } finally {
      setAction('');
      onBusyChange(false);
    }
  }

  const audit = exported?.bdfAudit;
  return (
    <>
      {canAssociateBdf(run) && (
        <p className={styles.empty}>
          {run.bdfFiles.length
            ? '如需另存日志，可自行选择目录。单独导出会核对 BDF 标记，不重复分窗。'
            : '尚未关联 BDF，单独导出日志只包含软件记录。'}
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          disabled={disabled}
          className={styles.tool}
          onClick={() =>
            void perform('导出实验日志', async () => {
              const folder = await open({
                directory: true,
                multiple: false,
                title: '选择实验日志导出目录',
              });
              if (typeof folder !== 'string') return;
              setExported(null);
              setExported(await exportRun(run.runId, folder));
            })
          }
        >
          {action === '导出实验日志' ? '正在导出…' : '导出实验日志'}
        </button>
        {onDeleted && (
          <button
            type="button"
            disabled={disabled || isRunning(run)}
            className={styles.remove}
            onClick={() =>
              void perform('删除实验记录', async () => {
                const ok = await confirm({
                  title: '删除实验记录',
                  description: `确定要删除被试 ${run.subjectId} 的本次实验记录（${run.runId}）吗？关联的事件记录和试次数据将被彻底删除，此操作不可逆。`,
                  confirmText: '删除',
                  cancelText: '取消',
                  destructive: true,
                });
                if (!ok) return;
                await deleteRun(run.runId, userId);
                onDeleted();
              })
            }
          >
            删除记录
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {exported && (
        <div className={styles.exportSummary}>
          <p role="status" className={styles.notice}>
            实验日志已导出到 {exported.path}
          </p>
          {audit && (
            <p
              role={audit.matched ? 'status' : 'alert'}
              className={audit.matched ? styles.notice : styles.warning}
            >
              <strong>BDF 标记{audit.matched ? '核对一致' : '需人工核对'}</strong>
              {' · '}实际 {audit.observed} / 预期 {audit.expected}
              <span>{audit.message}</span>
            </p>
          )}
        </div>
      )}
      {confirmDialogElement}
    </>
  );
}
