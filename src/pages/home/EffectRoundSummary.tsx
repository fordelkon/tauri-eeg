import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button } from '@mui/material';
import { useAuth } from '../../auth/AuthContext';
import SeriesReportButton from '../../experiment/SeriesReportButton';
import { canUseRehearsalTools } from '../../experiment/buildMode';
import { readExperimentPreferences } from '../../experiment/settings';
import {
  FLOW_STORAGE_KEY,
  serializeFlowState,
  type EffectEvaluationFlowState,
} from './effectEvaluationFlow';
import { nextEffectRound } from './effectSequence';
import styles from './EffectRoundSummary.module.css';

export function EffectRoundSummary({
  state,
  restart,
  disabled,
}: {
  state: EffectEvaluationFlowState;
  restart: () => void;
  disabled: boolean;
}) {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [writing, setWriting] = useState(false);
  const { sequence } = state;
  if (!sequence) return null;
  const next = nextEffectRound(state);
  const rehearsal = canUseRehearsalTools(state.runMode);
  const current = sequence.rounds[sequence.round - 1];
  const advance = () => {
    if (leaving || !next) return;
    if (currentUser?.id !== sequence.userId || readExperimentPreferences().mode !== state.runMode) {
      setError('账号或实验模式已变化，请返回实验设置。');
      return;
    }
    setLeaving(true);
    try {
      if (rehearsal) delete next.sequencePending;
      window.sessionStorage.setItem(FLOW_STORAGE_KEY, serializeFlowState(next));
    } catch {
      setLeaving(false);
      setError('未能保存下一轮计划，请检查当前窗口存储后重试。');
      return;
    }
    // A fresh execution owns all callbacks. Formal acquisition must first
    // reserve and confirm its own recording, even within a single series.
    if (rehearsal) restart();
    else navigate('/experiment-settings');
  };
  return (
    <section className={styles.summary} aria-label="本组实验进度">
      <div className={styles.row}>
        <h3>{next ? '轮间休息' : '本组流程已结束'}</h3>
        <span>
          第 {sequence.round} / {sequence.rounds.length} 轮
        </span>
      </div>
      <ol className={styles.progress} aria-label="轮次">
        {sequence.rounds.map((_, i) => (
          <li
            key={i}
            aria-current={i + 1 === sequence.round ? 'step' : undefined}
            data-done={i < sequence.round}
            aria-label={`第 ${i + 1} 轮`}
          />
        ))}
      </ol>
      <p>
        计划 {sequence.seriesId.slice(0, 8)} · 本轮诱发 {current.induction.length} 段 ·{' '}
        {state.condition === 'natural_recovery'
          ? '自然恢复'
          : state.method === 'music'
            ? `音乐 ${current.regulation.length} 首`
            : `视频调控 ${current.regulation.length} 段`}
      </p>
      {next && (
        <p>
          {rehearsal
            ? '休息后继续下一轮，将重新填写观看前感受。'
            : '请先在 ActiView 停止本轮保存并核对 BDF。休息后为下一轮准备新文件。'}
        </p>
      )}
      {!rehearsal && state.runId && currentUser?.id === sequence.userId && (
        <SeriesReportButton
          userId={sequence.userId}
          runId={state.runId}
          seriesId={sequence.seriesId}
          rounds={sequence.rounds.length}
          disabled={disabled || leaving}
          onBusyChange={setWriting}
        />
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {next && (
        <div>
          <Button variant="contained" disabled={leaving || disabled || writing} onClick={advance}>
            {rehearsal ? `继续第 ${sequence.round + 1} 轮` : `准备第 ${sequence.round + 1} 轮 BDF`}
          </Button>
        </div>
      )}
    </section>
  );
}
