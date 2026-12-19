const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { assertAnxietyForm, assertAnxietyRecord, assertResultRows } = require('./effect-phase-ratings.cjs');

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const origin = process.env.STIMULUS_URL || 'http://127.0.0.1:1434';
    await page.addInitScript(() => {
      localStorage.setItem('tauri-eeg.currentUser', JSON.stringify({ id: 'qa', username: 'qa' }));
      localStorage.setItem('tauri-eeg.homeIntroPlayed.qa', 'true');
      window.markers = [];
      window.records = [];
      window.__TAURI_INTERNALS__ = {
        convertFileSrc: (path) => path,
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (cmd, args) => {
          if (cmd === 'trigger_status') return { connected: false, activeRunId: null };
          if (cmd === 'load_paradigm_video_library') {
            const clip = {
              fileName: 'test-clip.mp4',
              videoId: 'clip',
              absolutePath: '/video_paradigm/Anxiety/anxiety_vid01.mp4',
            };
            return {
              rootPath: 'videos',
              valid: true,
              anxiety: [clip],
              depression: [],
              fear: [],
              calm: [clip],
            };
          }
          if (cmd === 'experiment_start') return { runId: 'qa-run' };
          if (cmd === 'experiment_event') {
            window.markers.push(args.input.event);
            return { result: 'rehearsal' };
          }
          if (cmd === 'save_scale_record') {
            window.records.push(args.input);
            return { id: args.input.phase };
          }
          if (cmd === 'compute_regulation_effect') {
            const [t0, t1, t2] = window.records.map(record => record.dimensionScores);
            return { scaleId: 'effect_emotion_probe_zh_v1', emotionChanges: Object.keys(t0).map(dimension => ({
              dimension, preInduction: t0[dimension], baseline: t1[dimension], post: t2[dimension],
              inductionChange: t1[dimension] - t0[dimension], conditionChange: t2[dimension] - t1[dimension],
            })) };
          }
          if (
            cmd === 'list_effect_history' ||
            cmd === 'experiment_list' ||
            cmd === 'trigger_list_ports'
          )
            return [];
          return {};
        },
      };
    });
    await page.goto(origin + '/experiment-settings');
    await page.getByLabel('被试 ID', { exact: true }).fill('test01');
    await page.getByRole('button', { name: /05 核对并进入/ }).click();
    await page.getByLabel('核对并进入', { exact: true }).getByRole('button', { name: '进入效果评价', exact: true }).click();
    const rating = page.getByRole('dialog', { name: '此刻的情绪感受' });
    async function fillRating(phase, score) {
      await rating.waitFor();
      await rating.getByText(phase, { exact: true }).waitFor();
      const question = await assertAnxietyForm(rating, phase);
      const rows = rating.locator('fieldset');
      const overflow = await rows.first().evaluate((row) => {
        const content = row.parentElement;
        return content.scrollHeight - content.clientHeight;
      });
      assert.ok(overflow <= 1, 'Rating should fit at 800x600, overflow px: ' + overflow);
      const submit = rating.getByRole('button', { name: '提交评分' });
      for (const row of await rows.all()) {
        await row.locator(`input[value="${score}"]`).check();
      }
      await submit.click();
      await rating.waitFor({ state: 'hidden' });
      assertAnxietyRecord(await page.evaluate(() => window.records.at(-1)), question, score);
    }
    await page.getByRole('button', { name: '填写观看前感受' }).click();
    const scores = [2, 6, 3];
    await fillRating('诱发前', scores[0]);
    assert.deepEqual(await page.evaluate(() => window.markers), ['pre_induction_scale_start', 'pre_induction_scale_submit']);
    await page.getByRole('button', { name: '开始播放视频', exact: true }).click();
    await page.waitForFunction(() => window.markers.includes('anxiety_video_start'));
    const stimulus = page.locator('[data-playing="true"]');
    assert.equal((await stimulus.innerText()).trim(), '');
    assert.equal(await stimulus.locator('video').evaluate((v) => v.controls), false);
    await page.keyboard.press('Control+Shift+s');
    await fillRating('诱发后', scores[1]);
    await page.getByRole('button', { name: '开始静息' }).click();
    const fix = page.getByRole('dialog', { name: '静息，请注视中央十字' });
    await fix.waitFor();
    assert.equal((await fix.innerText()).trim(), '');
    const box = await fix.boundingBox();
    assert.equal(box.width, 800);
    assert.equal(box.height, 600);
    await page.waitForFunction(() => window.markers.includes('natural_recovery_start'));
    if (process.env.STIMULUS_WAIT_FULL === '1') await rating.waitFor({ timeout: 68000 });
    else {
      await page.keyboard.press('Control+Shift+s');
      await rating.waitFor();
    }
    const events = await page.evaluate(() => window.markers);
    assert.equal(
      events.filter((e) => e === 'trial_skip').length,
      process.env.STIMULUS_WAIT_FULL === '1' ? 1 : 2,
    );
    assert.deepEqual(events.slice(-2), ['natural_recovery_end', 'post_scale_start']);
    await fillRating('条件结束后', scores[2]);
    const result = await assertResultRows(page);
    assert.match(await result.innerText(), /目标情绪「焦虑」在诱发后上升 4 分，自然恢复后下降 3 分/);
    const records = await page.evaluate(() => window.records);
    assert.deepEqual(records.map(record => record.phase), ['pre_induction', 'baseline', 'post']);
    assert.ok(records.every(record => record.experimentRunId === 'qa-run'));
    assert.equal(await page.evaluate(() => window.markers.at(-1)), 'post_scale_submit');
    console.log(
      'Verified video presentation, fixation, three distinct prompts and exploratory changes in the final report. Simulated IPC.'
    );
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
