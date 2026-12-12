// Edge + Vite development server, simulated IPC and a locally decoded induction clip.
// Start at the same handoff as the preparation wizard to isolate per-run query counts.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const origin = process.env.EFFECT_MEDIA_URL || 'http://127.0.0.1:1420';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

// One second of silent 8-bit mono PCM, so Edge really loads, plays and loops the track.
function silentWav() {
  const wav = Buffer.alloc(8044);
  wav.write('RIFF');
  wav.writeUInt32LE(8036, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(8000, 40);
  wav.fill(128, 44);
  return wav;
}

function prepare({ method, scenario }) {
  localStorage.setItem('tauri-eeg.currentUser', JSON.stringify({ id: 'qa', username: 'qa' }));
  localStorage.setItem('tauri-eeg.homeIntroPlayed.qa', 'true');
  sessionStorage.setItem(
    'effectEvaluation.flowState.v1',
    JSON.stringify({
      version: 7,
      step: 1,
      subjectId: 'qa',
      emotion: 'anxiety',
      method,
      condition: 'regulation',
      durationMinutes: 1,
      preInductionRecordId: null,
      baselineRecordId: null,
      postRecordId: null,
      regulationStartedAtMs: null,
      regulationSkipped: false,
      runId: null,
      runMode: 'rehearsal',
      interrupted: false,
      regulationStartedAtMonotonicMs: null,
      eventLogStatus: 'not-started',
    }),
  );

  const calls = (window.calls = []);
  const events = (window.events = []);
  const records = (window.records = []);
  window.__TAURI_INTERNALS__ = {
    convertFileSrc: (path) => path,
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      switch (cmd) {
        case 'trigger_status':
          return { connected: false, activeRunId: null };
        case 'load_paradigm_video_library': {
          const clip = {
            videoId: 'secret-video',
            fileName: 'private.mp4',
            absolutePath:
              scenario === 'video-broken'
                ? '/broken.mp4'
                : '/video_paradigm/Anxiety/anxiety_vid01.mp4',
          };
          return {
            rootPath: 'qa',
            valid: true,
            anxiety: [clip],
            depression: [],
            fear: [],
            calm: scenario === 'video-empty' ? [] : [{ ...clip, videoId: 'secret-regulation' }],
          };
        }
        case 'list_music_history':
          if (scenario === 'music-failed') throw new Error('private-error');
          return scenario === 'music-empty'
            ? []
            : [{ id: 'secret-track', filePath: '/qa-track.wav', prompt: 'private prompt' }];
        case 'experiment_start':
          return { runId: 'qa-run' };
        case 'experiment_event':
          events.push(args.input.event);
          return { result: 'rehearsal' };
        case 'save_scale_record':
          records.push(args.input);
          return { id: args.input.phase };
        case 'compute_regulation_effect':
          return {
            emotionChanges: ['anxiety', 'sadness', 'fear'].map((dimension) => ({
              dimension,
              preInduction: 4,
              baseline: 4,
              post: 4,
              inductionChange: 0,
              conditionChange: 0,
            })),
          };
        case 'experiment_list':
        case 'list_effect_history':
        case 'trigger_list_ports':
          return [];
        default:
          return {};
      }
    },
  };
}

async function rate(page, phase, testDraft = false) {
  const form = page.getByRole('dialog', { name: '此刻的情绪感受' });
  await form.getByText(phase, { exact: true }).waitFor();
  const submit = button(form, '提交评分');
  assert.ok(await submit.isDisabled());
  assert.equal(await form.locator('input:checked').count(), 0);

  // Answer out of order. Closing the form cannot discard the in-run draft.
  await form.locator('input[name="dread"][value="4"]').click();
  if (testDraft) {
    await button(form, '返回').click();
    await form.waitFor({ state: 'hidden' });
    await button(page, '开始填写').click();
    await form.waitFor();
    assert.equal(await form.locator('input:checked').count(), 1);
  }

  const focused = () => page.evaluate(() => document.activeElement.name);
  await button(form, '定位未填项').click();
  assert.equal(await focused(), 'scared');
  await page.keyboard.down('4');
  await page.keyboard.down('4');
  await page.keyboard.up('4');
  await page.keyboard.press('8');
  assert.equal(await focused(), 'sad');
  assert.equal(await form.locator('input:checked').count(), 2);
  await form.locator('input[name="lonely"][value="1"]').focus();
  await page.keyboard.press('4');
  assert.equal(await focused(), 'sad');
  for (let index = 0; index < 9; index++) await page.keyboard.press('4');
  assert.equal(await form.locator('input:checked').count(), 12);
  assert.equal(await submit.evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await form.waitFor({ state: 'hidden' });
  const answers = await page.evaluate(() => window.records.at(-1).rawAnswers.deq);
  assert.deepEqual(Object.values(answers), Array(12).fill(4));
}

async function enterCondition(page, method) {
  await button(page, '开始播放视频').click();
  await page.waitForFunction(() => window.events.includes('anxiety_video_start'));
  await page.keyboard.press('Control+Shift+s');
  await rate(page, '诱发后');

  if (method === 'music') {
    const track = button(page, '曲目 1');
    const play = button(page, '开始播放并计时');
    await track.click();
    await play.waitFor();
    await track.click();
    assert.ok(await play.isEnabled(), 'reselecting a ready track must not reset readiness');
    assert.equal(await button(page, '开始调控').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /secret|private|qa-track/);
    await play.click();
  } else {
    await button(page, '进入全屏准备').click();
    await button(page, '开始播放视频').click();
  }
  await page.waitForFunction((m) => window.events.includes(m + '_regulation_start'), method);
  if (method === 'music') {
    await button(page, '跳过剩余时长…').click();
    await button(page, '确认跳过并进入复测').click();
  } else {
    await page.keyboard.press('Control+Shift+s');
  }
  await rate(page, '条件结束后');
  await page.waitForFunction(() => window.events.includes('post_scale_submit'));
  assert.deepEqual(await page.evaluate(() => window.events.slice(-5)), [
    method + '_regulation_start',
    'trial_skip',
    method + '_regulation_end',
    'post_scale_start',
    'post_scale_submit',
  ]);
}

const blockers = {
  'video-empty': /无法开始视频调控/,
  'music-empty': /当前账号没有可播放的音乐/,
  'music-failed': /音乐记录读取失败/,
};

async function checkScenario(browser, scenario) {
  const method = scenario.startsWith('video') ? 'video' : 'music';
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/qa-track.wav', (route) =>
    route.fulfill({ body: silentWav(), contentType: 'audio/wav' }),
  );
  await page.route('**/broken.mp4', (route) => route.abort());
  await page.addInitScript(prepare, { method, scenario });
  await page.goto(origin + '/effect-evaluation');
  const start = button(page, '填写观看前感受');
  const blocked = blockers[scenario];
  if (blocked) await page.getByText(blocked).waitFor();
  else await start.waitFor();
  assert.doesNotMatch(
    await page.locator('body').innerText(),
    /secret|private|anxiety_vid|焦虑|抑郁|恐惧/,
  );
  const before = await page.evaluate(() => window.calls);
  assert.equal(before.filter(({ cmd }) => cmd === 'experiment_start').length, 0);
  if (method === 'music') {
    assert.deepEqual(before.find(({ cmd }) => cmd === 'list_music_history').args, {
      userId: 'qa',
      limit: 8,
    });
  }

  if (blocked) {
    assert.equal(await start.count(), 0);
  } else {
    await start.click();
    await rate(page, '诱发前', true);
    if (scenario === 'video-broken') {
      await page.waitForFunction(() => window.calls.some(({ cmd }) => cmd === 'experiment_abort'));
      await page.getByRole('heading', { name: '实验已中断' }).waitFor();
      assert.equal(await button(page, '重试加载素材').count(), 0);
      assert.equal(await button(page, '开始播放视频').count(), 0);
      assert.deepEqual(await page.evaluate(() => window.events), [
        'pre_induction_scale_start',
        'pre_induction_scale_submit',
        'playback_error',
      ]);
    } else {
      await enterCondition(page, method);
    }
  }
  const calls = await page.evaluate(() => window.calls);
  const count = (name) => calls.filter(({ cmd }) => cmd === name).length;
  assert.equal(count('load_paradigm_video_library'), 1);
  assert.equal(count('list_music_history'), method === 'music' ? 1 : 0);
  assert.equal(count('experiment_start'), blocked ? 0 : 1);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Passed:', scenario);
}

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (const scenario of [...Object.keys(blockers), 'music', 'video', 'video-broken']) {
      await checkScenario(browser, scenario);
    }
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
