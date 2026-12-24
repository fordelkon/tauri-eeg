import { useNavigate } from 'react-router-dom';
import { sessionLabel } from '../../experiment/archiveView';
import { useArchiveBusy } from '../../experiment/archiveJobs';
import type { useEffectEvaluationFlow } from './useEffectEvaluationFlow';
import styles from './EffectEvaluation.module.css';

type Props = {
  flow: ReturnType<typeof useEffectEvaluationFlow>;
  disabled: boolean;
};

export default function ContinueEvaluation({ flow, disabled }: Props) {
  const navigate = useNavigate();
  const busy = useArchiveBusy() || disabled || flow.continuing;
  if (!flow.continueSubject) return null;
  const formal = flow.state.runMode === 'formal';
  const proceed = async (newVisit: boolean) => {
    if (await flow.continueSubject?.(newVisit)) navigate('/experiment-settings');
  };
  return (
    <>
      {formal && (
        <p className={styles.panelHint}>
          {flow.state.subjectId} · {sessionLabel(flow.state.session ?? 1)}
          　同次访视内切换条件或补测，请保留当前 Session。整组完成后可在「实验设置 → 实验归档」生成
          Session 汇总。
        </p>
      )}
      <button
        type="button"
        className={styles.secondaryAction}
        disabled={busy}
        onClick={() => void proceed(false)}
      >
        同一被试下一条件
      </button>
      {formal && (
        <button
          type="button"
          disabled={busy}
          className={styles.secondaryAction}
          title="保留被试，新建访视并重新确认 BDF"
          onClick={() => void proceed(true)}
        >
          同一被试下一 Session
        </button>
      )}
    </>
  );
}
