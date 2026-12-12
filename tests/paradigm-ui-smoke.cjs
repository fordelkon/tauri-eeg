// Edge + Vite development UI. IPC is simulated. Optional PARADIGM_MEDIA_URL
// points to a local 45–90 s clip to decode and seek instead of simulating media.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const origin = process.env.PARADIGM_SMOKE_URL || 'http://127.0.0.1:1420';
const output = process.env.PARADIGM_SMOKE_OUTPUT;
const media = process.env.PARADIGM_MEDIA_URL || '';

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    reducedMotion: process.env.PARADIGM_REDUCE_MOTION === '1' ? 'reduce' : 'no-preference',
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const screenshot = async (file) => {
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    await page.screenshot({ path: path.join(output, file) });
  };
  try {
    await page.addInitScript((source) => {
      localStorage.setItem(
        'tauri-eeg.currentUser',
        JSON.stringify({ id: 'qa', username: 'sub-001' }),
      );
      localStorage.setItem('tauri-eeg.homeIntroPlayed.qa', 'true');
      const rootPath = 'C:/simulated/' + 'long-path-'.repeat(12);
      localStorage.setItem('paradigm.libraryRootPath', rootPath);
      const clips = (emotion) =>
        Array.from({ length: 50 }, (_, index) => ({
          videoId: String(index),
          absolutePath: rootPath + '/' + emotion + '/' + index + '.mp4',
          fileName: 'sample-' + index + '.mp4',
        }));
      const library = {
        rootPath,
        valid: true,
        problems: [],
        readinessWarnings: [],
        calm: clips('calm'),
        anxiety: clips('anxiety'),
        depression: clips('depression'),
        fear: clips('fear'),
      };
      const calls = (window.calls = []);
      const events = (window.events = []);
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        convertFileSrc: () => source || undefined,
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (cmd, args) => {
          calls.push({ cmd, args });
          switch (cmd) {
            case 'trigger_status':
              return { connected: false, tested: false, activeRunId: null };
            case 'trigger_list_ports':
            case 'experiment_list':
              return [];
            case 'load_paradigm_video_library':
              return library;
            case 'build_paradigm_queue': {
              if (calls.filter((entry) => entry.cmd === cmd).length === 1)
                throw new Error('模拟编排失败');
              if (args.input.sessionRunId === 'stale') {
                await new Promise((resolve) => {
                  window.releaseOld = resolve;
                });
                throw new Error('过时请求');
              }
              const groups =
                args.input.sessionKind === 'personal_calibration'
                  ? ['calm']
                  : ['anxiety', 'depression', 'fear'];
              return groups.flatMap((emotion, block) =>
                [9, 3, 8, 1, 4].map((index, i) => ({
                  trialIndex: 5 * block + i,
                  emotion,
                  triggerClass: { calm: 3, anxiety: 2, depression: 1, fear: 5 }[emotion],
                  videoId: String(index),
                  videoPath: library[emotion][index].absolutePath,
                })),
              );
            }
            case 'experiment_start':
              if (args.input.kind === 'held_out_generation') return { runId: 'qa-induction' };
              await new Promise((resolve) => {
                window.releaseStart = resolve;
              });
              return { runId: 'qa-run' };
            case 'experiment_event':
              events.push(args.input);
              return { result: 'rehearsal' };
            case 'experiment_save_trial':
              return args.trial;
            case 'experiment_finish':
              if (args.runId === 'qa-run')
                await new Promise((resolve) => {
                  window.releaseFinish = resolve;
                });
              return { runId: args.runId };
            default:
              return {};
          }
        },
      };
    }, media);
    await page.goto(origin + '/experiment-settings');
    const button = (name) => page.getByRole('button', { name, exact: true });
    const step = (name) =>
      page.getByRole('navigation', { name: '实验准备步骤' }).getByRole('button', { name }).click();
    await page.getByRole('button', { name: /^逐试次范式/ }).click();
    assert.equal(await page.getByLabel('模式', { exact: true }).inputValue(), 'rehearsal');
    await step(/准备素材/);
    await button('验证并保存素材库').click();
    await step(/核对并进入/);
    const enter = page
      .getByLabel('核对并进入', { exact: true })
      .getByRole('button', { name: '进入逐试次范式', exact: true });
    await enter.click();
    const start = button('开始实验');
    const back = button('返回实验设置');
    const runId = page.getByLabel('会话运行 ID', { exact: true });
    await page.getByText('模拟编排失败').waitFor();
    assert.equal(await start.isDisabled(), true);
    await button('重新生成队列').click();
    await page.getByText('本次入选 5 段').waitFor();
    await runId.fill('stale');
    await page.waitForFunction(() => !!window.releaseOld);
    await runId.fill('qa-calibration');
    assert.equal(await start.isDisabled(), true);
    await page.getByText('本次入选 5 段').waitFor();
    await page.evaluate(() => window.releaseOld());
    const list = page.locator('summary').filter({ hasText: '素材清单' });
    const files = page.locator('button[title^="sample-"]');
    assert.equal(await files.count(), 0);
    await screenshot('setup.png');
    await list.click();
    await button('查看全部素材').waitFor();
    assert.equal(await files.count(), 5);
    assert.equal(await files.first().getAttribute('title'), 'sample-9.mp4');
    await button('查看全部素材').click();
    assert.equal(await files.count(), 200);
    assert.equal(await files.filter({ hasText: /第 \d+ 试次/ }).count(), 5);
    await page.setViewportSize({ width: 800, height: 600 });
    const noOverflow = async () => {
      const overflow = await page
        .locator('#workspace-content')
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.ok(overflow <= 1, 'horizontal overflow ' + overflow);
    };
    await noOverflow();
    await button('仅看本次入选').click();
    await screenshot('selected.png');
    await files.first().click();
    await page.getByRole('dialog', { name: '素材预览' }).waitFor();
    await page.keyboard.press('Escape');
    await list.click();
    await files.first().waitFor({ state: 'detached' });
    await start.click();
    await page.waitForFunction(() => !!window.releaseStart);
    assert.equal(await back.isDisabled(), true);
    assert.equal(await runId.isDisabled(), true);
    await page.evaluate(() => window.releaseStart());
    for (let trial = 0; trial < 5; trial++) {
      await page.getByLabel('静息基线', { exact: true }).waitFor();
      await page.getByText(new RegExp('即将播放第 ' + (trial + 1) + ' / 5')).waitFor();
      const video = page.locator('[aria-label="观看视频"] video');
      await video.waitFor();
      assert.equal(await video.evaluate((el) => el.controls), false);
      if (!media) {
        await video.evaluate((el) => {
          Object.defineProperty(el, 'duration', { value: 60 });
          for (const name of ['loadedmetadata', 'playing', 'timeupdate'])
            el.dispatchEvent(new Event(name));
        });
      }
      await page.waitForFunction(
        (index) =>
          window.events.filter(({ event }) => event === 'calm_video_start').length === index + 1,
        trial,
      );
      if (media) {
        await video.evaluate((el) => {
          el.currentTime = el.duration - 0.3;
        });
      } else {
        await video.dispatchEvent('ended');
      }
      await page.getByLabel('静息恢复', { exact: true }).waitFor();
      const submit = button('提交自评');
      await submit.waitFor();
      assert.equal(await submit.isDisabled(), true);
      await page.keyboard.press('7');
      assert.equal(await submit.isDisabled(), true);
      await page.keyboard.press('3');
      assert.equal(await submit.isEnabled(), true);
      if (!trial) await screenshot('sam.png');
      await page.keyboard.press('Enter');
      await submit.waitFor({ state: 'detached' });
    }
    await page.waitForFunction(() => !!window.releaseFinish);
    assert.equal(await back.isDisabled(), true);
    assert.equal(await button('前往效果评价').count(), 0);
    await page.evaluate(() => window.releaseFinish());
    await page.getByText('接纳 5 / 5 个试次').waitFor();
    assert.equal(await back.isEnabled(), true);
    await noOverflow();
    await screenshot('result.png');
    const { calls, events } = await page.evaluate(() => ({
      calls: window.calls,
      events: window.events,
    }));
    const commands = (cmd) => calls.filter((call) => call.cmd === cmd);
    assert.equal(commands('build_paradigm_queue').length, 4);
    assert.equal(commands('experiment_start').length, 1);
    assert.equal(commands('experiment_start')[0].args.input.mode, 'rehearsal');
    assert.equal(
      commands('experiment_start')[0].args.input.materials.sessionRunId,
      'qa-calibration',
    );
    assert.equal(commands('experiment_abort').length, 0);
    assert.equal(commands('experiment_finish').length, 1);
    assert.equal(commands('trigger_test').length, 0);
    const expected = [
      'trial_start',
      'baseline_rest_start',
      'baseline_rest_end',
      'hint_start',
      'calm_video_start',
      'induction_video_end',
      'post_rest_start',
      'trial_end',
      'sam_start',
      'sam_submit',
    ];
    assert.deepEqual(
      events.map((entry) => entry.event),
      Array(5).fill(expected).flat(),
    );
    assert.equal(new Set(events.map((entry) => entry.eventId)).size, 50);
    const completed = commands('experiment_save_trial')
      .map(({ args }) => args.trial)
      .filter((trial) => trial.presentationStatus === 'completed');
    assert.deepEqual(
      completed.map((trial) => trial.videoId),
      ['9', '3', '8', '1', '4'],
    );
    for (const trial of completed) assert.deepEqual(trial.selfReport, { valence: 7, arousal: 3 });
    await back.click();
    await step(/选择实验/);
    await page.getByLabel('范式类型', { exact: true }).selectOption('held_out_generation');
    await step(/核对并进入/);
    await enter.click();
    await page.getByText('本次入选 15 段').waitFor();
    await list.click();
    await button('查看全部素材').waitFor();
    assert.equal(await files.count(), 15);
    await noOverflow();
    await list.click();
    await start.click();
    for (let trial = 0; trial < 15; trial++) {
      if (trial > 0 && trial % 5 === 0) {
        await page.getByText('阶段间休息', { exact: true }).waitFor();
        await button('开始下一阶段').click();
      }
      await page.getByLabel('静息基线', { exact: true }).waitFor();
      await page.keyboard.press('Control+Shift+s');
      await page.waitForFunction(
        (count) => window.events.filter((entry) => entry.event === 'trial_skip').length === count,
        trial + 1,
      );
    }
    await page.getByText('接纳 0 / 15 个试次').waitFor();
    await page.getByText(/没有 SAM 作答/).waitFor();
    await noOverflow();
    const skipped = await page.evaluate(() =>
      window.calls
        .filter(
          ({ cmd, args }) =>
            cmd === 'experiment_save_trial' && args.trial.presentationStatus === 'skipped',
        )
        .map(({ args }) => args.trial.emotion),
    );
    assert.deepEqual(
      skipped,
      ['anxiety', 'depression', 'fear'].flatMap((emotion) => Array(5).fill(emotion)),
    );
    assert.deepEqual(errors, []);
    console.log(
      'Verified queue recovery, 0/5/200 preview buttons, 5 calibration trials, 50 events, SAM, start/finish locks, 15 rehearsal skips and 2 block gates. Mock IPC. Media:',
      media ? 'decoded + seek' : 'simulated',
    );
  } catch (error) {
    await screenshot('failure.png');
    console.error(errors, (await page.locator('body').innerText()).slice(0, 1500));
    throw error;
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
