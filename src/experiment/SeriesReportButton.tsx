import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { exportEffectReport } from '../mentalScale/scaleRecordsApi';
import { describeFriendlyError } from '../ui/friendlyError';
import styles from './ExperimentArchive.module.css';

type Props = {
  userId: string;
  runId: string;
  seriesId: string;
  rounds: number;
  disabled: boolean;
  onBusyChange: (value: boolean) => void;
};

export default function SeriesReportButton({
  userId,
  runId,
  seriesId,
  rounds,
  disabled,
  onBusyChange,
}: Props) {
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function download() {
    if (disabled || writing) return;
    setWriting(true);
    onBusyChange(true);
    setNotice('');
    setError('');
    try {
      const prefix = seriesId.replace(/[^a-z0-9-]/gi, '').slice(0, 8);
      const path = await save({
        title: '导出本组已完成轮次，请使用新文件名',
        defaultPath: `series-${prefix}-${Date.now()}.csv`,
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (!path) return;
      const result = await exportEffectReport({ kind: 'series', runId, userId, path });
      setNotice(
        `已导出本组 ${result.exportedRounds} / ${rounds} 轮完整正式评分，文件保存至 ${result.path}`,
      );
    } catch (reason) {
      setError(describeFriendlyError(reason, '导出本组轮次'));
    } finally {
      setWriting(false);
      onBusyChange(false);
    }
  }
  return (
    <div className={styles.resultArchive}>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.tool}
          disabled={disabled || writing}
          onClick={() => void download()}
        >
          {writing ? '正在导出…' : '导出本组已完成轮次（CSV）'}
        </button>
      </div>
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
