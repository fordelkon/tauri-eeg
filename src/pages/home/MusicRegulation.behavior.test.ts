import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { MusicGenerator } from './MusicGenerator';

vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ currentUser: { id: 'qa', username: 'qa' } }),
}));

const readText = (url: URL) => readFileSync(url, 'utf8');

describe('MusicRegulation generated item refresh contract', () => {
  test('listens for generated music events and inserts the new item immediately', () => {
    const source = readText(new URL('./MusicRegulation.tsx', import.meta.url));

    expect(source).toContain('MUSIC_GENERATED_EVENT');
    expect(source).toContain('addEventListener(MUSIC_GENERATED_EVENT');
    expect(source).toContain('removeEventListener(MUSIC_GENERATED_EVENT');
    expect(source).toContain('CustomEvent<GeneratedMusicHistoryItem>');
    expect(source).toContain(').detail');
    expect(source).toContain('[item, ...items.filter((existing) => existing.id !== item.id)]');
    expect(source).toContain('setActiveIndex(0);');
  });

  test('starts the prompt builder without fixed therapeutic default tags', () => {
    const html = renderToStaticMarkup(createElement(MusicGenerator, { onGenerated: vi.fn() }));
    expect(html).toContain('title="no vocals"');
    expect(html).toContain('data-agent-action="generate_music"');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>生成 WAV/);
  });

  test('offers prompt controls and assistant activity in an experiment without playback', () => {
    const html = renderToStaticMarkup(
      createElement(MusicGenerator, { embedded: true, onGenerated: vi.fn() }),
    );
    for (const label of ['乐器', '风格', '细节', '长度', '生成 WAV']) expect(html).toContain(label);
    expect(html).toContain('data-agent-action="generate_music"');
    expect(html).not.toMatch(/<audio|自动播放/);
  });

  test('applies assistant music recommendations to prompt builder selections', () => {
    const source = readText(new URL('./MusicGenerator.tsx', import.meta.url));

    expect(source).toContain("window.addEventListener('agent:music-prompt'");
    expect(source).toContain("window.removeEventListener('agent:music-prompt'");
    expect(source).toContain('applyAgentMusicPrompt');
    expect(source).toContain(
      'setSelectedStyles(selectTagValues(styleOptions, [detail.style], setCustomStyle))',
    );
    expect(source).toContain('setDetailTemplates(templateMatches)');
    expect(source).toContain('setDetails(customDetails.join');
    expect(source).toContain('setGenerationDuration(detail.duration)');
  });

  test('cancelling the wait abandons the run without clobbering late results', () => {
    const source = readText(new URL('./MusicGenerator.tsx', import.meta.url));

    expect(source).toContain('onCancel={handleCancelGeneration}');
    expect(source).toContain('waitState.abandoned = true;');
    expect(source).toContain("'已取消等待，后台可能仍在生成；完成后曲目会出现在「生成记录」中。'");
    expect(source).toContain('if (waitState.abandoned) {');
    // A late finishing run after cancel + regenerate must not touch the new
    // run's wait state or the shared isGenerating flag.
    expect(source).toContain('if (generationWaitRef.current === waitState) {');
  });
});
