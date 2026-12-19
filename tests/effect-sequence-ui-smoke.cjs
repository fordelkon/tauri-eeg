// Real Edge media decoding, simulated IPC. Point EFFECT_SEQUENCE_URL at Vite dev.
// --formal uses a full one-minute condition with no skip, and a fresh BDF gate.
// Local v1 library paths are served by Vite; no serial device or database is used.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { assertAnxietyForm, assertAnxietyRecord, assertResultRows } = require('./effect-phase-ratings.cjs');
const origin = process.env.EFFECT_SEQUENCE_URL || 'http://127.0.0.1:1420';
const formal = process.argv.includes('--formal');
const fullFirstInduction = process.argv.includes('--full-first-induction');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

function wav() {
  const bytes = Buffer.alloc(44 + 32 * 8000, 128);
  bytes.fill(0, 0, 44);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

function prepare(mediaOrigin) {
  localStorage.setItem('tauri-eeg.currentUser', JSON.stringify({ id: 'qa', username: 'sub-001' }));
  localStorage.setItem('paradigm.libraryRootPath', 'C:/clips');
  const events = (window.events = []);
  const runs = (window.runs = []);
  const scales = (window.scales = []);
  const closed = (window.closedRuns = []);
  let files = 0;
  const list = (prefix, dir) =>
    Array.from({ length: 4 }, (_, i) => {
      const fileName = prefix + '_vid0' + (i + 1) + '.mp4';
      return {
        videoId: prefix + i,
        fileName,
        absolutePath: '/video_paradigm/' + dir + '/' + fileName,
      };
    });
  const library = {
    valid: true,
    problems: [],
    readinessWarnings: [],
    rootPath: 'C:/clips',
    anxiety: list('anxiety', 'Anxiety'),
    calm: list('calm', 'Calm/scenery'),
    fear: [],
    depression: [],
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    convertFileSrc: (path) => (path.endsWith('.mp4') ? mediaOrigin + path : path),
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (cmd, args) => {
      switch (cmd) {
        case 'trigger_status':
          return { activeRunId: null, connected: true, tested: true, portName: 'COM7' };
        case 'trigger_list_ports':
          return [];
        case 'load_paradigm_video_library':
          return library;
        case 'list_music_history':
          return Array.from({ length: 4 }, (_, i) => ({
            id: 'track' + i,
            filePath: '/qa-' + i + '.wav',
          }));
        case 'reserve_bdf_destination':
          return { path: 'C:/qa/run-' + ++files + '.bdf' };
        case 'experiment_start':
          runs.push(args.input);
          return { runId: 'run-' + runs.length };
        case 'experiment_event':
          events.push(args.input);
          return { result: 'written' };
        case 'experiment_abort':
        case 'experiment_finish':
          closed.push([args.runId, cmd]);
          return {};
        case 'save_scale_record':
          scales.push(args.input);
          return { id: 'scale-' + scales.length };
        case 'compute_regulation_effect':
          return {
            scaleId: 'effect_emotion_probe_zh_v1',
            emotionChanges: [{
              dimension: 'anxiety',
              preInduction: 3,
              baseline: 3,
              post: 3,
              inductionChange: 0,
              conditionChange: 0,
            }],
          };
        case 'experiment_list':
          return runs.map((r, i) => ({
            ...r,
            runId: 'run-' + (i + 1),
            status: 'completed',
            bdfFiles: [],
            protocolVersion: 'effect_sequence_v2',
          }));
        case 'plugin:dialog|save':
          return 'C:/qa/group.csv';
        case 'export_effect_report':
          window.exportInput = args.input;
          return { path: args.input.path, bytes: 100, exportedRounds: runs.length };
        default:
          return {};
      }
    },
  };
}

async function rate(page, phase) {
  const dialog = page.getByRole('dialog', { name: '此刻的情绪感受' });
  await dialog.getByText(phase, { exact: true }).waitFor({ timeout: 42000 });
  const question = await assertAnxietyForm(dialog, phase);
  const submit = button(dialog, '提交评分');
  await dialog.locator('input[type="radio"]').first().focus();
  await page.keyboard.press('3');
  assert.equal(await dialog.locator('input:checked').count(), 1);
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  assertAnxietyRecord(await page.evaluate(() => window.scales.at(-1)), question, 3);
}

async function phase(page, round, name, method) {
  const music = name === 'condition' && method === 'music';
  const screen = page.getByRole('dialog', { name: music ? '音乐呈现' : '视频呈现' });
  const play = button(screen, music ? '开始播放音乐' : '开始播放视频');
  const fullClips = fullFirstInduction && round === 1 && name === 'induction';
  await play.click();
  for (let i = 0; i < 2; i++) {
    const id = 'run-' + round + ':' + name + ':' + i;
    await page.waitForFunction(
      (id) => window.events.some((e) => e.phaseInstanceId === id && e.event.endsWith('_start')),
      id,
      { timeout: fullClips ? 110000 : 42000 },
    );
    const active = screen.locator('[data-active=true]');
    assert.equal(await active.count(), 1);
    assert.equal(await active.evaluate((node) => node.loop), false);
    assert.equal((await screen.innerText()).trim(), '');
    assert.equal(await screen.locator('[data-preload=true]').count(), 1 - i);
    if(fullClips) {
      if(i===1) await screen.waitFor({state:'hidden',timeout:110000});
      continue;
    }
    await page.keyboard.press('Control+Shift+s');
    if (formal) {
      await page.waitForTimeout(120);
      assert.equal(
        await page.evaluate(
          (id) => window.events.filter((e) => e.phaseInstanceId === id).length,
          id,
        ),
        1,
      );
      // Accelerate only the induction videos. The condition runs in real time.
      if (name === 'induction')
        await active.evaluate((el) => {
          el.currentTime = el.duration - 0.3;
        });
    }
  }
}

async function run(browser, method) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(18000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(prepare, process.env.EFFECT_VIDEO_ORIGIN || '');
  await page.route('**/qa-*.wav', (route) =>
    route.fulfill({ body: wav(), contentType: 'audio/wav' }),
  );
  const step = (name) =>
    page
      .getByRole('navigation', { name: '实验准备步骤' })
      .getByRole('button', { name: new RegExp(name) })
      .click();
  const enter = button(page.getByLabel('核对并进入', { exact: true }), '进入效果评价');
  const record = async () => {
    await step('保存脑电');
    await button(page, '准备并复制正式 BDF 路径').click();
    const check = page.getByLabel('我已在 ActiView 启动本次 BDF 保存');
    assert.ok(!(await check.isChecked()));
    await check.check();
  };
  try {
    await page.goto(origin + '/experiment-settings');
    await page.locator('summary').filter({ hasText: '研究者配置' }).click();
    await page.getByText('多轮 / 多素材', { exact: true }).click();
    await page.getByLabel('每轮诱发视频数', { exact: true }).selectOption('2');
    await page.getByText('调控条件', { exact: true }).click();
    if (method === 'video') await page.getByRole('radio', { name: '视频调控' }).check();
    if (formal) {
      if (await page.getByLabel('模式', { exact: true }).count())
        await page.getByLabel('模式', { exact: true }).selectOption('formal');
      await record();
    }
    await step('核对并进入');
    await page.getByLabel('本次素材计划').waitFor();
    if (process.env.SEQUENCE_IMAGES) {
      await page.getByLabel('本次素材计划').scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.SEQUENCE_IMAGES + '/' + method + '-overview.png' });
    }
    await enter.click();
    for (let round = 1; round <= 2; round++) {
      await button(page, '填写观看前感受').click();
      await rate(page, '诱发前');
      await phase(page, round, 'induction', method);
      await rate(page, '诱发后');
      await phase(page, round, 'condition', method);
      await rate(page, '条件结束后');
      await assertResultRows(page);
      await page.getByLabel('本组实验进度').waitFor();
      if (process.env.SEQUENCE_IMAGES && round === 1) {
        await page.getByLabel('本组实验进度').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: process.env.SEQUENCE_IMAGES + '/' + method + '-progress.png',
        });
      }
      if (round === 1) {
        if (formal) {
          await button(page, '导出本组已完成轮次（CSV）').click();
          await page.getByText(/已导出本组 1 \/ 2 轮/).waitFor();
          assert.deepEqual(await page.evaluate(() => window.exportInput), {
            kind: 'series',
            userId: 'qa',
            runId: 'run-1',
            path: 'C:/qa/group.csv',
          });
          await button(page, '准备第 2 轮 BDF').click();
          await step('核对并进入');
          assert.ok(await enter.isDisabled());
          await record();
          await step('核对并进入');
          await enter.click();
        } else await button(page, '继续第 2 轮').click();
      }
    }
    const snapshot = await page.evaluate(() => ({
      runs: window.runs,
      events: window.events,
      scales: window.scales,
      closed: window.closedRuns,
    }));
    const { runs, events, scales, closed } = snapshot;
    assert.deepEqual(
      runs.map((r) => r.materials.round),
      [1, 2],
    );
    assert.equal(runs[0].materials.seriesId, runs[1].materials.seriesId);
    assert.equal(runs[0].materials.protocol, 'effect_sequence_v2');
    if (formal) assert.notEqual(runs[0].expectedRecordingName, runs[1].expectedRecordingName);
    assert.equal(
      new Set(
        runs.flatMap((r) =>
          [...r.materials.induction, ...r.materials.regulation].map((m) => m.path),
        ),
      ).size,
      8,
    );
    assert.equal(new Set(events.map((e) => e.eventId)).size, events.length);
    for (const [i, r] of runs.entries()) {
      const id = 'run-' + (i + 1);
      assert.equal(r.method, method);
      assert.equal(r.mode, formal ? 'formal' : 'rehearsal');
      assert.deepEqual(
        scales.filter((s) => s.experimentRunId === id).map((s) => s.phase),
        ['pre_induction', 'baseline', 'post'],
      );
      const rows = events.filter((e) => e.runId === id);
      assert.equal(rows.filter((e) => e.event === 'trial_skip').length, formal ? 0 : fullFirstInduction && i===0 ? 2 : 4);
      assert.deepEqual(
        rows.filter((e) => e.event !== 'trial_skip').map((e) => e.event),
        [
          'pre_induction_scale_start',
          'pre_induction_scale_submit',
          'anxiety_video_start',
          'induction_video_end',
          'anxiety_video_start',
          'induction_video_end',
          'pre_scale_start',
          'pre_scale_submit',
          method + '_regulation_start',
          method + '_regulation_end',
          method + '_regulation_start',
          method + '_regulation_end',
          'post_scale_start',
          'post_scale_submit',
        ],
      );
      for (const [kind, clips] of [
        ['induction', r.materials.induction],
        ['condition', r.materials.regulation],
      ]) {
        clips.forEach((clip, j) => {
          const edges = rows.filter((row) => row.phaseInstanceId === id + ':' + kind + ':' + j);
          const fullClip = fullFirstInduction && i===0 && kind==='induction';
          const skipped=!formal && !fullClip;
          assert.equal(edges.length, skipped ? 3 : 2);
          assert.ok(edges.every((e) => e.mediaId === clip.mediaId));
          const end = edges[edges.length - 1].details;
          assert.equal(edges[0].details.path, clip.path);
          assert.equal(end.index, j);
          assert.equal(end.skipped, skipped);
          if(fullClip) {
            console.log(clip.mediaId, 'duration (ms)',end.media.durationMs,'elapsed (ms)',end.elapsedMs);
            assert.ok(end.elapsedMs>=end.media.durationMs-1500);
          }
          assert.equal(
            end.media.reason,
            skipped ? 'rehearsal_skip' : kind === 'condition' ? 'slot' : 'ended',
          );
          assert.ok(end.media.durationMs > 0);
          if (kind === 'condition' && formal) assert.ok(edges[1].details.elapsedMs >= 30000);
        });
      }
      assert.deepEqual(closed[i], [id, formal ? 'experiment_finish' : 'experiment_abort']);
    }
    assert.deepEqual(errors, []);
    console.log(
      method,
      formal ? 'formal' : 'rehearsal',
      'verified two runs, 8 clips, 6 single-item ratings,',
      events.length,
      'software events. Simulated IPC.',
    );
  } catch (error) {
    console.error(
      method,
      errors,
      await page.locator('body').innerText(),
      await page.evaluate(() => window.events?.slice(-2)),
    );
    throw error;
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const methods = process.env.EFFECT_METHOD ? [process.env.EFFECT_METHOD] : ['video', 'music'];
    for (const method of methods) await run(browser, method);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
