import type { EffectPreparationDraft } from './effectPreparationHandoff';
import type { EffectSequenceClip } from './effectSequence';
import type { usePreparationSequence } from './usePreparationSequence';
import { useConfirmDialog } from '../../ui/useConfirmDialog';
import buttons from './ExperimentSettings.module.css';
import styles from './PreparationSequence.module.css';

type Props = {
  draft: EffectPreparationDraft;
  schedule: ReturnType<typeof usePreparationSequence>;
  step: number;
  locked: boolean;
  formal: boolean;
  onRedraw: () => void;
  onEnd: () => void;
  goToStep: (step: number) => void;
};

function ClipList({
  label,
  clips,
  titles,
}: {
  label: string;
  clips: EffectSequenceClip[];
  titles?: ReadonlyMap<string, string>;
}) {
  return (
    <div className={styles.clips}>
      <span>{label}</span>
      <ol>
        {clips.map(({ path, mediaId }) => (
          <li key={path} title={path}>
            {titles?.get(path) && <span className={styles.trackTitle}>{titles.get(path)}</span>}
            {path.split(/[\\/]/).pop() || mediaId}
          </li>
        ))}
      </ol>
    </div>
  );
}

export default function PreparationSequence({
  draft,
  schedule,
  step,
  locked,
  formal,
  onRedraw,
  onEnd,
  goToStep,
}: Props) {
  const { confirm, confirmDialogElement } = useConfirmDialog();
  const { options } = draft;
  if (!options) return null;
  const continuing = draft.sequence && draft.sequence.round > 1;
  const end = continuing && (
    <div className={styles.actions}>
      <button
        type="button"
        disabled={locked}
        className={buttons.ghostButton}
        onClick={async () => {
          if (
            await confirm({
              title: '结束剩余计划？',
              description: '已完成的实验和文件会保留。未开始的轮次及本轮录制确认将作废。',
              confirmText: '结束剩余计划',
              destructive: true,
            })
          )
            onEnd();
        }}
      >
        结束剩余计划
      </button>
      {confirmDialogElement}
    </div>
  );
  if (!step)
    return (
      continuing && (
        <div className={styles.sequence}>
          <strong>
            第 {draft.sequence?.round} / {options.rounds} 轮 · 已沿用首轮配置
          </strong>
          <p>如需更换被试或实验条件，请先结束剩余计划。</p>
          {end}
        </div>
      )
    );
  const { plan, checking, error } = schedule;
  const compact = step === 1 || step === 3;
  // The review step already shows each blocker with a link to its owner.
  if (step === 4 && !plan) return end ?? null;
  if (!plan) {
    return (
      <div className={styles.sequence}>
        <strong role="status">
          {error || (checking ? '正在检查素材数量和实际时长…' : '请先验证素材库，再生成本次计划。')}
        </strong>
        {!checking && (
          <div className={styles.actions}>
            {compact && (
              <button
                type="button"
                className={buttons.ghostButton}
                disabled={locked}
                onClick={() => goToStep(2)}
              >
                前往准备素材
              </button>
            )}
            {error && (
              <button
                type="button"
                className={buttons.ghostButton}
                disabled={locked}
                onClick={onRedraw}
              >
                重新检查
              </button>
            )}
            {!continuing && error && (
              <button
                type="button"
                className={buttons.ghostButton}
                disabled={locked}
                onClick={() => goToStep(0)}
              >
                调整研究者配置
              </button>
            )}
          </div>
        )}
        {end}
      </div>
    );
  }
  const seconds = Number(((draft.durationMinutes * 60) / options.regulationCount).toFixed(3));
  const isMusic = draft.method === 'music';
  return (
    <section className={styles.sequence} aria-label="本次素材计划">
      <div className={styles.heading}>
        <strong role="status">
          第 {plan.round} / {plan.rounds.length} 轮 · 素材已核对
        </strong>
        {!compact && plan.round === 1 && (
          <button
            type="button"
            className={buttons.ghostButton}
            disabled={locked}
            onClick={onRedraw}
          >
            换一组
          </button>
        )}
      </div>
      {compact ? (
        formal && <p>本轮请单独保存新的 BDF。开始下一轮前需重新确认。</p>
      ) : (
        <>
          <p>
            每轮完整播放 {options.inductionCount} 段诱发视频，随后填写自评。
            {draft.condition === 'natural_recovery'
              ? `自然恢复 ${draft.durationMinutes} 分钟。`
              : `调控共 ${draft.durationMinutes} 分钟，${options.regulationCount} 段 × ${seconds} 秒，不循环。`}
            {formal && plan.round === 1 && '换一组后需重新准备 BDF 路径。'}
          </p>
          <ol className={styles.rounds}>
            {plan.rounds.map((round, index) => (
              <li key={index} aria-current={index + 1 === plan.round ? 'step' : undefined}>
                <strong>
                  第 {index + 1} 轮{index + 1 < plan.round ? ' · 已完成' : ''}
                </strong>
                <ClipList label="诱发视频" clips={round.induction} />
                {!!round.regulation.length && (
                  <ClipList
                    label={isMusic ? '音乐调控' : '视频调控'}
                    clips={round.regulation}
                    titles={schedule.titles}
                  />
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {end}
    </section>
  );
}
