import type { PreparationReadiness } from '../../experiment/preparation';
import { steps } from './experimentPreparationSteps';
import guide from './PreparationNavigation.module.css';

type Props = {
  step: number;
  busy: boolean;
  readiness: PreparationReadiness;
  goToStep: (step: number) => void;
};

const labels = { ready: '已就绪', pending: '待处理', optional: '排练可选' };

export default function PreparationNavigation({ step, busy, readiness, goToStep }: Props) {
  return (
    <nav className={guide.steps} aria-label="实验准备步骤">
      {steps.map((item, index) => {
        const state = readiness.steps[item.id];
        const number = String(index + 1).padStart(2, '0');
        return (
          <button
            key={item.id}
            type="button"
            className={`${guide.stepButton} ${index === step ? guide.currentStep : ''}`}
            aria-label={`${number} ${item.title}`}
            aria-describedby={`preparation-${item.id}-state`}
            data-readiness={state}
            aria-current={index === step ? 'step' : undefined}
            disabled={busy}
            onClick={() => goToStep(index)}
          >
            <span className={guide.stepNumber}>{number}</span>
            <span>
              {item.title}
              <span
                className={guide.stepState}
                id={`preparation-${item.id}-state`}
                data-state={state}
              >
                {labels[state]}
              </span>
            </span>
          </button>
        );
      })}
      <p className={guide.railNote}>
        {readiness.steps.recording === 'optional'
          ? '排练仅记录软件日志，可直接准备素材。'
          : '每次实验都需重新确认 BDF 保存。实验模式只在当前窗口生效。'}
      </p>
    </nav>
  );
}
