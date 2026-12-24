import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import { useAuth } from '../../auth/AuthContext';
import { sessionLabel } from '../../experiment/archiveView';
import {
  deleteScaleRecord,
  listEffectHistory,
  type EffectHistoryEntryView,
} from '../../mentalScale/scaleRecordsApi';
import { describeFriendlyError } from '../../ui/friendlyError';
import {
  filterHistoryEntries,
  formatRunTimestamp,
  groupHistoryBySubject,
  labelForEmotion,
  labelForHistoryCondition,
} from './effectHistoryView';
import { formatConditionDuration, readFlowStateFromStorage } from './effectEvaluationFlow';
import { EmotionChangeTable } from './EmotionChangeTable';
import styles from './EffectEvaluation.module.css';

/** Keystroke pause before the subject filter re-runs filtering + grouping. */
const SUBJECT_QUERY_DEBOUNCE_MS = 250;

/** Dimension detail table shared by every expanded history row. */
function RunDetailTable({ entry }: { entry: EffectHistoryEntryView }) {
  return (
    <div className={styles.historyDetail}>
      <div className={styles.configSummary}>
        <span className={styles.configChip}>
          诱发后 {formatRunTimestamp(entry.baselineCreatedAt)}
        </span>
        <span className={styles.configChip}>条件后 {formatRunTimestamp(entry.postCreatedAt)}</span>
        {entry.experimentRunId ? (
          <span className={styles.configChip} title={entry.experimentRunId}>
            实验 {entry.experimentRunId.slice(0, 8)}
          </span>
        ) : null}
        <span className={styles.configChip}>
          时长{' '}
          {entry.durationMinutes === null ? '—' : formatConditionDuration(entry.durationMinutes)}
        </span>
        {entry.regulationSkipped ? <span className={styles.configChip}>已跳过剩余时长</span> : null}
      </div>
      <EmotionChangeTable
        changes={entry.emotionChanges}
        scaleId={entry.scaleId}
        emotion={entry.emotion}
        condition={entry.condition}
      />
    </div>
  );
}

type HistoryRowProps = {
  collapseTimeout: 'auto' | 0;
  entry: EffectHistoryEntryView;
  isDeleting: boolean;
  isExpanded: boolean;
  onDeleteRequest: (entry: EffectHistoryEntryView) => void;
  onToggle: (postId: string) => void;
};

/** One expandable history run row (summary line + collapsible detail).
 *  Memoized so keystrokes in the subject filter — which recompute the
 *  filtered groups — do not re-render rows whose entry and expand state did
 *  not change; the toggle/delete callbacks arrive referentially stable. */
const HistoryRow = memo(function HistoryRow({
  collapseTimeout,
  entry,
  isDeleting,
  isExpanded,
  onDeleteRequest,
  onToggle,
}: HistoryRowProps) {
  return (
    <div className={styles.historyRowWrap}>
      <div className={styles.historyRowLine}>
        <button
          type="button"
          className={styles.historyRow}
          aria-expanded={isExpanded}
          aria-controls={`history-detail-${entry.postRecordId}`}
          onClick={() => onToggle(entry.postRecordId)}
        >
          <span
            className={`${styles.expandIcon} ${isExpanded ? styles.expandIconOpen : ''}`}
            aria-hidden="true"
          />
          <span className={styles.historyRowTime}>{formatRunTimestamp(entry.postCreatedAt)}</span>
          <span className={styles.configChip}>
            {entry.session ? sessionLabel(entry.session) : '未标记访视'}
          </span>
          <span className={styles.configChip}>素材类别 {labelForEmotion(entry.emotion)}</span>
          <span className={styles.configChip}>
            {labelForHistoryCondition(entry.condition, entry.method)}
          </span>
        </button>

        <IconButton
          type="button"
          className={styles.historyDeleteButton}
          aria-label={`删除 ${formatRunTimestamp(entry.postCreatedAt)} 的评价记录`}
          title="删除这条评价记录"
          disabled={isDeleting}
          onClick={() => onDeleteRequest(entry)}
          size="small"
        >
          <DeleteOutlineRounded fontSize="small" />
        </IconButton>
      </div>

      <Collapse in={isExpanded} timeout={collapseTimeout} unmountOnExit>
        <div id={`history-detail-${entry.postRecordId}`} role="region">
          <RunDetailTable entry={entry} />
        </div>
      </Collapse>
    </div>
  );
});

/**
 * History review tab: every completed baseline/post run grouped per subject
 * (newest first), with a subject filter and expandable per-run details.
 * Grouping/filtering rules live in the pure `effectHistoryView` module.
 */
export default function EffectHistoryPanel() {
  const { currentUser } = useAuth();
  if (!currentUser?.id) return <p className={styles.panelHint}>请登录后查看评价记录。</p>;
  return <AccountHistory key={currentUser.id} userId={currentUser.id} />;
}

function AccountHistory({ userId }: { userId: string }) {
  const [entries, setEntries] = useState<EffectHistoryEntryView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // Input value stays responsive; the filtering query is its debounced
  // mirror so filterHistoryEntries + groupHistoryBySubject (and every row)
  // only re-run once typing pauses.
  const [subjectQueryInput, setSubjectQueryInput] = useState('');
  const [subjectQuery, setSubjectQuery] = useState('');
  const subjectQueryTimerRef = useRef<number | null>(null);
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<EffectHistoryEntryView | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);

    try {
      setEntries(await listEffectHistory(userId));
    } catch (error) {
      setLoadError(describeFriendlyError(error, '加载历史评价记录'));
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  // The panel mounts lazily (history tab only), so loading on mount is fine.
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const updateSubjectQueryInput = useCallback((value: string) => {
    setSubjectQueryInput(value);
    if (subjectQueryTimerRef.current !== null) {
      window.clearTimeout(subjectQueryTimerRef.current);
    }
    subjectQueryTimerRef.current = window.setTimeout(() => {
      subjectQueryTimerRef.current = null;
      setSubjectQuery(value);
    }, SUBJECT_QUERY_DEBOUNCE_MS);
  }, []);

  useEffect(
    () => () => {
      if (subjectQueryTimerRef.current !== null) {
        window.clearTimeout(subjectQueryTimerRef.current);
        subjectQueryTimerRef.current = null;
      }
    },
    [],
  );

  const filteredEntries = useMemo(
    () => filterHistoryEntries(entries ?? [], subjectQuery),
    [entries, subjectQuery],
  );
  const groups = useMemo(() => groupHistoryBySubject(filteredEntries), [filteredEntries]);

  const toggleRow = useCallback((postId: string) => {
    setExpandedPostId((current) => (current === postId ? null : postId));
  }, []);

  const requestDelete = useCallback((entry: EffectHistoryEntryView) => {
    setPendingDelete(entry);
  }, []);

  const activeRun = useMemo(() => {
    if (pendingDelete === null) {
      return null;
    }

    return readFlowStateFromStorage(window.sessionStorage);
  }, [pendingDelete]);
  const isDeleteTargetOfActiveRun =
    pendingDelete !== null &&
    activeRun !== null &&
    (pendingDelete.baselineRecordId === activeRun.baselineRecordId ||
      pendingDelete.postRecordId === activeRun.postRecordId);

  // prefers-reduced-motion users get an instant expand (no height animation).
  const collapseTimeout: 'auto' | 0 =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : 'auto';

  const confirmDelete = async () => {
    const entry = pendingDelete;
    if (!entry || isDeleting) {
      return;
    }
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await deleteScaleRecord(entry.postRecordId);
      setExpandedPostId((current) => (current === entry.postRecordId ? null : current));
      setPendingDelete(null);
      await loadHistory();
    } catch (error) {
      setDeleteError(describeFriendlyError(error, '删除历史评价记录'));
    } finally {
      setIsDeleting(false);
    }
  };

  if (loadError) {
    return (
      <section className={styles.panel} aria-label="历史评价记录">
        <h2 className={styles.panelTitle}>历史记录</h2>
        <Alert severity="warning">{loadError}</Alert>
        <div className={styles.actionsRow}>
          <Button variant="outlined" onClick={() => void loadHistory()}>
            重试加载
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.panel} aria-label="历史评价记录">
      <div className={styles.historyToolbar}>
        <h2 className={styles.panelTitle}>历史记录</h2>
        <div className={styles.historyToolbarControls}>
          <input
            className={`${styles.textInput} ${styles.historySearch}`}
            value={subjectQueryInput}
            onChange={(event) => updateSubjectQueryInput(event.currentTarget.value)}
            placeholder="按被试 ID 过滤"
            aria-label="按被试 ID 过滤"
            autoComplete="off"
          />
          <Button
            variant="outlined"
            disabled={isLoading}
            className={isLoading ? styles.isBusy : undefined}
            onClick={() => void loadHistory()}
          >
            刷新
          </Button>
        </div>
      </div>

      <p className={styles.panelHint}>
        批量导出包含当前账号所有被试、所有 Session
        的完整正式评价，保留每次补测，排除硬件联调。搜索仅筛选当前列表。
      </p>

      {deleteError ? (
        <Alert severity="warning" onClose={() => setDeleteError(null)}>
          {deleteError}
        </Alert>
      ) : null}

      {entries === null ? (
        <p className={`${styles.panelHint} ${styles.loadingHint}`}>
          {isLoading ? '正在加载历史评价…' : ''}
        </p>
      ) : filteredEntries.length === 0 ? (
        <div className={styles.emptyState} role="status">
          {entries.length === 0 ? (
            <>
              <strong>还没有完成的评价</strong>
              <span>完成一次效果评价后，可在这里回看各时点的评分。</span>
            </>
          ) : (
            '没有匹配该被试 ID 的评价记录。'
          )}
        </div>
      ) : (
        <div className={styles.historyGroups}>
          {groups.map((group) => (
            <div key={group.subjectId || '__unbound__'} className={styles.historyGroup}>
              <div className={styles.historyGroupHead}>
                <span>被试 {group.subjectId || '未绑定'}</span>
                <span className={styles.historyGroupCount}>{group.entries.length} 次评价</span>
              </div>

              <div className={styles.historyRows}>
                {group.entries.map((entry) => (
                  <HistoryRow
                    key={entry.postRecordId}
                    collapseTimeout={collapseTimeout}
                    entry={entry}
                    isDeleting={isDeleting}
                    isExpanded={expandedPostId === entry.postRecordId}
                    onDeleteRequest={requestDelete}
                    onToggle={toggleRow}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={pendingDelete !== null}
        onClose={() => {
          if (!isDeleting) {
            setPendingDelete(null);
          }
        }}
        aria-labelledby="history-delete-title"
      >
        <DialogTitle id="history-delete-title">删除这条历史评价?</DialogTitle>
        <DialogContent>
          <DialogContentText>将删除该次评价各时点的量表记录，删除后无法恢复。</DialogContentText>
          {isDeleteTargetOfActiveRun ? (
            <DialogContentText>
              注意：该记录属于正在进行的效果评价运行
              {activeRun?.subjectId.trim() ? `（被试 ${activeRun.subjectId.trim()}）` : ''}
              ，删除后将无法查看本次运行的量表结果。
            </DialogContentText>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingDelete(null)} disabled={isDeleting}>
            取消
          </Button>
          <Button color="error" disabled={isDeleting} onClick={() => void confirmDelete()}>
            删除
          </Button>
        </DialogActions>
      </Dialog>
    </section>
  );
}
