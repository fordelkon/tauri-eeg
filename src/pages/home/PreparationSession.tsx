import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { type ExperimentRun, listRuns } from '../../experiment/api';
import {
  nextSession,
  sessionLabel,
  sessionMatrix,
  subjectSessions,
} from '../../experiment/archiveView';
import { isTauriAvailable } from '../../ui/tauriEnvironment';
import { formatConditionDuration } from './effectEvaluationFlow/constants';
import { sessionChoice, type SessionCondition } from './sessionChoice';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import styles from './PreparationSession.module.css';

type Props = {
  draft: EffectPreparationDraft;
  locked: boolean;
  onChange: (patch: Partial<EffectPreparationDraft>) => void;
};

const conditions = [
  ['baseline', '自然恢复'],
  ['video', '视频调控'],
  ['music', '音乐调控'],
] as const;

export function PreparationSession(props: Props) {
  const { currentUser } = useAuth();
  if (!props.draft.subjectId.trim()) {
    return <p className={styles.hint}>填写被试 ID 后可选择 Session，查看三种情绪的测量进度。</p>;
  }
  if (!currentUser?.id || !isTauriAvailable()) {
    return <p className={styles.hint}>请登录桌面端查看访视记录。</p>;
  }
  return <SessionPanel key={currentUser.id} userId={currentUser.id} {...props} />;
}

function SessionPanel({ draft, locked, onChange, userId }: Props & { userId: string }) {
  const [runs, setRuns] = useState<ExperimentRun[] | 'loading' | 'error'>('loading');
  const [request, setRequest] = useState(0);
  const [invalid, setInvalid] = useState<string | null>(null);
  const session = draft.session ?? 1;
  const subjectId = draft.subjectId.trim();
  const hardwareTest = !!draft.hardwareTest;
  const emotion = draft.emotion;
  const selected = draft.condition === 'natural_recovery' ? 'baseline' : draft.method;
  const multi = !!(draft.options || draft.sequence);
  const [adjusted, setAdjusted] = useState<string>();

  // One snapshot per account, with explicit refresh. Changing the subject,
  // emotion or condition never needs another database round trip.
  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => (active ? listRuns(userId) : []))
      .then((items) => {
        if (active) setRuns(Array.isArray(items) ? items : 'error');
      })
      .catch(() => {
        if (active) setRuns('error');
      });
    return () => {
      active = false;
    };
  }, [userId, request]);

  const visits = useMemo(
    () => (Array.isArray(runs) ? subjectSessions(runs, userId, subjectId) : []),
    [runs, userId, subjectId],
  );
  const next = useMemo(
    () => (Array.isArray(runs) ? nextSession(runs, userId, subjectId, session) : null),
    [runs, userId, subjectId, session],
  );
  const progress = useMemo(
    () =>
      Array.isArray(runs)
        ? sessionMatrix(runs, { userId, subjectId, session, hardwareTest })
        : null,
    [runs, userId, subjectId, session, hardwareTest],
  );
  const currentEmotion = progress?.rows.find((row) => row.value === emotion);
  const selectedLabel = conditions.find(([key]) => key === selected)?.[1];
  const change = (value: number) => {
    setInvalid(null);
    if (value !== session) {
      setAdjusted(undefined);
      onChange({ session: value });
    }
  };
  const choose = (target: EffectPreparationDraft['emotion'], key: SessionCondition) => {
    if (locked || invalid !== null) return;
    const patch = sessionChoice(draft, target, key);
    if (!patch) return;
    setAdjusted(patch.durationMinutes !== draft.durationMinutes ? target + key : undefined);
    onChange(patch);
  };
  return (
    <section className={styles.session} aria-label="Session 访视">
      <header>
        <strong>Session · 访视</strong>
        <span>
          {sessionLabel(session)} · {hardwareTest ? '空载联调' : '正式采集'}
        </span>
        <button
          type="button"
          className={styles.refresh}
          disabled={locked || runs === 'loading'}
          onClick={() => {
            setRuns('loading');
            setRequest((n) => n + 1);
          }}
        >
          {runs === 'error' ? '重试读取' : '刷新进度'}
        </button>
      </header>
      <div className={styles.controls}>
        <label>
          访视编号
          <input
            type="number"
            min={1}
            max={999}
            step={1}
            inputMode="numeric"
            disabled={locked}
            aria-invalid={invalid !== null}
            value={invalid ?? session}
            onBlur={() => setInvalid(null)}
            onChange={(event) => {
              const { value, valueAsNumber } = event.currentTarget;
              if (!Number.isInteger(valueAsNumber) || valueAsNumber < 1 || valueAsNumber > 999) {
                setInvalid(value);
                return;
              }
              change(valueAsNumber);
            }}
          />
        </label>
        {visits.length > 0 && (
          <label>
            历史访视
            <select
              disabled={locked}
              value={visits.includes(session) ? session : ''}
              onChange={(event) => change(Number(event.currentTarget.value))}
            >
              <option disabled value="">
                选择已有访视
              </option>
              {visits.map((id) => (
                <option key={id} value={id}>
                  {sessionLabel(id)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className={styles.create}
          disabled={locked || next === null}
          onClick={() => next !== null && change(next)}
        >
          {next === null && Array.isArray(runs) ? '已达编号上限' : '新建下一访视'}
          {next !== null && ` · ${sessionLabel(next)}`}
        </button>
      </div>
      {invalid !== null && (
        <p className={styles.warning} role="alert">
          请输入 1–999 的整数，否则恢复为 {sessionLabel(session)}。
        </p>
      )}
      <div aria-live="polite">
        {runs === 'loading' && <p className={styles.hint}>正在读取访视记录…</p>}
        {runs === 'error' && (
          <p className={styles.warning}>无法读取记录，请重试或手动核对访视编号。</p>
        )}
        {progress && currentEmotion && (
          <table className={styles.progress} aria-label={`${sessionLabel(session)} 条件进度`}>
            <caption>
              <strong>本次访视已完成 {progress.completed}/9 项</strong>
              <span>
                {currentEmotion.label} {currentEmotion.completed}/3 项
              </span>
            </caption>
            <thead>
              <tr>
                <th scope="col">情绪</th>
                {conditions.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {progress.rows.map(({ value, label, counts }) => (
                <tr key={value} data-current={value === emotion}>
                  <th scope="row" title={label}>
                    {value === 'depression' ? '悲伤' : label}
                  </th>
                  {conditions.map(([key, condition]) => {
                    const { completed, linked } = counts[key];
                    const current = value === emotion && key === selected;
                    const state = !completed
                      ? 'missing'
                      : completed > 1
                        ? 'duplicate'
                        : !linked
                          ? 'pending'
                          : 'linked';
                    const summary = !completed
                      ? '缺测'
                      : completed > 1
                        ? `重复 · 共 ${completed} 次`
                        : '已完成';
                    const files = linked ? `已关联 ${linked}/${completed}` : '未关联';
                    const content = (
                      <>
                        <span>{summary}</span>
                        {completed > 0 && <small>{files}</small>}
                      </>
                    );
                    return (
                      <td key={key} aria-current={current || undefined} data-progress={state}>
                        {multi ? (
                          content
                        ) : (
                          <button
                            type="button"
                            className={styles.cell}
                            aria-label={`${label} · ${condition} · ${summary}${completed ? ' · ' + files + ' · 补测' : ''}`}
                            aria-pressed={current}
                            disabled={locked || invalid !== null}
                            onClick={() => choose(value, key)}
                          >
                            {content}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {currentEmotion && (
        <div role="status" className={styles.selection}>
          <strong>
            当前选择 · {currentEmotion.label} · {selectedLabel} ·{' '}
            {formatConditionDuration(draft.durationMinutes)}
          </strong>
          {!multi && currentEmotion.counts[selected].completed > 0 && (
            <span>补测 · 保留原记录</span>
          )}
          {!multi && adjusted === emotion + selected && draft.durationMinutes === 1 && (
            <span>30 秒仅适用于音乐调控，已调整为 1 分钟。</span>
          )}
        </div>
      )}
      <p className={styles.hint}>
        {multi
          ? '多轮方案请在研究者配置中切换条件。'
          : '点选格子可切换情绪和条件，沿用当前时长，不会自动开始。'}
        完整方案共 9 次，补测不重复计项。BDF 关联后仍需核验归档，未测齐也可汇总。
      </p>
    </section>
  );
}
