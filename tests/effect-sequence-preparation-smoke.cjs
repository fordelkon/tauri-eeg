// Edge test for the operator preparation path. The trigger, files, metadata
// and recording-path reservations are simulated. No real acquisition starts.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 920 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(15000);
  const origin = process.env.SEQUENCE_PREP_URL || 'http://127.0.0.1:1420';
  const output = process.env.SEQUENCE_PREP_OUTPUT;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const screenshot = async (name) => {
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    await page.screenshot({ path: path.join(output, name + '.png') });
  };
  try {
    await page.addInitScript(() => {
      localStorage.setItem(
        'tauri-eeg.currentUser',
        JSON.stringify({ id: 'user', username: 'sub-007' }),
      );
      localStorage.setItem('tauri-eeg.homeIntroPlayed.user', 'true');
      localStorage.setItem('paradigm.libraryRootPath', 'C:/videos');
      if (!sessionStorage.getItem('biosemi.experimentPreferences.v1')) {
        sessionStorage.setItem(
          'biosemi.experimentPreferences.v1',
          JSON.stringify({
            mode: 'formal',
            expectedRecordingName: '',
            externalRecordingConfirmed: false,
          }),
        );
      }
      const clips = (group) =>
        Array.from({ length: 5 }, (_, i) => ({
          videoId: group + i,
          fileName: group + i + '.mp4',
          absolutePath: 'C:/videos/' + group + '/' + i + '.mp4',
        }));
      window.reservations = [];
      window.historyLimit = 0;
      window.audioDuration = sessionStorage.getItem('effectEvaluation.flowState.v1') ? 36 : 29;
      window.probes = 0;
      window.held = [];
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.failConsent && key === 'biosemi.experimentPreferences.v1') {
          throw new Error('模拟录制确认写入失败');
        }
        return write.call(this, key, value);
      };
      const original = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        ...original,
        set(value) {
          if (this.preload !== 'metadata') return original.set.call(this, value);
          window.probes++;
          const duration = this.tagName === 'AUDIO' ? window.audioDuration : 75;
          Object.defineProperty(this, 'duration', { value: duration });
          const done = () => this.dispatchEvent(new Event('loadedmetadata'));
          if (window.holdProbes) window.held.push(done);
          else queueMicrotask(done);
        },
      });
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        unregisterCallback: () => {},
        convertFileSrc: (path) => path,
        invoke: async (cmd, args) => {
          if (cmd === 'trigger_status')
            return { connected: true, tested: true, portName: 'COM1', activeRunId: null };
          if (cmd === 'trigger_list_ports' || cmd === 'experiment_list') return [];
          if (cmd === 'load_paradigm_video_library')
            return {
              valid: true,
              rootPath: 'C:/videos',
              problems: [],
              readinessWarnings: [],
              anxiety: clips('Anxiety'),
              calm: clips('Calm'),
              depression: clips('Depression'),
              fear: clips('Fear'),
            };
          if (cmd === 'generate_music') {
            window.generatedDuration = args.input.duration;
            return { id: 'new', filePath: 'C:/music/new.wav', prompt: args.input.prompt };
          }
          if (cmd === 'list_music_history') {
            window.historyLimit = args.limit;
            return Array.from({ length: 12 }, (_, i) => ({
              id: 'music-' + i,
              filePath: 'C:/music/title-' + i + '.wav',
              prompt: '音乐 ' + i,
              durationSeconds: 300,
            }));
          }
          if (cmd === 'reserve_bdf_destination') {
            window.reservations.push(args.input);
            const index = window.reservations.length;
            return {
              path: 'C:/recording/round-' + args.input.round + '_run-' + index + '_eeg.bdf',
            };
          }
          if (cmd === 'experiment_start')
            throw new Error('The preparation page cannot start a run');
          return {};
        },
      };
    });
    const go = async () => {
      await page.goto(origin + '/experiment-settings', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: '实验设置', exact: true }).waitFor();
    };
    const step = async (name) =>
      page.getByRole('navigation', { name: '实验准备步骤' }).getByRole('button', { name }).click();
    const button = (name) => page.getByRole('button', { name, exact: true });
    const enter = page
      .getByLabel('核对并进入', { exact: true })
      .getByRole('button', { name: '进入效果评价', exact: true });
    const checked = page.getByRole('checkbox', { name: '我已在 ActiView 启动本次 BDF 保存' });
    const reserve = page.getByRole('button', { name: /复制正式 BDF 路径/ });
    const fields = page.locator('summary').filter({ hasText: '研究者配置' });
    const ready = page.getByRole('region', { name: '本次素材计划' });
    const flow = () =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem('effectEvaluation.flowState.v1')));
    const preferences = () =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem('biosemi.experimentPreferences.v1')));
    const draw = () =>
      ready
        .locator('li[title]')
        .evaluateAll((items) => items.map((entry) => entry.title.split('/').pop()));
    const duration = page.getByLabel('条件时长（分钟）');
    const expand = async () => {
      if (!(await duration.isVisible())) await fields.click();
    };
    await go();
    await expand();
    await page.getByLabel('多轮 / 多素材', { exact: true }).check();
    await page.getByLabel('调控条件', { exact: true }).check();
    await page.getByLabel('每轮诱发视频数').selectOption('3');
    await screenshot('controls');
    await step(/准备素材/);
    await page.getByText(/诱发视频需要 6.*仅有 5/).waitFor();
    await step(/保存脑电/);
    assert.equal(await reserve.isDisabled(), true);
    await step(/核对并进入/);
    assert.equal(await enter.isDisabled(), true);
    await step(/选择实验/);
    await expand();
    await page.getByLabel('每轮诱发视频数').selectOption('2');
    await page.getByLabel('每轮调控素材数').selectOption('5');
    await duration.selectOption('3');
    await step(/准备素材/);
    await page.getByText(/音乐需要 10.*至少 36 秒/).waitFor();
    assert.equal(await page.evaluate(() => window.historyLimit), 100);
    await button('生成调控音乐').click();
    const generator = page.getByRole('region', { name: '生成调控音乐' });
    await button('生成舒缓音乐').waitFor();
    assert.equal(await generator.getByRole('combobox', { name: '长度' }).inputValue(), '60');
    for (const [name, value] of [[/^乐器/, '钢琴'], [/^风格/, '氛围']]) {
      await generator.getByRole('button', { name }).click();
      await generator.getByText(value, { exact: true }).click();
      await button('关闭标签编辑器').click();
    }
    await button('生成 WAV').click();
    await generator.getByText(/生成完成/).waitFor();
    assert.equal(await page.evaluate(() => window.generatedDuration), 60);
    await page.evaluate(() => {
      window.audioDuration = 36;
    });
    await button('完成并重新检查').click();
    await ready.waitFor();
    const first = await draw();
    assert.equal(first.length, 14);
    assert.equal(new Set(first).size, 14);
    const probeCount = await page.evaluate(() => window.probes);
    await step(/保存脑电/);
    await reserve.click();
    await checked.check();
    const original = await preferences();
    assert.equal(original.externalRecordingConfirmed, true);
    await step(/核对并进入/);
    assert.equal(await enter.isEnabled(), true);
    assert.deepEqual(await draw(), first);
    assert.equal(await page.evaluate(() => window.probes), probeCount);
    await step(/准备素材/);
    await button('验证并保存素材库').click();
    await ready.waitFor();
    assert.deepEqual(
      await draw(),
      first,
      'Validating the same library must not reshuffle the selected files',
    );
    await step(/核对并进入/);
    assert.equal(await enter.isEnabled(), true);
    assert.deepEqual(await preferences(), original);
    await page.evaluate(() => {
      window.failConsent = true;
    });
    await button('换一组').click();
    await page.getByRole('alert').filter({ hasText: '模拟录制确认写入失败' }).waitFor();
    assert.deepEqual(await draw(), first);
    assert.deepEqual(await preferences(), original);
    await page.evaluate(() => {
      window.failConsent = false;
    });
    await button('换一组').click();
    await ready.waitFor();
    const next = await draw();
    assert.notDeepEqual(next, first);
    assert.equal(await enter.isDisabled(), true);
    assert.equal((await preferences()).expectedRecordingName, '');
    await step(/保存脑电/);
    assert.equal(await checked.isChecked(), false);
    await reserve.click();
    await checked.check();
    const second = await preferences();
    assert.notEqual(second.recordingPlanKey, original.recordingPlanKey);
    await step(/核对并进入/);
    await page.setViewportSize({ width: 800, height: 600 });
    await ready.scrollIntoViewIfNeeded();
    await screenshot('review');
    assert.ok(
      await page
        .locator('#workspace-content')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await enter.click();
    await page.waitForURL('**/effect-evaluation');
    const initial = await flow();
    assert.equal(initial.sequence.round, 1);
    assert.equal(initial.sequence.userId, 'user');
    assert.deepEqual(
      initial.sequence.rounds.flatMap((round) =>
        [...round.induction, ...round.regulation].map((clip) => clip.path.split('/').pop()),
      ),
      next,
    );
    assert.deepEqual(JSON.parse(second.recordingPlanKey).slice(-2), [initial.sequence.seriesId, 1]);

    // Simulate the next-round handoff from the completed first run. Leave
    // round 1's recording confirmation in place to test stale path rejection.
    await page.evaluate(() => {
      const key = 'effectEvaluation.flowState.v1';
      const saved = JSON.parse(sessionStorage.getItem(key));
      saved.sequence.round = 2;
      saved.sequencePending = true;
      sessionStorage.setItem(key, JSON.stringify(saved));
    });
    await go();
    await page.getByRole('heading', { name: '保存脑电', exact: true }).waitFor();
    await ready.waitFor();
    assert.equal(await checked.isChecked(), false);
    assert.equal(await checked.isDisabled(), true);
    await step(/选择实验/);
    assert.equal(await page.getByLabel('被试 ID', { exact: true }).isDisabled(), true);
    await step(/核对并进入/);
    assert.equal(await enter.isDisabled(), true);
    assert.equal(await button('换一组').count(), 0);
    assert.deepEqual(await draw(), next);
    await step(/保存脑电/);
    await reserve.click();
    await checked.check();
    assert.deepEqual(JSON.parse((await preferences()).recordingPlanKey).slice(-2), [
      initial.sequence.seriesId,
      2,
    ]);
    await step(/核对并进入/);
    await enter.click();
    await page.waitForURL('**/effect-evaluation');
    const resumed = await flow();
    assert.deepEqual(resumed.sequence, { ...initial.sequence, round: 2 });
    assert.equal(resumed.sequencePending, undefined);
    await go();
    await ready.waitFor();
    assert.equal((await flow()).sequencePending, true);
    await button('结束剩余计划').click();
    await page.getByRole('dialog').getByRole('button', { name: '结束剩余计划' }).click();
    await page.getByRole('heading', { name: '选择实验', exact: true }).waitFor();
    assert.equal(await flow(), null);
    assert.equal((await preferences()).externalRecordingConfirmed, false);
    // A slow probe from a discarded plan must not change the next one.
    await expand();
    await page.getByLabel('多轮 / 多素材', { exact: true }).check();
    await page.getByLabel('视频调控', { exact: true }).check();
    assert.equal(await duration.inputValue(), '3');
    await duration.selectOption('1');
    await page.evaluate(() => {
      window.holdProbes = true;
    });
    await step(/准备素材/);
    await page.waitForFunction(() => window.held.length > 0);
    await step(/保存脑电/);
    assert.equal(await reserve.isDisabled(), true);
    await step(/选择实验/);
    await expand();
    await page.getByLabel('每轮诱发视频数').selectOption('2');
    await page.evaluate(() => {
      window.holdProbes = false;
    });
    await step(/准备素材/);
    await ready.waitFor();
    const clips = await draw();
    assert.equal(clips.length, 8);
    await page.evaluate(() => window.held.forEach((done) => done()));
    await step(/核对并进入/);
    assert.deepEqual(await draw(), clips);
    await step(/选择实验/);
    await expand();
    await page.getByLabel('基线条件（自然恢复）', { exact: true }).check();
    assert.equal(await page.getByLabel('每轮调控素材数').count(), 0);
    await step(/准备素材/);
    await ready.waitFor();
    assert.equal((await draw()).length, 4);
    assert.equal(await ready.locator('li[title*="Calm"]').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'Verified sequence eligibility, redraw, per-round BDF reservation, locked continuation and cancellation with simulated IPC and metadata.',
    );
  } catch (failure) {
    console.error(errors, (await page.locator('body').innerText()).slice(0, 1500));
    await screenshot('failure');
    throw failure;
  } finally {
    await browser.close();
  }
}
run().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
