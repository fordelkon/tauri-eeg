import { createElement, type ReactNode } from 'react';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EffectSequencePlayer, type EffectSequencePlayerProps } from './EffectSequencePlayer';

// The node renderer has neither a layout phase nor a portal host. Exercise the
// real participant markup here and the media lifecycle in effectSequencePlayback.
vi.mock('@mui/material/Modal', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return { ...react, useLayoutEffect: react.useEffect };
});

function render(overrides: Partial<EffectSequencePlayerProps> = {}) {
  return renderToStaticMarkup(
    createElement(EffectSequencePlayer, {
      phase: 'induction',
      kind: 'video',
      clips: [1, 2, 3].map((i) => ({
        mediaId: 'secret-' + i,
        path: '/private/anxiety-' + i + '.mp4',
      })),
      index: 0,
      slotMs: null,
      rehearsal: false,
      onOnset: vi.fn(),
      onEnd: vi.fn(),
      onError: vi.fn(),
      onExit: vi.fn(),
      ...overrides,
    }),
  );
}

describe('v2 participant preparation', () => {
  it('offers one explicit start, without exposing media identities, targets or rehearsal keys', () => {
    const html = render();
    expect(html.match(/<button /g)).toHaveLength(1);
    expect(html).toContain('开始播放视频');
    expect(html).toContain('按 Esc 将立即中止整轮实验');
    expect(html.replace(/<[^>]+>/g, '')).not.toMatch(/secret|anxiety|焦虑|诱发|排练|Ctrl/);
    expect(html).not.toMatch(/controls|loop|autoPlay/i);
    expect(html.match(/<video /g)).toHaveLength(2);
    expect(html.match(/preload="auto"/g)).toHaveLength(2);
    expect(html.match(/data-active="true"/g)).toHaveLength(1);
    expect(html.match(/data-preload="true"/g)).toHaveLength(1);
    expect(html).not.toContain('anxiety-3.mp4');
  });

  it('offers a fixation instruction for music and preloads no extra track on the last index', () => {
    const html = render({
      phase: 'condition',
      kind: 'music',
      slotMs: 15000,
      index: 2,
      rehearsal: true,
    });
    expect(html.match(/<audio /g)).toHaveLength(1);
    expect(html).not.toMatch(/controls|loop|autoPlay|data-preload/i);
    expect(html).toContain('开始播放音乐');
    expect(html).toContain('请注视中央十字');
    expect(html).toContain('Ctrl+Shift+S');
  });
});
