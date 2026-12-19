import { DEVELOPMENT_BUILD } from '../experiment/buildMode';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { useLayoutEffect, useRef, useState } from 'react';
import type { EffectTargetEmotion } from '../pages/home/effectEvaluationFlow/constants';
import {
  PHASE_SCALE_ID,
  ratingAnchors,
  phaseQuestion,
  isPhaseRating,
  type PhaseAnswers,
} from './instruments/phaseRatings';
import { createRatingDraft } from './ratingDraft';
import type { ScalePhase } from './scaleRecordsApi';
import DevAutoFillButton from './scaleUi/DevAutoFillButton';
import { ratingShortcut } from './scaleUi/ratingNavigation';
import styles from './PhaseRatingDialog.module.css';

type Props = {
  emotion: EffectTargetEmotion;
  rehearsal: boolean;
  runId: string;
  phase: ScalePhase;
  isSubmitting: boolean;
  submitError: string | null;
  onClose: () => void;
  onComplete: (answers: PhaseAnswers) => Promise<boolean>;
};

const phaseLabels = { pre_induction: '诱发前', baseline: '诱发后', post: '条件结束后' };

export default function PhaseRatingDialog(props: Props) {
  return <RatingForm key={JSON.stringify([props.runId, props.phase, props.emotion])} {...props} />;
}

function RatingForm({
  emotion,
  runId,
  phase,
  rehearsal,
  isSubmitting,
  submitError,
  onClose,
  onComplete,
}: Props) {
  const [{ id, label, draft }] = useState(() => {
    const { id, label } = phaseQuestion(emotion, phase);
    return {
      id,
      label,
      draft: createRatingDraft(
        `effect-evaluation.${PHASE_SCALE_ID}.${emotion}.draft`,
        [id],
        isPhaseRating,
      ),
    };
  });
  const [score, setScore] = useState(() => draft.read(window.sessionStorage, runId, phase)[id]);
  const answered = isPhaseRating(score);
  const submitRef = useRef<HTMLButtonElement>(null);
  const focusSubmit = useRef(false);

  useLayoutEffect(() => {
    if (!isPhaseRating(score)) return;
    draft.write(window.sessionStorage, runId, phase, { [id]: score });
    if (focusSubmit.current) {
      submitRef.current?.focus();
      focusSubmit.current = false;
    }
  }, [draft, id, phase, score, runId]);

  async function submit() {
    if (isSubmitting || !answered) return;
    const ratings = { [id]: score };
    if (await onComplete({ ratings })) draft.clear(window.sessionStorage, runId, phase);
  }

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      aria-labelledby="phase-rating-title"
      aria-describedby="phase-rating-instruction"
      slotProps={{ paper: { className: styles.paper } }}
      onClose={isSubmitting ? undefined : onClose}
    >
      <header className={styles.heading}>
        <div className={styles.headingLine}>
          <p className={styles.phase}>{phaseLabels[phase]}</p>
          <span className={styles.phase}>
            第 {{ pre_induction: 1, baseline: 2, post: 3 }[phase]} 次评分，共 3 次
          </span>
        </div>
        <DialogTitle className={styles.title} id="phase-rating-title">
          此刻的情绪感受
        </DialogTitle>
        <p className={styles.instruction} id="phase-rating-instruction">
          请选出最符合你此刻感受的分数。
        </p>
      </header>
      <DialogContent className={styles.content}>
        <p className={styles.shortcut}>可按数字键 1–7 评分，再按回车提交。</p>
        <fieldset
          className={styles.row}
          disabled={isSubmitting}
          onKeyDown={(event) => {
            const value = ratingShortcut(event.nativeEvent, ratingAnchors.length);
            if (value === undefined || isSubmitting) return;
            event.preventDefault();
            if (value === score) submitRef.current?.focus();
            else {
              focusSubmit.current = true;
              setScore(value);
            }
          }}
        >
          <legend>{label}</legend>
          <div className={styles.choices}>
            {ratingAnchors.map((anchor, index) => {
              const value = index + 1;
              return (
                <label key={value} className={styles.choice}>
                  <input
                    autoFocus={answered ? score === value : index === 0}
                    type="radio"
                    name={id}
                    value={value}
                    aria-label={`${label} ${value} ${anchor}`}
                    checked={score === value}
                    onChange={() => setScore(value)}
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
      </DialogContent>
      {submitError && <Alert severity="error">{submitError}</Alert>}
      <DialogActions className={styles.actions}>
        {DEVELOPMENT_BUILD && rehearsal && !isSubmitting && (
          <DevAutoFillButton
            items={[{ id, minValue: 1, maxValue: ratingAnchors.length }]}
            answeredIds={answered ? [id] : []}
            onFill={(fill) => {
              if (isPhaseRating(fill[id])) setScore(fill[id]);
            }}
          />
        )}
        <Button onClick={onClose} disabled={isSubmitting}>
          返回
        </Button>
        <Button
          variant="contained"
          ref={submitRef}
          disabled={!answered || isSubmitting}
          onClick={() => void submit()}
        >
          {isSubmitting ? '正在保存…' : '提交评分'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
