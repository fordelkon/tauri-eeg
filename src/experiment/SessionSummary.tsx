import { useMemo, useState } from 'react';
import { type ExperimentRun, exportSession, type SessionExport } from './api';
import { hasSession, sessionLabel, sessionMatrix } from './archiveView';
import { describeFriendlyError } from '../ui/friendlyError';
import styles from './SessionSummary.module.css';

type Props = {
  userId: string;
  runs: ExperimentRun[];
  matches: ExperimentRun[];
  busy: boolean;
  onBusy: (value: boolean) => void;
};

export default function SessionSummary({ userId, runs, matches, busy, onBusy }: Props) {
  // Search narrows the choices, never the runs inside a selected session.
  const visits = useMemo(() => {
    const byKey = new Map<string, { subjectId: string; session: number }>();
    for (const run of matches) {
      if (run.userId !== userId || run.mode !== 'formal' || !hasSession(run)) continue;
      byKey.set(JSON.stringify([run.subjectId, run.session]), {
        subjectId: run.subjectId,
        session: run.session,
      });
    }
    return byKey;
  }, [matches, userId]);
  const [selected, select] = useState('');
  const [result, setResult] = useState<{ key: string; report?: SessionExport; error?: string }>();
  const active = visits.has(selected) ? selected : visits.keys().next().value;
  const visit = active && visits.get(active);
  if (!visit || !active) return null;
  const { subjectId, session } = visit;
  const scope = { userId, subjectId, session, hardwareTest: false };
  const { completed } = sessionMatrix(runs, scope);
  const feedback = result?.key === active ? result : null;
  const pending = !!feedback && !feedback.report && !feedback.error;
  async function generate() {
    if (busy || !active) return;
    onBusy(true);
    setResult({ key: active });
    try {
      const report = await exportSession(userId, subjectId, session);
      setResult({ key: active, report });
    } catch (error) {
      setResult({ key: active, error: describeFriendlyError(error, '生成 Session 汇总') });
    } finally {
      onBusy(false);
    }
  }
  const report = feedback?.report;
  return (
    <section className={styles.panel} aria-label="Session 汇总">
      <div className={styles.line}>
        <label>
          访视汇总
          <select
            aria-label="汇总被试与 Session"
            value={active}
            disabled={busy}
            onChange={(e) => {
              select(e.currentTarget.value);
              setResult(undefined);
            }}
          >
            {[...visits].map(([key, item]) => (
              <option key={key} value={key}>
                {item.subjectId} · {sessionLabel(item.session)}
              </option>
            ))}
          </select>
        </label>
        <span>正式完成 {completed} / 9 项</span>
        <button type="button" disabled={busy} onClick={() => void generate()}>
          {pending ? '汇总中…' : '生成 Session 汇总'}
        </button>
      </div>
      <p>包含该访视全部情绪及补测。先逐次核验并归档，未通过核验和空载记录只列入清单与质控表。</p>
      {feedback?.error && <p role="alert">{feedback.error}</p>}
      {report && (
        <div className={styles.receipt} role="status">
          <strong>
            共 {report.total} 次，纳入 {report.included} 次 · {report.windows} 个窗口 ·{' '}
            {report.completeEmotions} 种情绪集齐三条件
          </strong>
          {report.included < report.total && (
            <p>有 {report.total - report.included} 次未纳入，请查看 quality_control.csv。</p>
          )}
          <p>打开目录中的 index.html 查看本次快照。重新汇总会另存新版本。</p>
          <code>{report.path}</code>
        </div>
      )}
    </section>
  );
}
