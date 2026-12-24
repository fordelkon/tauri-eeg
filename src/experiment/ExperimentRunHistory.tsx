import SessionSummary from './SessionSummary';
import { useEffect, useMemo, useRef, useState } from 'react';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { useAuth } from '../auth/AuthContext';
import { BdfAttachment } from './BdfAttachment';
import { listRuns, type ExperimentRun } from './api';
import {
  archiveCondition,
  archivedSeries,
  canAssociateBdf,
  filterArchive,
  hasSession,
  sessionLabel,
} from './archiveView';
import { clearArchiveJob, useArchiveBusy } from './archiveJobs';
import SeriesReportButton from './SeriesReportButton';
import RunLogActions from './RunLogActions';
import { isTauriAvailable } from '../ui/tauriEnvironment';
import { describeFriendlyError } from '../ui/friendlyError';
import { formatRunTimestamp } from '../pages/home/effectHistoryView';
import styles from './ExperimentArchive.module.css';

const statusLabels: Record<string, string> = {
  active: '进行中',
  running: '进行中',
  completed: '已完成',
  aborted: '已中止',
  interrupted: '中断',
  failed: '失败',
};
const flowLabels: Record<string, string> = {
  effect_evaluation: '效果评价',
  personal_calibration: '个人校准',
  held_out_generation: '独立诱发',
};
const pageSize = 20;

export default function ExperimentRunHistory() {
  const { currentUser } = useAuth();
  if (!isTauriAvailable() || !currentUser?.id) {
    return <p className={styles.empty}>请登录桌面端查看实验记录。</p>;
  }
  return <RunList key={currentUser.id} userId={currentUser.id} />;
}

function RunList({ userId }: { userId: string }) {
  const archiveRef = useRef<HTMLElement>(null);
  const [runs, setRuns] = useState<ExperimentRun[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [acting, setActing] = useState(false);
  const [query, setQuery] = useState('');
  const [visit, setVisit] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const busy = useArchiveBusy() || loading || acting;
  const sessions = useMemo(
    () => [...new Set(runs.filter(hasSession).map((run) => run.session))].sort((a, b) => a - b),
    [runs],
  );
  const activeVisit =
    sessions.length && (sessions.includes(Number(visit)) || visit === 'unknown') ? visit : '';
  const matches = useMemo(() => {
    const filtered = activeVisit
      ? runs.filter((run) =>
          activeVisit === 'unknown'
            ? !hasSession(run)
            : hasSession(run) && String(run.session) === activeVisit,
        )
      : runs;
    return filterArchive(filtered, query);
  }, [runs, query, activeVisit]);

  useEffect(() => {
    let mounted = true;
    void Promise.resolve()
      .then(() => (mounted ? listRuns(userId) : []))
      .then((items) => {
        if (mounted) setRuns(items.filter((item) => item.userId === userId));
      })
      .catch((failure: unknown) => {
        if (mounted) setError(describeFriendlyError(failure, '读取实验记录'));
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [userId, revision]);

  useEffect(() => {
    if (loading || revision > 0) return;
    const archive = archiveRef.current?.closest('details');
    const workspace = archive?.closest('#workspace-content');
    if (
      archive?.open &&
      workspace &&
      archive.getBoundingClientRect().bottom > workspace.getBoundingClientRect().bottom
    ) {
      archive.scrollIntoView({ block: 'start' });
    }
  }, [loading, revision]);

  return (
    <section className={styles.history} aria-label="实验记录" ref={archiveRef}>
      <header className={styles.listHeader}>
        <h2>实验记录</h2>
        {sessions.length > 0 && (
          <select
            className={styles.sessionFilter}
            aria-label="按 Session 筛选"
            value={activeVisit}
            disabled={busy}
            onChange={(event) => {
              setVisit(event.target.value);
              setLimit(pageSize);
            }}
          >
            <option value="">全部 Session</option>
            {sessions.map((session) => (
              <option key={session} value={session}>
                {sessionLabel(session)}
              </option>
            ))}
            <option value="unknown">无访视编号</option>
          </select>
        )}
        {runs.length > 0 && (
          <input
            type="search"
            className={styles.search}
            aria-label="按被试、访视、记录、计划编号、情绪或条件查找"
            placeholder="被试、访视、情绪、条件或编号"
            value={query}
            disabled={busy}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(pageSize);
            }}
          />
        )}
        <button
          type="button"
          className={styles.tool}
          disabled={busy}
          onClick={() => {
            setLoading(true);
            setError('');
            setNotice('');
            setRevision((n) => n + 1);
          }}
        >
          <RefreshRoundedIcon fontSize="inherit" />
          {loading ? '读取中…' : '刷新记录'}
        </button>
      </header>
      <SessionSummary {...{ userId, runs, matches, busy }} onBusy={setActing} />
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {!loading && !error && !runs.length && (
        <p className={styles.empty}>暂无实验记录。完成实验后，可在这里查看。</p>
      )}
      {runs.length > 0 && (
        <p role="status" className={styles.count}>
          {matches.length
            ? `显示 ${Math.min(matches.length, limit)} / ${matches.length} 条记录`
            : '未找到匹配的实验记录。'}
        </p>
      )}
      {matches.slice(0, limit).map((run) => (
        <RunRecord
          key={run.runId}
          run={run}
          userId={userId}
          disabled={busy}
          onBusyChange={setActing}
          onSaved={(saved) =>
            setRuns((items) => items.map((item) => (item.runId === run.runId ? saved : item)))
          }
          onDeleted={() => {
            clearArchiveJob(userId, run.runId);
            setNotice(`已删除实验记录：${run.runId}`);
            setRuns((items) => items.filter((item) => item.runId !== run.runId));
            if (runs.length === 1) setQuery('');
          }}
        />
      ))}
      {limit < matches.length && (
        <button
          type="button"
          className={styles.tool}
          disabled={busy}
          onClick={() => setLimit((n) => n + pageSize)}
        >
          显示更多记录
        </button>
      )}
      {matches.length > 0 && (
        <p className={styles.markerNote}>
          核对结束标记时，<b>61</b> 表示正常结束，<b>91</b> 表示中止。
        </p>
      )}
    </section>
  );
}

type RecordProps = {
  run: ExperimentRun;
  userId: string;
  disabled: boolean;
  onBusyChange: (active: boolean) => void;
  onSaved: (run: ExperimentRun) => void;
  onDeleted: () => void;
};

function RunRecord({ run, ...props }: RecordProps) {
  const [opened, setOpened] = useState(false);
  const series = archivedSeries(run);
  const condition = archiveCondition(run);
  return (
    <details
      className={styles.record}
      onToggle={(event) => {
        if (event.currentTarget === event.target && event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>
        <span className={styles.identity}>
          <strong>{run.subjectId || '未登记被试'}</strong>
          {run.kind === 'effect_evaluation' && (
            <span className={styles.visit}>
              {hasSession(run) ? sessionLabel(run.session) : '无访视编号'}
            </span>
          )}
          {run.hardwareTest && <span className={styles.testLabel}>空载联调</span>}
          {condition && <span className={styles.condition}>{condition}</span>}
          <span className={styles.meta}>
            {flowLabels[run.kind] ?? run.kind}
            {!run.hardwareTest && (run.mode === 'formal' ? ' · 正式' : ' · 排练')}
            {series &&
              ` · 计划 ${series.seriesId.slice(0, 8)} · 第 ${series.round}/${series.rounds} 轮`}
            {canAssociateBdf(run) && (run.bdfFiles.length ? ' · BDF 已关联' : ' · BDF 待关联')}
          </span>
          <time dateTime={run.startedAt} title={new Date(run.startedAt).toLocaleString()}>
            {formatRunTimestamp(run.startedAt)} · 编号 {run.runId.slice(0, 8)}
          </time>
        </span>
        <span className={styles.status} data-status={run.status}>
          {statusLabels[run.status] ?? run.status}
        </span>
        <ExpandMoreRoundedIcon aria-hidden="true" fontSize="small" />
      </summary>
      {opened && <RunDetail key={JSON.stringify(run.bdfFiles)} {...props} run={run} />}
    </details>
  );
}

function RunDetail({ run, userId, disabled, onBusyChange, onSaved, onDeleted }: RecordProps) {
  const series = archivedSeries(run);
  return (
    <div className={styles.detail}>
      <dl className={styles.facts}>
        {(run.emotion || run.condition) && (
          <>
            <dt>实验条件</dt>
            <dd>{archiveCondition(run)}</dd>
          </>
        )}
      </dl>
      <BdfAttachment
        run={run}
        userId={userId}
        disabled={disabled}
        onBusyChange={onBusyChange}
        onSaved={onSaved}
      />
      <RunLogActions {...{ run, userId, disabled, onBusyChange, onDeleted }} />
      {series && run.mode === 'formal' && run.status === 'completed' && (
        <SeriesReportButton
          {...{ userId, disabled, onBusyChange }}
          runId={run.runId}
          seriesId={series.seriesId}
          rounds={series.rounds}
        />
      )}
      <p className={styles.runId}>
        记录编号 <code>{run.runId}</code>
      </p>
    </div>
  );
}
