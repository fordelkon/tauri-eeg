import { useState } from 'react';
import { MusicGenerator } from './MusicGenerator';
import { generationDurationOptions } from './musicRegulationOptions';
import type { SequenceOptions } from './effectSequencePlanner';
import styles from './ExperimentSettings.module.css';

type Props = {
  options: SequenceOptions;
  minutes: number;
  disabled: boolean;
  hasPlan: boolean;
  recheck: () => void;
};

export function PreparationMusic({ options, minutes, disabled, hasPlan, recheck }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [generated, setGenerated] = useState(0);
  const minimum = Math.ceil((minutes * 60) / options.regulationCount);
  const count = options.rounds * options.regulationCount;
  if (minimum > Math.max(...generationDurationOptions))
    return (
      <p className={styles.muted}>
        每首至少需要 {minimum}{' '}
        秒，超过可生成的最长时长。请使用足够长的已有曲目，或调整每轮时长和段数。
      </p>
    );

  return (
    <>
      {!open && (
        <button
          type="button"
          className={styles.ghostButton}
          disabled={disabled}
          onClick={() => {
            setGenerated(0);
            setOpen(true);
          }}
        >
          生成调控音乐
        </button>
      )}
      {open && (
        <section aria-labelledby="generate-tracks">
          <h3 id="generate-tracks">生成调控音乐</h3>
          <p>
            本组需要 {count} 首不同曲目，每首至少 {minimum}{' '}
            秒。新曲会加入当前账号的曲库，重新检查时随机抽取。
          </p>
          {hasPlan && <p>重新抽取会撤销原计划的录制确认。点击「关闭」可保留原计划。</p>}
          <div data-music-generator>
            <MusicGenerator
              embedded
              disabled={disabled}
              minimumSeconds={minimum}
              onGeneratingChange={setBusy}
              onGenerated={() => setGenerated((n) => n + 1)}
            />
          </div>
          {generated > 0 && <p role="status">本次已生成 {generated} 首。</p>}
          <div className={styles.row}>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              关闭
            </button>
            <button
              type="button"
              disabled={busy || !generated || disabled}
              onClick={() => {
                setOpen(false);
                recheck();
              }}
            >
              {hasPlan ? '完成并重新抽取' : '完成并重新检查'}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
