import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const readText = (url: URL) => readFileSync(url, 'utf8');

// tests/effect/effectConditionTimer.test.ts covers deadlines and cleanup.
// Keep the clock out of the parent render path, even for silent stimuli.

const pageUrl = new URL('./EffectEvaluation.tsx', import.meta.url);
const hookUrl = new URL('./useEffectEvaluationFlow.ts', import.meta.url);
const countdownUrl = new URL('./EffectConditionCountdown.tsx', import.meta.url);
const panelsUrl = new URL('./EffectStepPanels.tsx', import.meta.url);

/** Every file the wizard page can mount (the standalone regulation pages are
 *  NOT part of this tree — `useEffectRegulationContext` polls there by design,
 *  because the wizard route is unmounted during the jump). */
const mountedWizardTreeFiles = [
  './EffectEvaluation.tsx',
  './useEffectEvaluationFlow.ts',
  './EffectStepPanels.tsx',
  './EffectConditionCountdown.tsx',
  './effectConditionTimer.ts',
  './EffectRestFixation.tsx',
  './EffectFullscreenVideoRegulation.tsx',
  './EffectRegulationPlayer.tsx',
  './EffectTimeline.tsx',
  './EffectProgressDisclosure.tsx',
  './EffectReviewPopover.tsx',
  './EmotionChangeTable.tsx',
  './EffectDeviceQuickStart.tsx',
] as const;

describe('effect-evaluation tick confinement contract', () => {
  test('the wizard tree does not poll the wall clock', () => {
    for (const file of mountedWizardTreeFiles) {
      const source = readText(new URL(file, import.meta.url));
      expect(source, `${file} must not own a wall-clock interval`).not.toContain('setInterval');
    }
  });

  test('the hook and the page hold no per-tick clock state', () => {
    const hookSource = readText(hookUrl);
    const pageSource = readText(pageUrl);

    // The pre-optimization design kept `nowMs` state + a 500ms interval in
    // the hook, re-rendering the whole page 2x/s; the contract forbids both.
    expect(hookSource).not.toContain('setInterval');
    expect(hookSource).not.toContain('nowMs');
    expect(pageSource).not.toContain('setInterval');
    expect(pageSource).not.toContain('nowMs');
    // The page/panels must not read a per-tick remaining value off the hook:
    // the gate rides the one-shot `isWindowElapsed` fact instead.
    expect(pageSource).not.toContain('flow.remainingSeconds');
    expect(readText(panelsUrl)).not.toContain('flow.remainingSeconds');
  });

  test('the page consumes only the one-shot expiry fact and relocks it on reset', () => {
    const pageSource = readText(pageUrl);
    const panelsSource = readText(panelsUrl);

    expect(panelsSource).toContain('onElapsed={onWindowElapsed}');
    expect(pageSource).toContain('const handleWindowElapsed = flow.conditionElapsed');
    expect(pageSource).toContain('const { isWindowElapsed } = flow');
    expect(pageSource).not.toContain('setIsWindowElapsed');
    // The countdown leaf receives the flow state (it reads its own clock
    // from the stamped window start) rather than precomputed digits.
    expect(panelsSource).toContain('<ConditionCountdown');
    expect(panelsSource).toContain('state={state}');
    expect(panelsSource).toContain('windowNoun={windowNoun}');
  });

  test('only visible clocks opt into digit updates and the leaf returns the cleanup', () => {
    const source = readText(countdownUrl);
    expect(source).toContain('return scheduleConditionTimer(');
    expect(source).toContain('silent ? undefined : setRemainingSeconds');
    expect(source).toContain('if (hasReportedElapsedRef.current) return;');
    expect(source).toContain('onElapsedRef.current();');
  });
});
