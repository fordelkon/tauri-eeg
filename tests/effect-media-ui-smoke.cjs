// Edge + Vite development server, simulated IPC and a locally decoded induction clip.
// Include a settings revision as well as direct handoffs for per-run query counts.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { assertAnxietyForm, assertAnxietyRecord, assertResultRows } = require('./effect-phase-ratings.cjs');
const { checkMusicFixation } = require('./effect-music-fixation.cjs');

const origin = process.env.EFFECT_MEDIA_URL || 'http://127.0.0.1:1420';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

// Silent 8-bit mono PCM, so Edge really loads and plays the track.
function silentWav(seconds = 1) {
  const wav = Buffer.alloc(44 + 8000 * seconds);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  wav.fill(128, 44);
  return wav;
}

function prepare({ method, scenario }) {
  localStorage.setItem('tauri-eeg.currentUser', JSON.stringify({ id: 'qa', username: 'qa' }));
  localStorage.setItem('tauri-eeg.homeIntroPlayed.qa', 'true');
  if (scenario !== 'music-default') {
    const prepared = {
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
    };
    sessionStorage.setItem('effectEvaluation.flowState.v1', JSON.stringify(prepared));
  }

  const calls = (window.calls = []);
  const events = (window.events = []);
  const records = (window.records = []);
  const pendingTracks = (window.pendingTracks = []);
  window.nativeFullscreen = false;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    convertFileSrc: (path) => path,
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (cmd, args) => {
      calls.push({ cmd, args });
      switch (cmd) {
        case 'plugin:window|is_fullscreen':
          return window.nativeFullscreen;
        case 'plugin:window|set_fullscreen':
          window.nativeFullscreen = args.value;
          return;
        case 'get_agent_service_base_url':
          return location.origin;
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
        case 'get_music_service_health':
          return { device: 'cpu', modelLoaded: true };
        case 'generate_music':
          return new Promise((resolve, reject) => {
            pendingTracks.push((id) => {
              if (!id) return reject(new Error('模拟生成失败'));
              resolve({
                id,
                filePath: '/qa-' + id + '.wav',
                prompt: args.input.prompt,
                durationSeconds: args.input.duration,
                modelVersion: 'test',
                createdAt: new Date().toISOString(),
              });
            });
          });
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
            scaleId: 'effect_emotion_probe_zh_v1',
            emotionChanges: [{
              dimension: 'anxiety',
              preInduction: 4,
              baseline: 4,
              post: 4,
              inductionChange: 0,
              conditionChange: 0,
            }],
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
  const question = await assertAnxietyForm(form, phase);

  if (testDraft) {
    // Closing the form cannot discard the in-run draft.
    await form.locator(`input[name="${question.key}"][value="4"]`).click();
    await button(form, '返回').click();
    await form.waitFor({ state: 'hidden' });
    await button(page, '开始填写').click();
    await form.waitFor();
    assert.equal(await form.locator('input:checked').inputValue(), '4');
    await submit.click();
  } else {
    await form.locator('input[type="radio"]').first().focus();
    await page.keyboard.press('8');
    assert.ok(await submit.isDisabled());
    await page.keyboard.down('4');
    await page.keyboard.down('4');
    await page.keyboard.up('4');
    assert.equal(await form.locator('input:checked').count(), 1);
    assert.equal(await submit.evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press('Enter');
  }
  await form.waitFor({ state: 'hidden' });
  assertAnxietyRecord(await page.evaluate(() => window.records.at(-1)), question, 4);
}

async function requestAssistantTrack(page) {
  const prompt = 'piano, ambient instrumental, slow tempo, no vocals';
  const reply = {
    status: 'available',
    action: 'recommend_music',
    reason: '推荐慢速钢琴曲。',
    requiresConfirmation: true,
    params: {
      instrument: 'piano', style: 'ambient instrumental', details: 'slow tempo', duration: 60, prompt,
    },
  };
  let request;
  await page.route('**/agent/plan/stream', (route) => {
    request = route.request().postDataJSON();
    return route.fulfill({
      contentType: 'text/event-stream',
      body: 'event: response\ndata: ' + JSON.stringify(reply) + '\n\n',
    });
  });
  const rail = page.getByRole('region', { name: '实验助手聊天' });
  const shortcut = button(rail, '生成舒缓音乐');
  await button(page, '实验助手').click();
  await shortcut.waitFor();
  await button(page, '收起助手').click();
  await rail.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await shortcut.click();
  const confirm = button(rail.getByRole('alertdialog'), '确认');
  await confirm.waitFor();
  assert.equal(request.userInput, '生成舒缓音乐');
  assert.equal(request.phase, 'music_regulation');
  assert.ok(request.availableResources.musicGeneration);
  assert.equal(await page.evaluate(() => window.pendingTracks.length), 0);
  await confirm.click();
  await button(page, '取消等待').waitFor();
  await page.getByLabel('音乐调控准备与播放').getByText(prompt, { exact: true }).waitFor();
  assert.equal(await page.getByRole('combobox', { name: '长度' }).inputValue(), '60');
  const requests = await page.evaluate(() =>
    window.calls.filter(({ cmd }) => cmd === 'generate_music').map(({ args }) => args.input),
  );
  assert.deepEqual(requests, [{ userId: 'qa', username: 'qa', duration: 60, prompt }]);
}

async function requestManualTrack(page, scenario) {
  const testRetry = scenario === 'music-empty';
  const defaultDuration = scenario === 'music-default';
  const generate = button(page, '生成 WAV');
  const cancel = button(page, '取消等待');
  assert.ok(await generate.isDisabled());
  for (const [name, option] of [
    [/^乐器/, '钢琴'],
    [/^风格/, '氛围'],
  ]) {
    await page.getByRole('button', { name }).click();
    await page.getByText(option, { exact: true }).click();
    await button(page, '关闭标签编辑器').click();
  }
  const length = page.getByRole('combobox', { name: '长度', exact: true });
  if (defaultDuration) assert.equal(await length.inputValue(), '30');
  else await length.selectOption('15');
  if (testRetry) {
    await generate.click();
    await cancel.waitFor();
    await page.evaluate(() => window.pendingTracks[0](null));
    await page.getByRole('alert').filter({ hasText: '模拟生成失败' }).waitFor();
    await generate.click();
    await cancel.click();
  }
  await generate.click();
  await cancel.waitFor();
  const input = await page.evaluate(() =>
    window.calls.filter(({ cmd }) => cmd === 'generate_music').at(-1).args.input,
  );
  assert.deepEqual(input, {
    userId: 'qa',
    username: 'qa',
    duration: defaultDuration ? 30 : 15,
    prompt: 'piano, ambient instrumental, no vocals',
  });
}

async function generateTrack(page, scenario) {
  if (scenario === 'music-agent') await requestAssistantTrack(page);
  else await requestManualTrack(page, scenario);
  assert.equal(await page.evaluate(() => window.events.at(-1)), 'pre_scale_submit');
  await page.evaluate(() => window.pendingTracks.at(-1)('generated'));
  await button(page, '开始播放并计时').waitFor();
  // The cancelled generation finishes last. It must not replace the selected track.
  if (scenario === 'music-empty') await page.evaluate(() => window.pendingTracks[1]('cancelled'));
  const audio = page.getByLabel('音乐调控准备与播放').locator('audio');
  assert.equal(await audio.evaluate((el) => el.paused), true);
  assert.match(await audio.getAttribute('src'), /qa-generated\.wav$/);
  assert.equal(await page.evaluate(() => window.events.at(-1)), 'pre_scale_submit');
}

async function enterCondition(page, method, scenario) {
  await button(page, '开始播放视频').click();
  await page.waitForFunction(() => window.events.includes('anxiety_video_start'));
  await page.keyboard.press('Control+Shift+s');
  await rate(page, '诱发后');

  const timed = scenario === 'music-default';
  const generating = timed || ['music-empty', 'music-failed', 'music-agent'].includes(scenario);
  if (method === 'music') {
    const preselected = scenario === 'switch-to-music';
    await button(page, preselected ? '开始播放并计时' : '生成 WAV').waitFor();
    assert.equal(await page.evaluate(() => window.nativeFullscreen), false);
    assert.equal(await button(page, '进入全屏准备').count(), 0);
    assert.equal(await page.locator('video').count(), 0);
    const play = button(page, '开始播放并计时');
    if (generating) {
      await generateTrack(page, scenario);
    } else {
      if (!preselected) await button(page, '使用已有曲目').click();
      const track = button(page, '曲目 1');
      await track.click();
      await play.waitFor();
      await track.click();
      assert.ok(await play.isEnabled(), 'reselecting a ready track must not reset readiness');
    }
    assert.equal(await button(page, '开始调控').count(), 0);
    assert.doesNotMatch(await page.locator('body').innerText(), /secret|private|qa-track/);
    await play.click();
  } else {
    await button(page, '进入全屏准备').click();
    await button(page, '开始播放视频').click();
  }
  await page.waitForFunction((m) => window.events.includes(m + '_regulation_start'), method);
  if (scenario === 'music-agent') {
    await page.getByRole('region', { name: '实验助手聊天' }).waitFor({ state: 'hidden' });
  }
  if (method === 'music') {
    const starts = await page.evaluate(() =>
      window.calls
        .filter(
          ({ cmd, args }) =>
            cmd === 'experiment_event' && args.input.event.endsWith('_regulation_start'),
        )
        .map(({ args }) => [args.input.mediaId, args.input.source]),
    );
    assert.deepEqual(starts, [[generating ? 'generated' : 'secret-track', 'html_audio_playing']]);
    await checkMusicFixation(page, timed);
  } else {
    await page.keyboard.press('Control+Shift+s');
  }
  await rate(page, '条件结束后');
  await assertResultRows(page);
  await page.waitForFunction(() => window.events.includes('post_scale_submit'));
  const conditionEvents = [
    method + '_regulation_start',
    ...(timed ? [] : ['trial_skip']),
    method + '_regulation_end',
    'post_scale_start',
    'post_scale_submit',
  ];
  assert.deepEqual(
    await page.evaluate(() => window.events.slice(window.events.indexOf('pre_scale_submit') + 1)),
    conditionEvents,
  );
  if (timed) await page.getByRole('heading', { name: '查看前后记录' }).waitFor();
}

async function prepareMusicPlan(page, revising) {
  await page.goto(origin + '/experiment-settings');
  const expand = () => page.locator('summary').filter({ hasText: '研究者配置' }).click();
  const music = page.getByRole('radio', { name: '音乐调控' });
  await expand();
  if (revising) {
    assert.ok(await page.getByRole('radio', { name: '视频调控' }).isChecked());
    await music.check();
    await button(page.getByRole('navigation', { name: '主导航' }), '效果评价').click();
    await button(page, '前往实验设置').waitFor();
    assert.equal(await button(page, '填写观看前感受').count(), 0);
    await button(page, '前往实验设置').click();
    await expand();
    assert.ok(await music.isChecked(), '更改手段后不能恢复上次的视频调控');
  } else {
    await page.getByLabel('被试 ID', { exact: true }).fill('qa');
    assert.ok(await page.getByRole('radio', { name: /自然恢复/ }).isChecked());
    await page.getByRole('radio', { name: '调控条件', exact: true }).check();
    assert.ok(await music.isChecked(), '单轮调控默认使用音乐');
  }
  assert.equal(await page.getByRole('combobox', { name: /条件时长/ }).inputValue(), revising ? '1' : '0.5');
  const step = (name) =>
    page.getByRole('navigation', { name: '实验准备步骤' }).getByRole('button', { name }).click();
  await step(/准备素材/);
  const materials = await page.getByLabel('准备素材', { exact: true }).innerText();
  assert.match(materials, /诱发视频/);
  assert.doesNotMatch(materials, /视频调控/);
  if (revising) {
    await button(page, '提前选曲').click();
    await page.getByLabel('提前选曲',{exact:true}).selectOption('secret-track');
    await page.getByText(/音频已就绪/).waitFor();
    assert.equal(await page.locator('audio').evaluate(a => a.paused),true);
  }
  await step(/核对并进入/);
  const review = page.getByLabel('核对并进入', { exact: true });
  assert.match(await review.innerText(), /音乐调控/);
  await button(review, '进入效果评价').click();
  await page.waitForURL('**/effect-evaluation');
  await button(page, '填写观看前感受').waitFor();
  assert.match(await page.getByLabel('当前任务').innerText(), /音乐调控/);
}

async function checkScenario(browser, scenario) {
  const method = scenario.startsWith('video') ? 'video' : 'music';
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const timed = scenario === 'music-default';
  await page.route('**/qa-*.wav', (route) =>
    route.fulfill({ body: silentWav(timed ? 30 : 1), contentType: 'audio/wav' }),
  );
  await page.route('**/broken.mp4', (route) => route.abort());
  const revising = scenario === 'switch-to-music';
  await page.addInitScript(prepare, { method: revising ? 'video' : method, scenario });
  if (revising || timed) {
    if (revising) await page.setViewportSize({ width: 1440, height: 900 });
    await prepareMusicPlan(page, revising);
  } else await page.goto(origin + '/effect-evaluation');
  const start = button(page, '填写观看前感受');
  const blocked = scenario === 'video-empty';
  if (blocked) await page.getByText(/无法开始视频调控/).waitFor();
  else await start.waitFor();
  assert.doesNotMatch(
    await page.locator('body').innerText(),
    /secret|private|anxiety_vid|焦虑|抑郁|恐惧/,
  );
  const before = await page.evaluate(() => window.calls);
  assert.equal(before.filter(({ cmd }) => cmd === 'experiment_start').length, 0);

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
      await enterCondition(page, method, scenario);
    }
  }
  const calls = await page.evaluate(() => window.calls);
  const count = (name) => calls.filter(({ cmd }) => cmd === name).length;
  if (!revising && !timed) assert.equal(count('load_paradigm_video_library'), 1);
  assert.equal(count('list_music_history'), revising ? 2 : method === 'music' ? 1 : 0);
  if (method === 'music') {
    assert.deepEqual(calls.find(({ cmd }) => cmd === 'list_music_history').args, {
      userId: 'qa',
      limit: 8,
    });
  }
  assert.equal(count('experiment_start'), blocked ? 0 : 1);
  if (!blocked) {
    const run = calls.find(({ cmd }) => cmd === 'experiment_start').args.input;
    assert.equal(run.method, method);
    assert.equal(run.durationMinutes, timed ? 0.5 : 1);
  }
  if (timed) {
    assert.equal(count('generate_music'), 1);
    assert.equal(count('experiment_finish'), 1);
    assert.equal(count('experiment_abort'), 0);
    const scores = calls.filter(({ cmd }) => cmd === 'save_scale_record');
    assert.deepEqual(scores.map(({ args }) => [args.input.phase, args.input.durationMinutes]), [
      ['pre_induction', 0.5],
      ['baseline', 0.5],
      ['post', 0.5],
    ]);
    const time = (event) =>
      calls.find(({ cmd, args }) => cmd === 'experiment_event' && args.input.event === event)
        .args.input.softwareTimeMs;
    const elapsed = time('music_regulation_end') - time('music_regulation_start');
    assert.ok(elapsed >= 29900 && elapsed < 35000, '音乐调控实际计时 ' + elapsed + ' ms');
    console.log('Music window (ms):', elapsed);
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Passed:', scenario);
}

async function run() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    for (const scenario of [
      'switch-to-music',
      'music-agent',
      'music-empty',
      'music-failed',
      'music',
      'video-empty',
      'video',
      'video-broken',
      'music-default',
    ]) {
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
