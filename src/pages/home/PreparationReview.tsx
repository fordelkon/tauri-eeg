import type { ExperimentDestination, PreparationReadiness } from '../../experiment/preparation';
import type { ExperimentPreferences } from '../../experiment/settings';
import type { TriggerStatus } from '../../experiment/api';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import {
  EFFECT_EMOTION_OPTIONS,
  EFFECT_METHOD_OPTIONS,
  formatConditionDuration,
} from './effectEvaluationFlow';
import type { ParadigmSessionKind } from '../../paradigm/types';
import { sessionKindShortLabels } from '../../paradigm/paradigmSessionKinds';
import styles from './ExperimentSettings.module.css';
import guide from './ExperimentPreparation.module.css';
import { steps } from './experimentPreparationSteps';
import { sessionLabel } from '../../experiment/archiveView';
type Props = {
  destinationLabel: string;
  destination: ExperimentDestination;
  paradigmKind: ParadigmSessionKind;
  effectDraft: EffectPreparationDraft;
  formal: boolean;
  status: TriggerStatus;
  preferences: ExperimentPreferences;
  busy: boolean;
  readiness: PreparationReadiness;
  goToStep: (step: number) => void;
};
export default function PreparationReview({
  destinationLabel,
  destination,
  paradigmKind,
  effectDraft,
  formal: formalModeSelected,
  status,
  preferences,
  busy,
  readiness,
  goToStep,
}: Props) {
  const formal = !__EXPERIMENT_DEV__ || formalModeSelected;
  const music =
    destination === 'effect' &&
    effectDraft.condition === 'regulation' &&
    effectDraft.method === 'music';
  return (
    <>
      <p className={guide.introduction}>
        即将进入的是 <strong>{destinationLabel}</strong>
        。请核对，避免把个人校准当作效果评价。
      </p>
      <dl className={guide.review}>
        <div>
          <dt>被试 ID</dt>
          <dd>{effectDraft.subjectId.trim() || '尚未填写'}</dd>
        </div>
        {formal && destination === 'effect' && (
          <div>
            <dt>Session</dt>
            <dd>{sessionLabel(effectDraft.session ?? 1)}</dd>
          </div>
        )}
        {destination === 'effect' && (
          <>
            <div>
              <dt>目标与条件</dt>
              <dd>
                {
                  EFFECT_EMOTION_OPTIONS.find((option) => option.value === effectDraft.emotion)
                    ?.label
                }{' '}
                ·{' '}
                {effectDraft.condition === 'natural_recovery'
                  ? '自然恢复'
                  : EFFECT_METHOD_OPTIONS.find(({ value }) => value === effectDraft.method)?.label}
              </dd>
            </div>
            <div>
              <dt>测量方案</dt>
              <dd>
                目标情绪评分 · {effectDraft.options ? '每轮' : ''}三次各 1 题 ·{' '}
                {formatConditionDuration(effectDraft.durationMinutes)}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>实验流程</dt>
          <dd>
            {destination === 'paradigm' ? sessionKindShortLabels[paradigmKind] : destinationLabel}
          </dd>
        </div>
        <div>
          <dt>运行模式</dt>
          <dd>
            {effectDraft.hardwareTest
              ? '空载联调 · 发送 Trigger · 排除统计'
              : formal
                ? '正式实验 · 发送 Trigger'
                : '排练 · 不发送流程标记'}
          </dd>
        </div>
        <div>
          <dt>触发盒</dt>
          <dd>
            {status.connected
              ? `已连接 · ${status.portName}${status.tested ? ' · 测试通过' : ' · 未测试'}`
              : formal
                ? '尚未连接'
                : '排练无需连接'}
          </dd>
        </div>
        <div>
          <dt>
            {destination === 'effect' && effectDraft.options
              ? '素材计划'
              : music
                ? '诱发视频库'
                : '视频素材'}
          </dt>
          <dd>
            {readiness.steps.materials === 'ready' ? '已验证' : '需要验证'}
            {music &&
              !effectDraft.options &&
              (effectDraft.musicId ? ' · 已预选音乐' : ' · 诱发后选曲')}
          </dd>
        </div>
        <div>
          <dt>BDF 保存{formal && (preferences.remoteRecording ? ' · 异机' : ' · 本机')}</dt>
          <dd>
            {formal
              ? readiness.steps.recording === 'ready'
                ? `操作者已确认 · ${preferences.expectedRecordingName || '未填写记录名'}`
                : '尚未确认'
              : '排练无需保存'}
          </dd>
        </div>
      </dl>
      {!readiness.canEnter && (
        <div className={guide.blockers} role="status">
          <strong>还需要完成</strong>
          <ul>
            {readiness.blockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <div className={guide.revisit}>
            {steps.map((item, index) =>
              item.id !== 'review' && readiness.steps[item.id] === 'pending' ? (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  className={styles.ghostButton}
                  onClick={() => {
                    goToStep(index);
                    document.getElementById('preparation-title')?.focus();
                  }}
                >
                  {item.id === 'plan' ? '返回第一步填写被试 ID' : `前往${item.title}`}
                </button>
              ) : null,
            )}
          </div>
        </div>
      )}
      <p className={styles.muted}>
        {destination === 'paradigm'
          ? '进入后核对素材并开始，才创建实验记录。'
          : music
            ? '本轮流程为诱发前评分 → 诱发视频 → 诱发后评分 → 音乐调控 → 调控后评分。'
            : '进入后请将界面交给参与者，先填写观看视频前的感受。'}
      </p>
    </>
  );
}
