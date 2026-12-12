import * as buildMode from '../../experiment/buildMode';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DevAutoFillButton, { buildRandomFill, type ScaleFillItem } from './DevAutoFillButton';
import ScaleAnchorGroup, { buildAnchorOptions, selectAnchorValue } from './ScaleAnchorGroup';

/**
 * Component contracts for the shared scale UI. This repo runs vitest in the
 * plain node environment (no jsdom/happy-dom installed, and no new deps are
 * allowed), so markup is asserted through react-dom/server's static renderer
 * and click-paths through the exported pure functions the rendered buttons
 * call (selectAnchorValue / buildRandomFill).
 */

const render = (element: ReactElement) => renderToStaticMarkup(element);

const FILL_ITEMS: ScaleFillItem[] = [
  { id: 'a', minValue: 0, maxValue: 3 },
  { id: 'b', minValue: 1, maxValue: 5 },
  { id: 'c', minValue: 1, maxValue: 9 },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DevAutoFillButton', () => {
  test('renders null when DEV is false (production visibility gate)', () => {
    vi.spyOn(buildMode, 'DEVELOPMENT_BUILD', 'get').mockReturnValue(false);
    const markup = render(
      createElement(DevAutoFillButton, {
        items: FILL_ITEMS,
        answeredIds: [],
        onFill: () => undefined,
      }),
    );

    expect(markup).toBe('');
    expect(buildRandomFill(FILL_ITEMS, [])).toEqual({});
  });

  test('renders the dev fill action when DEV is true', () => {
    const markup = render(
      createElement(DevAutoFillButton, {
        items: FILL_ITEMS,
        answeredIds: [],
        onFill: () => undefined,
      }),
    );

    expect(markup).toContain('一键填写（开发）');
    expect(markup).not.toContain('清空');
  });

  test('offers the optional clear action only when onClear is provided', () => {
    const markup = render(
      createElement(DevAutoFillButton, {
        items: FILL_ITEMS,
        answeredIds: [],
        onFill: () => undefined,
        onClear: () => undefined,
      }),
    );

    expect(markup).toContain('清空');
  });

  test('the click path answers every unanswered key with a legal value and skips answered keys', () => {
    for (let iteration = 0; iteration < 60; iteration += 1) {
      const fill = buildRandomFill(FILL_ITEMS, ['b']);

      // Full key coverage of the unanswered items, answered keys untouched.
      expect(Object.keys(fill).sort()).toEqual(['a', 'c']);

      for (const [id, value] of Object.entries(fill)) {
        const item = FILL_ITEMS.find((entry) => entry.id === id)!;
        expect(item).toBeDefined();
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(item.minValue);
        expect(value).toBeLessThanOrEqual(item.maxValue);
      }
    }
  });

  test('buildRandomFill spans the whole legal range over repeated draws', () => {
    const seen = new Set<number>();
    const item: ScaleFillItem[] = [{ id: 'x', minValue: 1, maxValue: 9 }];

    for (let iteration = 0; iteration < 500; iteration += 1) {
      seen.add(buildRandomFill(item, []).x);
    }

    expect([...seen].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe('ScaleAnchorGroup', () => {
  const labels = ['没有', '轻微', '中等', '强烈'];

  test('buildAnchorOptions models the discrete and bipolar layouts', () => {
    // Discrete derives values from minValue + label order.
    expect(buildAnchorOptions({ layout: 'discrete', minValue: 0, anchorLabels: labels })).toEqual([
      { value: 0, label: '没有' },
      { value: 1, label: '轻微' },
      { value: 2, label: '中等' },
      { value: 3, label: '强烈' },
    ]);
    // Discrete scale starting at 1.
    expect(
      buildAnchorOptions({
        layout: 'discrete',
        minValue: 1,
        anchorLabels: ['一', '二', '三', '四', '五'],
      }).map((option) => option.value),
    ).toEqual([1, 2, 3, 4, 5]);
    // Bipolar keeps the explicit 1-9 boundaries.
    expect(
      buildAnchorOptions({ layout: 'bipolar', minValue: 1, maxValue: 9 }).map(
        (option) => option.value,
      ),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test('discrete choices show and announce every response and mark the selected score', () => {
    const markup = render(
      createElement(ScaleAnchorGroup, {
        layout: 'discrete',
        minValue: 0,
        anchorLabels: labels,
        value: 2,
        onSelect: () => undefined,
        ariaLabel: '强度',
      }),
    );

    for (const value of [0, 1, 2, 3]) {
      expect(markup).toContain(`aria-label="${value}(${labels[value]})"`);
      expect(markup).toContain(`>${labels[value]}</span>`);
    }
    // Exactly one pressed anchor: the selected value.
    expect((markup.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
  });

  test('unanswered rows already show the response labels', () => {
    const markup = render(
      createElement(ScaleAnchorGroup, {
        layout: 'discrete',
        minValue: 1,
        anchorLabels: ['完全没有', '有些', '中等程度', '非常明显'],
        onSelect: () => undefined,
        ariaLabel: '我感到镇静',
      }),
    );

    expect((markup.match(/aria-pressed="true"/g) ?? []).length).toBe(0);
    expect(markup).toContain('>完全没有</span>');
  });

  test('bipolar layout renders the 1-9 boundaries and both pole labels (SAM)', () => {
    const markup = render(
      createElement(ScaleAnchorGroup, {
        layout: 'bipolar',
        minValue: 1,
        maxValue: 9,
        lowLabel: '非常不愉快',
        highLabel: '非常愉快',
        value: 9,
        onSelect: () => undefined,
        ariaLabel: '效价',
      }),
    );

    expect((markup.match(/<button /g) ?? []).length).toBe(9);
    expect(markup).toContain('非常不愉快');
    expect(markup).toContain('非常愉快');
    // Boundary buttons: value 1 first, value 9 last, both addressable.
    expect(markup).toContain('aria-label="效价 1"');
    expect(markup).toContain('aria-label="效价 9"');
    expect((markup.match(/aria-pressed="true"/g) ?? []).length).toBe(1);
    expect(markup.match(/tabindex="-1"/g)).toHaveLength(8);
    expect(markup).toMatch(/tabindex="0"[^>]*aria-pressed="true"/);
  });

  test('Tab enters an unanswered SAM row once without preselecting a score', () => {
    const markup = render(
      createElement(ScaleAnchorGroup, {
        layout: 'bipolar',
        minValue: 1,
        maxValue: 9,
        onSelect: () => undefined,
        ariaLabel: '唤醒度',
      }),
    );

    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
    expect(markup).toMatch(/tabindex="0"[^>]*aria-label="唤醒度 1"/);
    expect(markup).not.toContain('aria-pressed="true"');
  });

  test('bipolar aria labels prefer the per-value hint copy when present', () => {
    const markup = render(
      createElement(ScaleAnchorGroup, {
        layout: 'bipolar',
        minValue: 1,
        maxValue: 9,
        lowLabel: '非常负性',
        highLabel: '非常正性',
        value: 5,
        onSelect: () => undefined,
        ariaLabel: '愉悦度(1 非常负性 ~ 9 非常正性)',
        valueHints: { 1: '非常负性', 5: '中性', 9: '非常正性' },
      }),
    );

    expect(markup).toContain('aria-label="5(中性)"');
    expect(markup).toContain('aria-label="1(非常负性)"');
  });

  test('the selection click-path forwards the option value to onSelect', () => {
    const received: number[] = [];
    // The same handler backs both layouts' buttons.
    selectAnchorValue((value) => received.push(value), { value: 7 });
    selectAnchorValue((value) => received.push(value), { value: 0, label: '没有' });

    expect(received).toEqual([7, 0]);
  });
});
