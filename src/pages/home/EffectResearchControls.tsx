import settings from './ExperimentSettings.module.css';
import { useId, useState } from 'react';
import {
  EFFECT_CONDITION_OPTIONS,
  EFFECT_EMOTION_OPTIONS,
  EFFECT_METHOD_OPTIONS,
  DEFAULT_REST_MINUTES,
  DEFAULT_REGULATION_MINUTES,
  DEFAULT_MUSIC_MINUTES,
  formatConditionDuration,
} from './effectEvaluationFlow';
import type { EffectPreparationDraft } from './effectPreparationHandoff';
import { MAX_SEQUENCE_ROUNDS, MAX_INDUCTION_CLIPS, MAX_REGULATION_CLIPS } from './effectSequence';
import sequence from './PreparationSequence.module.css';
import form from './EffectEvaluation.module.css';
import styles from './EffectSetupDisclosure.module.css';

type Props = {
  state: EffectPreparationDraft;
  onChange: (patch: Partial<EffectPreparationDraft>) => void;
  disabled: boolean;
};

function OptionGroup<T extends string>({
  label,
  options,
  selectedValue,
  onSelect,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  selectedValue: T;
  onSelect: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className={styles.optionGroup}>
      <legend>{label}</legend>
      <div className={styles.options}>
        {options.map((option) => (
          <label key={option.value} className={styles.option}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={selectedValue === option.value}
              onChange={() => onSelect(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function EffectResearchControls({ state, onChange, disabled }: Props) {
  const { options } = state;
  const [initiallyOpen] = useState(Boolean(options));
  const singleMusic = !options && state.condition === 'regulation' && state.method === 'music';
  function changePlan(patch: Partial<EffectPreparationDraft>) {
    const next = { ...state, ...patch };
    if (state.durationChosen && state.durationMinutes >= 1) return onChange(patch);
    const minutes =
      next.options || next.condition === 'natural_recovery'
        ? DEFAULT_REST_MINUTES
        : next.method === 'music'
          ? DEFAULT_MUSIC_MINUTES
          : DEFAULT_REGULATION_MINUTES;
    onChange({ ...patch, durationMinutes: minutes, durationChosen: false });
  }
  const conditionLabel =
    state.condition === 'natural_recovery'
      ? '自然恢复'
      : EFFECT_METHOD_OPTIONS.find(({ value }) => value === state.method)?.label;
  return (
    <fieldset className={styles.fields} disabled={disabled} aria-label="本次效果评价">
      <details className={styles.disclosure} open={initiallyOpen || undefined}>
        <summary>
          研究者配置
          <span>
            {EFFECT_EMOTION_OPTIONS.find((option) => option.value === state.emotion)?.label} ·{' '}
            {conditionLabel} · {options && `${options.rounds} 轮 × `}
            {formatConditionDuration(state.durationMinutes)}
          </span>
        </summary>
        <div className={styles.content}>
          <p className={form.noteCallout}>
            诱发前、诱发后和条件结束后各答一题。三次围绕同一目标情绪换用不同问法，均评 1–7
            分，分差用于探索性比较。
          </p>
          <OptionGroup
            label="播放方案"
            options={[
              { value: 'single', label: '单轮（现行方案）' },
              { value: 'sequence', label: '多轮 / 多素材' },
            ]}
            selectedValue={options ? 'sequence' : 'single'}
            onSelect={(value) =>
              changePlan({
                options:
                  value === 'sequence'
                    ? { rounds: 2, inductionCount: 1, regulationCount: 2 }
                    : undefined,
              })
            }
          />
          {options && (
            <div className={sequence.fields}>
              <Count
                label="实验轮数"
                value={options.rounds}
                max={MAX_SEQUENCE_ROUNDS}
                set={(rounds) => onChange({ options: { ...options, rounds } })}
              />
              <Count
                label="每轮诱发视频数"
                value={options.inductionCount}
                max={MAX_INDUCTION_CLIPS}
                set={(inductionCount) => onChange({ options: { ...options, inductionCount } })}
              />
              {state.condition === 'regulation' && (
                <Count
                  label="每轮调控素材数"
                  value={options.regulationCount}
                  max={MAX_REGULATION_CLIPS}
                  set={(regulationCount) => onChange({ options: { ...options, regulationCount } })}
                />
              )}
            </div>
          )}
          <label className={form.fieldLabel}>
            <span className={form.fieldLabelText}>
              {singleMusic ? '条件时长' : '条件时长（分钟）'}
            </span>
            <select
              value={state.durationMinutes}
              onChange={(event) =>
                onChange({
                  durationMinutes: Number(event.currentTarget.value),
                  durationChosen: true,
                })
              }
            >
              {singleMusic && <option value={DEFAULT_MUSIC_MINUTES}>30 秒</option>}
              {[1, 3, 5, 10, 15, 30].map((minutes) => (
                <option key={minutes} value={minutes}>
                  {singleMusic ? formatConditionDuration(minutes) : minutes}
                </option>
              ))}
            </select>
          </label>
          {!options && state.durationMinutes >= 1 && (
            <label className={settings.check}>
              <input
                type="checkbox"
                checked={!!state.durationChosen}
                onChange={(e) => onChange({ durationChosen: e.currentTarget.checked })}
              />{' '}
              切换条件时沿用当前时长
            </label>
          )}
          <OptionGroup
            label="目标情绪"
            options={EFFECT_EMOTION_OPTIONS}
            selectedValue={state.emotion}
            onSelect={(value) => onChange({ emotion: value })}
          />
          <div className={form.setupSection}>
            <OptionGroup
              label="实验条件"
              options={EFFECT_CONDITION_OPTIONS}
              selectedValue={state.condition}
              onSelect={(value) => {
                if (value !== state.condition) changePlan({ condition: value });
              }}
            />
            {state.condition === 'regulation' ? (
              <OptionGroup
                label="调控手段"
                options={EFFECT_METHOD_OPTIONS}
                selectedValue={state.method}
                onSelect={(value) => changePlan({ method: value })}
              />
            ) : (
              <p className={form.noteCallout} role="note">
                自然恢复条件下，参与者在规定时间内静息。
              </p>
            )}
            <p className={form.noteCallout}>
              {options &&
                '各轮随机抽取不重复的素材，完整播放诱发视频。每轮分别填写三次自评，正式实验每轮保存一份 BDF。'}
              {options &&
                state.condition === 'regulation' &&
                `每轮调控 ${options.regulationCount} 段，每段 ${Number(((state.durationMinutes * 60) / options.regulationCount).toFixed(3))} 秒，不循环。`}
              {!options &&
                state.condition === 'regulation' &&
                (state.method === 'video'
                  ? '从平静库随机抽取一段视频，本轮循环播放同一段。'
                  : '诱发后评分完成后，可现场生成音乐或选择已有曲目。播放开始后计时，曲目较短时循环播放。')}
              比较不同条件时，请将自然恢复和调控时长设为一致。
            </p>
          </div>
        </div>
      </details>
    </fieldset>
  );
}

function Count({
  label,
  value,
  max,
  set,
}: {
  label: string;
  value: number;
  max: number;
  set: (value: number) => void;
}) {
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => set(Number(event.currentTarget.value))}
      >
        {Array.from({ length: max }, (_, i) => (
          <option key={i + 1}>{i + 1}</option>
        ))}
      </select>
    </label>
  );
}
