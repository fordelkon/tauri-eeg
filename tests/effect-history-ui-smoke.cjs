// Edge + local Vite. All records, file dialogs and IPC requests are simulated.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      localStorage.setItem(
        'tauri-eeg.currentUser',
        JSON.stringify({ id: 'operator', username: 'qa' }),
      );
      localStorage.setItem('tauri-eeg.homeIntroPlayed.operator', 'true');
      window.historyRequests = [];
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        convertFileSrc: (path) => path,
        invoke: async (command, args) => {
          if (command === 'trigger_status') return { connected: false, activeRunId: null };
          if (command === 'plugin:dialog|save') return 'C:/preview/summary.csv';
          if (command === 'export_effect_report') {
            window.historyRequests.push(args.input);
            return { path: args.input.path, bytes: 1 };
          }
          if (command !== 'list_effect_history') return [];
          window.historyRequests.push(args);
          return [
            ['sub-01', 1, 'music'],
            ['sub-01', 1, 'music'],
            ['sub-01', 2, 'video'],
            ['sub-001', 2, null],
          ].map(([subjectId, session, method], i) => ({
            subjectId,
            session,
            method,
            condition: method ? 'regulation' : 'natural_recovery',
            emotion: 'anxiety',
            postCreatedAt: '2026-12-24T08:01:00Z',
            baselineCreatedAt: '2026-12-24T08:00:00Z',
            durationMinutes: 1,
            experimentRunId: 'run-' + i,
            postRecordId: 'post-' + i,
            baselineRecordId: 'baseline-' + i,
            scaleId: 'effect_emotion_probe_zh_v1',
            emotionChanges: [],
          }));
        },
      };
    });
    await page.goto((process.env.HISTORY_UI_URL || 'http://127.0.0.1:1420') + '/effect-evaluation');
    await page.getByRole('tab', { name: '历史记录' }).click();
    const panel = page.getByRole('region', { name: '历史评价记录' });
    await panel.getByText('被试 sub-001', { exact: true }).waitFor();
    assert.equal(await panel.getByText('ses-01', { exact: true }).count(), 2);
    assert.equal(await panel.getByText('ses-02', { exact: true }).count(), 2);
    assert.equal(await panel.getByText('音乐调控', { exact: true }).count(), 2);
    assert.equal(await panel.getByText('视频调控', { exact: true }).count(), 1);
    for (const width of [1366, 850, 480]) {
      await page.setViewportSize({ width, height: 768 });
      assert.ok(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        'history overflows at ' + width,
      );
    }
    await page.getByLabel('按被试 ID 过滤').fill('sub-001');
    await panel.getByText('被试 sub-01', { exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await panel.getByText('ses-02', { exact: true }).count(), 1);
    await page.getByRole('button', { name: '批量汇总导出（CSV）' }).click();
    await page.getByText(/批量汇总已导出/).waitFor();
    const requests = await page.evaluate(() => window.historyRequests);
    assert.ok(requests.length >= 2);
    for (const request of requests.slice(0, -1)) assert.deepEqual(request, { userId: 'operator' });
    assert.deepEqual(requests.at(-1), {
      kind: 'batch',
      userId: 'operator',
      path: 'C:/preview/summary.csv',
    });
    console.log(
      'Verified account-scoped history, session labels, retests, filtering and export at three widths.',
    );
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
