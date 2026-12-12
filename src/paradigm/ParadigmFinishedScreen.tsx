import { ResultBdfAttachment } from '../experiment/BdfAttachment';
import { useNavigate } from 'react-router-dom';
import { PARADIGM_EMOTION_DISPLAY_ORDER, paradigmEmotionLabels, trialQualityLabels } from './types';
import type { ParadigmSessionKind, ParadigmSessionSummary } from './types';
import { paradigmSessionKindLabels } from './types';
import styles from './ParadigmSession.module.css';
import panels from './ParadigmPanels.module.css';

type ParadigmFinishedScreenProps = {
  dryRun: boolean;
  summary: ParadigmSessionSummary | null;
  summaryError: string | null;
  sessionId: string | null;
  subjectId: string;
  sessionKind: ParadigmSessionKind;
  onReturnToSetup: () => void;
};

export default function ParadigmFinishedScreen({
  dryRun: rehearsal,
  summary,
  summaryError,
  sessionId,
  subjectId,
  sessionKind,
  onReturnToSetup,
}: ParadigmFinishedScreenProps) {
  const navigate = useNavigate();
  const dryRun = __EXPERIMENT_DEV__ && rehearsal;

  // The last trial enters "finished" before the worker closes the run.
  // Keep the recording on until we have the worker's acknowledgement.
  if (summaryError) {
    return (
      <div className={styles.panel}>
        <div role="alert" className={styles.errorBanner}>
          {summaryError}
        </div>
        <div className={styles.actionRow}>
          <button type="button" className={styles.primaryButton} onClick={onReturnToSetup}>
            返回范式设置
          </button>
        </div>
      </div>
    );
  }
  if (!summary) {
    return (
      <p className={styles.sectionHint} role="status">
        正在保存实验记录，请稍候。{!dryRun && '请保持 ActiView 连续保存。'}
      </p>
    );
  }
  const accepted = summary.perClass.reduce((total, row) => total + row.accepted, 0);
  const rows = summary.perClass
    .filter(
      (row) =>
        row.accepted + row.uncertain + row.rejected + row.artifactRejected + row.interrupted > 0,
    )
    .sort(
      (a, b) =>
        PARADIGM_EMOTION_DISPLAY_ORDER.indexOf(a.emotion) -
        PARADIGM_EMOTION_DISPLAY_ORDER.indexOf(b.emotion),
    );
  return (
    <div
      className={`${styles.panel} ${panels.panel} ${styles.panelFinished}`}
      aria-label="范式 Session 训练前统计"
    >
      <header className={styles.dialogHeader}>
        <p className={panels.runIdentity}>
          {dryRun ? '排练' : '正式实验'} · {paradigmSessionKindLabels[sessionKind]} · 被试{' '}
          {subjectId} · Run ID {sessionId}
        </p>
        <h2 className={styles.dialogTitle}>试次完成 · 训练前统计</h2>
        <p className={styles.dialogDescription} role="status">
          {dryRun
            ? summary.valenceMean === null
              ? '排练完成，已保存日志。本次没有 SAM 作答，未发送硬件 Trigger。'
              : '排练完成，实验日志与 SAM 已保存，未发送硬件 Trigger。'
            : '实验记录已保存。请在 ActiView 点击 Stop，停止保存后再关联本次 BDF。'}
        </p>
      </header>

      <div className={styles.summaryMeans}>
        <span>
          接纳 {accepted} / {summary.totalTrials} 个试次
        </span>
        <span>
          愉悦度均值 {summary.valenceMean === null ? '—' : summary.valenceMean.toFixed(2)}
        </span>
        <span>
          唤醒度均值 {summary.arousalMean === null ? '—' : summary.arousalMean.toFixed(2)}
        </span>
      </div>
      <div className={panels.summaryScroll}>
        <table className={styles.summaryTable} aria-label="各情绪试次质量统计">
          <thead>
            <tr>
              <th>情绪</th>
              <th>{trialQualityLabels.accepted}</th>
              <th>{trialQualityLabels.uncertain}</th>
              <th>{trialQualityLabels.rejected}</th>
              <th>{trialQualityLabels.artifact_rejected}</th>
              <th>中断</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.emotion}>
                <th scope="row">{paradigmEmotionLabels[row.emotion]}</th>
                <td>{row.accepted}</td>
                <td>{row.uncertain}</td>
                <td>{row.rejected}</td>
                <td>{row.artifactRejected}</td>
                <td>{row.interrupted}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.sectionHint}>
        均值按已填写的 SAM 计算，含未接纳的试次。
        {dryRun && '排练中跳过的试次计入拒收，不计入均值。'}
      </p>
      {summary.warnings.length > 0 ? (
        <ul className={styles.summaryWarnings}>
          {summary.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}

      {!dryRun && sessionId && <ResultBdfAttachment runId={sessionId} />}

      <div className={styles.actionRow}>
        <button type="button" className={styles.primaryButton} onClick={onReturnToSetup}>
          返回范式设置
        </button>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => navigate('/effect-evaluation')}
        >
          前往效果评价
        </button>
      </div>
    </div>
  );
}
