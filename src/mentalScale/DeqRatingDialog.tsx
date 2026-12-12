import { DEVELOPMENT_BUILD } from '../experiment/buildMode';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  DEQ_SCALE_ID,
  deqAnchors,
  deqItems,
  hasCompleteDeqRatings,
  isDeqRating,
  type DeqAnswers,
  type DeqItemId,
} from './instruments/deq';
import { createRatingDraft } from './ratingDraft';
import type { ScalePhase } from './scaleRecordsApi';
import ScaleProgressBar from './scaleUi/ScaleProgressBar';
import DevAutoFillButton from './scaleUi/DevAutoFillButton';
import { nextUnansweredDeqItem, ratingShortcut } from './scaleUi/ratingNavigation';
import styles from './DeqRatingDialog.module.css';

type Props = {
  rehearsal: boolean;
  runId: string;
  phase: ScalePhase;
  isSubmitting: boolean;
  submitError: string | null;
  onClose: () => void;
  onComplete: (answers: DeqAnswers) => Promise<boolean>;
};

const phaseLabels = { pre_induction: '诱发前', baseline: '诱发后', post: '条件结束后' };
const draft = createRatingDraft(
  `effect-evaluation.${DEQ_SCALE_ID}.draft`,
  deqItems.map(({ id }) => id),
  isDeqRating,
);
const fillItems = deqItems.map(({ id }) => ({ id, minValue: 1, maxValue: deqAnchors.length }));

type RowProps = {
  item: (typeof deqItems)[number];
  rating?: number;
  disabled: boolean;
  onRate: (id: DeqItemId, score: number, advance: boolean) => void;
};

// Keep the other 77 radio controls untouched when one answer changes.
const RatingRow = memo(function RatingRow({ item, rating, disabled, onRate }: RowProps) {
  const { id, label } = item;
  return (
    <fieldset
      className={styles.row}
      disabled={disabled}
      onKeyDown={(event) => {
        const score = ratingShortcut(event.nativeEvent, deqAnchors.length);
        if (score === undefined || disabled) return;
        event.preventDefault();
        onRate(id, score, true);
      }}
    >
      <legend>{label}</legend>
      <div className={styles.choices}>
        {deqAnchors.map((anchor, index) => {
          const value = index + 1;
          return (
            <label key={value} className={styles.choice}>
              <input
                type="radio"
                name={id}
                value={value}
                aria-label={`${label} ${value} ${anchor}`}
                checked={rating === value}
                onChange={() => onRate(id, value, false)}
              />
              <span>
                {value}
                <small>{anchor}</small>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
});

export default function DeqRatingDialog(props: Props) {
  return <RatingForm key={JSON.stringify([props.runId, props.phase])} {...props} />;
}

function RatingForm({
  runId,
  phase,
  rehearsal,
  isSubmitting,
  submitError,
  onClose,
  onComplete,
}: Props) {
  const [ratings, setRatings] = useState(() => draft.read(window.sessionStorage, runId, phase));
  const count = Object.keys(ratings).length;
  const contentRef = useRef<HTMLDivElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const advanceFrom = useRef<DeqItemId>();

  const onRate = useCallback((id: DeqItemId, score: number, advance: boolean) => {
    advanceFrom.current = advance ? id : undefined;
    setRatings((previous) => ({ ...previous, [id]: score }));
  }, []);

  const focusUnanswered = useCallback(
    (after?: DeqItemId) => {
      const id = nextUnansweredDeqItem(ratings, after);
      if (!id) {
        submitRef.current?.focus();
        return;
      }
      const option = contentRef.current?.querySelector<HTMLInputElement>(`input[name="${id}"]`);
      option?.focus();
    },
    [ratings],
  );

  useLayoutEffect(() => {
    if (count > 0) draft.write(window.sessionStorage, runId, phase, ratings);
    if (advanceFrom.current) {
      focusUnanswered(advanceFrom.current);
      advanceFrom.current = undefined;
    }
  }, [count, focusUnanswered, phase, ratings, runId]);

  async function submit() {
    if (isSubmitting || !hasCompleteDeqRatings(ratings)) return;
    if (await onComplete({ deq: ratings })) draft.clear(window.sessionStorage, runId, phase);
  }

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      aria-labelledby="deq-title"
      aria-describedby="deq-instruction"
      slotProps={{ paper: { className: styles.paper } }}
      onClose={isSubmitting ? undefined : onClose}
    >
      <header className={styles.heading}>
        <div className={styles.headingLine}>
          <p className={styles.phase}>{phaseLabels[phase]}</p>
          <div className={styles.progress} role="status">
            <ScaleProgressBar
              answered={count}
              total={deqItems.length}
              label={`${count} / ${deqItems.length} 已填`}
            />
          </div>
        </div>
        <DialogTitle className={styles.title} id="deq-title">
          此刻的情绪感受
        </DialogTitle>
        <p className={styles.instruction} id="deq-instruction">
          请为每种感受选择最符合你此刻体验的强度。几种感受可以同时出现，也可以都选“完全没有”。
        </p>
      </header>
      <DialogContent className={styles.content} ref={contentRef}>
        <p className={styles.shortcut}>聚焦选项后，按数字键 1–7 评分并跳到下一未填项。</p>
        {deqItems.map((item) => (
          <RatingRow
            key={item.id}
            item={item}
            rating={ratings[item.id]}
            disabled={isSubmitting}
            onRate={onRate}
          />
        ))}
      </DialogContent>
      {submitError && <Alert severity="error">{submitError}</Alert>}
      <DialogActions className={styles.actions}>
        {DEVELOPMENT_BUILD && rehearsal && !isSubmitting && (
          <DevAutoFillButton
            items={fillItems}
            answeredIds={Object.keys(ratings)}
            onFill={(fill) => {
              setRatings((previous) => ({ ...previous, ...fill }));
            }}
          />
        )}
        {count < deqItems.length && (
          <Button disabled={isSubmitting} onClick={() => focusUnanswered()}>
            定位未填项
          </Button>
        )}
        <Button onClick={onClose} disabled={isSubmitting}>
          返回
        </Button>
        <Button
          variant="contained"
          ref={submitRef}
          disabled={count !== deqItems.length || isSubmitting}
          onClick={() => void submit()}
        >
          {isSubmitting ? '正在保存…' : '提交评分'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
