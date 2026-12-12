import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import ParadigmFinishedScreen from './ParadigmFinishedScreen';
import { ParadigmLibraryGroups, ParadigmLibraryList } from './ParadigmLibraryList';
import type { ParadigmSessionSummary } from './types';

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../experiment/BdfAttachment', () => ({
  ResultBdfAttachment: ({ runId }: { runId: string }) => 'BDF 关联 ' + runId,
}));

const summary: ParadigmSessionSummary = {
  sessionId: 'run-id',
  totalTrials: 10,
  warnings: ['需要离线复核'],
  valenceMean: 2.5,
  arousalMean: 6,
  perClass: [
    {
      emotion: 'depression',
      accepted: 4,
      uncertain: 1,
      rejected: 0,
      artifactRejected: 0,
      interrupted: 0,
    },
    {
      emotion: 'anxiety',
      accepted: 3,
      uncertain: 0,
      rejected: 1,
      artifactRejected: 1,
      interrupted: 0,
    },
  ],
};

const finish = (
  results: ParadigmSessionSummary | null,
  error: string | null = null,
  dryRun = false,
) =>
  renderToStaticMarkup(
    createElement(ParadigmFinishedScreen, {
      dryRun,
      summary: results,
      summaryError: error,
      sessionId: 'run-id',
      subjectId: 'sub-001',
      sessionKind: 'held_out_generation',
      onReturnToSetup: vi.fn(),
    }),
  );

describe('trial summary and closeout', () => {
  test('withholds Stop, exits and BDF association while finishRun is pending', () => {
    const html = finish(null);
    expect(html).toContain('正在保存');
    expect(html).not.toMatch(/已保存|Stop|BDF 关联|返回范式设置|前往效果评价/);
  });

  test('does not claim completion or keep loading on failure', () => {
    const html = finish(null, '保存失败');
    expect(html).toContain('保存失败');
    expect(html).not.toMatch(/已保存|Stop|BDF 关联|正在加载|正在保存/);
  });

  test('shows totals, class order and quality warnings before the formal closeout', () => {
    const html = finish(summary);
    expect(html).toContain('接纳 7 / 10');
    expect(html).toContain('独立诱发 · 被试 sub-001 · Run ID run-id');
    expect(html.indexOf('焦虑')).toBeLessThan(html.indexOf('抑郁'));
    expect(html).toContain('2.50');
    expect(html).toContain('需要离线复核');
    expect(html).toContain('Stop');
    expect(html).toContain('BDF 关联 run-id');
  });

  test('does not claim SAM was saved when every rehearsal trial was skipped', () => {
    const html = finish({ ...summary, valenceMean: null, arousalMean: null }, null, true);
    expect(html).toContain('没有 SAM 作答');
    expect(html).not.toMatch(/SAM 已保存|Stop|BDF 关联/);
  });
});

describe('trial material preview', () => {
  const calm = Array.from({ length: 1000 }, (_, i) => ({
    videoId: String(i),
    fileName: `clip-${i}.mp4`,
    absolutePath: `/calm/${i}.mp4`,
  }));
  const props = {
    library: {
      rootPath: '/',
      valid: true,
      calm,
      anxiety: [],
      depression: [],
      fear: [],
      problems: [],
      readinessWarnings: [],
    },
    positions: new Map([
      [calm[99].absolutePath, 1],
      [calm[4].absolutePath, 2],
    ]),
    onSelectPreview: vi.fn(),
  };

  test('does not mount hidden file buttons even with a large library', () => {
    const html = renderToStaticMarkup(createElement(ParadigmLibraryList, props));
    expect(html).toContain('本次入选 2 段');
    expect(html).not.toContain('<button');
  });

  test('opens on only the selected files in playback order', () => {
    const html = renderToStaticMarkup(createElement(ParadigmLibraryGroups, props));
    expect(html.match(/title="clip-/g)).toHaveLength(2);
    expect(html.indexOf('clip-99.mp4')).toBeLessThan(html.indexOf('clip-4.mp4'));
    expect(html).toContain('第 2 试次');
  });
});
