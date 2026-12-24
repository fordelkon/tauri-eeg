import type { ExperimentMode } from '../../experiment/api';
import type { ExperimentDestination } from '../../experiment/preparation';
import { sessionKinds, sessionKindShortLabels } from '../../paradigm/paradigmSessionKinds';
import type { ParadigmSessionKind } from '../../paradigm/types';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import { EffectResearchControls } from './EffectResearchControls';
import { PreparationSession } from './PreparationSession';
import guide from './ExperimentPreparation.module.css';
import styles from './ExperimentSettings.module.css';

type Props = {
  account: string;
  destination: ExperimentDestination;
  onDestination: (d: ExperimentDestination) => void;
  paradigmKind: ParadigmSessionKind;
  onKind: (kind: ParadigmSessionKind) => void;
  effectDraft: EffectPreparationDraft;
  updateEffectDraft: (patch: Partial<EffectPreparationDraft>) => void;
  locked: boolean;
  mode: ExperimentMode;
  onMode: (mode: ExperimentMode) => void;
};
export default function PreparationPlan({
  account,
  destination,
  onDestination,
  paradigmKind,
  onKind,
  effectDraft,
  updateEffectDraft,
  locked,
  mode,
  onMode,
}: Props) {
  const subject = effectDraft.subjectId.trim();
  const numericId = (id: string) =>
    /^sub-\d+$/.test(id) ? id.slice(4).replace(/^0+(?=\d)/, '') : null;
  const similar =
    subject !== account && numericId(account) !== null && numericId(subject) === numericId(account);
  return (
    <>
      <div className={guide.choices} role="group" aria-label="实验流程">
        <button
          type="button"
          aria-pressed={destination === 'effect'}
          disabled={locked}
          className={guide.choice}
          onClick={() => onDestination('effect')}
        >
          <strong>效果评价</strong>
          <span>诱发前评分 → 观看视频 → 诱发后评分 → 调控或自然恢复 → 再次评分</span>
        </button>
        <button
          type="button"
          aria-pressed={destination === 'paradigm'}
          disabled={locked}
          className={guide.choice}
          onClick={() => onDestination('paradigm')}
        >
          <strong>逐试次范式</strong>
          <span>个人校准或独立诱发：静息 → 提示 → 视频 → SAM</span>
        </button>
      </div>
      <div className={guide.planIdentity}>
        <label className={guide.modeField}>
          被试 ID
          <input
            aria-label="被试 ID"
            autoComplete="off"
            placeholder="例如 sub-001"
            value={effectDraft.subjectId}
            disabled={locked}
            onChange={(event) => updateEffectDraft({ subjectId: event.currentTarget.value })}
          />
        </label>
        {destination === 'effect' && mode === 'formal' && (
          <label className={guide.modeField}>
            数据用途
            <select
              aria-label="数据用途"
              disabled={locked}
              value={effectDraft.hardwareTest ? 'test' : 'study'}
              onChange={(e) =>
                updateEffectDraft({ hardwareTest: e.currentTarget.value === 'test' })
              }
            >
              <option value="study">正式采集</option>
              <option value="test">空载联调 · 排除统计</option>
            </select>
          </label>
        )}
        {subject && account && subject !== account && (
          <p className={similar ? styles.environmentNotice : styles.muted} role="status">
            登录账号 {account} · 被试 {subject}。
            {similar ? '前导零不同，会分别保存。请核对编号。' : '数据按账号和被试分层保存。'}
            {similar && (
              <button
                type="button"
                className={styles.ghostButton}
                disabled={locked}
                onClick={() => updateEffectDraft({ subjectId: account })}
              >
                使用账号编号 {account}
              </button>
            )}
          </p>
        )}
      </div>
      {destination === 'paradigm' && (
        <label className={guide.modeField}>
          范式类型
          <select
            aria-label="范式类型"
            value={paradigmKind}
            disabled={locked}
            onChange={(event) => {
              const kind = sessionKinds.find((item) => item === event.target.value);
              if (kind) onKind(kind);
            }}
          >
            {sessionKinds.map((kind) => (
              <option key={kind} value={kind}>
                {sessionKindShortLabels[kind]}
              </option>
            ))}
          </select>
        </label>
      )}
      {destination === 'effect' && (
        <EffectResearchControls
          state={effectDraft}
          disabled={locked}
          onChange={updateEffectDraft}
        />
      )}
      {destination === 'effect' && mode === 'formal' && (
        <PreparationSession draft={effectDraft} locked={locked} onChange={updateEffectDraft} />
      )}
      {__EXPERIMENT_DEV__ && (
        <label className={guide.modeField}>
          模式
          <select
            aria-label="模式"
            disabled={locked}
            value={mode}
            onChange={(event) => onMode(event.target.value === 'formal' ? 'formal' : 'rehearsal')}
          >
            <option value="rehearsal">排练 · 不发送硬件 Trigger</option>
            <option value="formal">正式实验 · 发送 Trigger</option>
          </select>
        </label>
      )}
      <p className={styles.muted}>
        {effectDraft.hardwareTest
          ? '空载联调会发送真实触发。保留 BDF、评分和单次报告，从历史统计和批量评分中排除。'
          : !__EXPERIMENT_DEV__ || mode === 'formal'
            ? '将实际发送事件到 BioSemi，开始前需要连接触发盒并确认 BDF 保存。'
            : '用于熟悉操作。保存实验日志和量表，不发送流程 Trigger。'}
      </p>
    </>
  );
}
