// Run against a local preview with Playwright Core and Edge. All IPC is simulated.
const assert = require('node:assert/strict');
const { assertResultRows } = require('./effect-phase-ratings.cjs');
const { chromium } = require('playwright-core');

const userId = 'archive-preview';
const run = {
  runId: '00000000-0000-4000-8000-000000000073',
  userId,
  subjectId: 'sub-001',
  session: 2,
  kind: 'effect_evaluation',
  mode: 'formal',
  status: 'completed',
  emotion: 'anxiety',
  condition: 'natural_recovery',
  method: null,
  durationMinutes: 1,
  startedAt: '2026-11-13T14:25:15Z',
  endedAt: '2026-11-13T14:28:34Z',
  protocolVersion: 'deq_zh_state_12_v1',
  eventMappingVersion: 'biosemi_events_v1',
  externalRecordingConfirmedAt: null,
  expectedRecordingName: 'C:/preview/sub-001/eeg_recordings/sub-001_task-effect_run-01_eeg.bdf',
  bdfFiles: [],
};

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 800 },
      reducedMotion: 'reduce',
    });
    await page.addInitScript((record) => {
      localStorage.setItem(
        'tauri-eeg.currentUser',
        JSON.stringify({ id: record.userId, username: record.subjectId }),
      );
      window.archiveActions = [];
      window.archiveReads = 0;
      window.archiveFiles = null;
      window.__TAURI_INTERNALS__ = {
        invoke: async (command, args) => {
          switch (command) {
            case 'experiment_session_summary':
              window.summaryScope = args;
              return {path:'C:/preview/ses-02/summary', total:10, included:9, windows:603,completeEmotions:3};
            case 'experiment_list': {
              window.archiveReads++;
              if (args.userId !== record.userId) throw new Error('账号不符');
              if (window.failRefresh) throw new Error('读取实验记录失败');
              const history = Array.from({ length: 60 }, (_, index) => ({
                ...record,
                runId: 'previous-' + index,
                subjectId: 'earlier-' + index,
                expectedRecordingName: 'C:/preview/earlier-' + index + '.bdf',
                bdfFiles: [],
              }));
              return [record, ...history];
            }
            case 'experiment_associate_bdf':
              window.archiveActions.push({ command, args });
              if (window.holdAssociation) {
                await new Promise((resolve) => (window.releaseAssociation = resolve));
              }
              record.bdfFiles = args.bdfFiles;
              return record;
            case 'experiment_archive': {
              window.archiveActions.push({ command, args });
              if (window.holdArchive) {
                await new Promise((resolve) => (window.releaseArchive = resolve));
              }
              const state = window.analysisState || 'completed';
              const matched = state !== 'skipped';
              if (matched) record.bdfFiles = args.bdfFiles;
              return {
                run: { ...record },
                path: 'C:/preview/EEG数据集/derivatives/sub-001/ses-01/task-effectbaseline_run-02',
                bdfAudit: {
                  matched,
                  observed: matched ? 10 : 9,
                  expected: 10,
                  message: matched ? '卷内最短回零间隔 4 个采样点' : '第 9 个标记不符',
                },
                analysis: {
                  status: state,
                  epochCount: state === 'completed' ? 67 : undefined,
                  message: state === 'failed' ? '缺少本地 MNE 环境' : '已保存核对报告',
                },
              };
            }
            case 'plugin:dialog|open':
              return args.options.directory ? 'C:/preview/export' : window.archiveFiles;
            case 'experiment_export':
              window.archiveActions.push({ command, args });
              return {
                path: 'C:/preview/export/experiment-archive',
                bdfAudit: window.archiveAudit,
              };
            case 'trigger_status':
              return { connected: false, portName: null, activeRunId: null };
            case 'compute_regulation_effect':
              return {
                scaleId: 'deq_zh_state_12_v1',
                subjectId: record.subjectId,
                emotionChanges: ['anxiety', 'sadness', 'fear'].map((dimension) => ({
                  dimension,
                  preInduction: 2,
                  baseline: 3,
                  post: 2,
                  inductionChange: 1,
                  conditionChange: -1,
                })),
              };
            default:
              return [];
          }
        },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        convertFileSrc: (path) => path,
      };
    }, run);
    await page.goto(
      (process.env.ARCHIVE_UI_URL || 'http://127.0.0.1:1420') + '/experiment-settings',
    );
    const header = page.locator('summary').filter({ hasText: '导出日志' }).first();
    await header.focus();
    // The formal preparation matrix reads one snapshot before the history opens.
    const progressReads = await page.getByRole('region', {name:'Session 访视'}).count();
    if (progressReads) await page.getByRole('table',{name:/条件进度/}).waitFor();
    assert.equal(await page.evaluate(() => window.archiveReads), progressReads);
    await page.keyboard.press('Enter');
    const row = page
      .locator('summary')
      .filter({ has: page.getByText(run.subjectId, { exact: true }) });
    await row.waitFor();
    await page.waitForFunction(() => {
      const header = document.querySelector('details[open] time')?.closest('summary');
      return header && header.getBoundingClientRect().bottom <= innerHeight;
    });
    const records = page.getByRole('region', { name: '实验记录' });
    assert.equal(await page.evaluate(() => window.archiveReads), progressReads + 1);
    const summary = records.getByRole('region',{name:'Session 汇总'});
    const chooser = summary.getByLabel('汇总被试与 Session');
    assert.equal(await chooser.locator('option:checked').innerText(),'sub-001 · ses-02');
    await summary.getByRole('button',{name:'生成 Session 汇总'}).click();
    await summary.getByText(/纳入 9 次/).waitFor();
    await summary.getByText(/quality_control.csv/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.summaryScope),{userId,subjectId:'sub-001',session:2});
    for(const width of [390,800,1366]){
      await page.setViewportSize({width,height:800});
      assert(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    const search = records.getByRole('searchbox');
    assert.equal(await records.locator('time').count(), 20);
    assert.equal(await records.locator('[aria-label="BDF 归档"]').count(), 0);
    await records.getByRole('button', { name: '显示更多记录' }).click();
    assert.equal(await records.locator('time').count(), 40);
    await search.fill(' PREVIOUS-59 ');
    await records.getByText('earlier-59', { exact: true }).waitFor();
    await search.fill('missing');
    await records.getByText('未找到匹配的实验记录。').waitFor();
    await search.fill('SUB-001');
    await row.waitFor();
    assert.equal(await records.locator('time').count(), 1);
    assert.match(await row.innerText(), /BDF 待关联/);
    assert(
      !(await row.innerText()).includes(run.runId),
      'The collapsed row exposes a technical identifier',
    );
    await row.click();
    for (const width of [1366, 800, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await row.evaluate((el) => {
        const archive = el.closest('details').parentElement.closest('details');
        return (
          archive.scrollWidth <= archive.clientWidth + 1 &&
          document.documentElement.scrollWidth <= innerWidth
        );
      });
      assert(fits, 'Archive overflows at ' + width + 'px');
    }
    await page.evaluate(() => (window.holdAssociation = true));
    await page.getByRole('button', { name: '核验并关联本次 BDF' }).click();
    await page.waitForFunction(() => !!window.releaseAssociation);
    for (const name of ['刷新记录', '导出实验日志', '删除记录']) {
      assert(await records.getByRole('button', { name }).isDisabled(), name);
    }
    await page.evaluate(() => {
      window.holdAssociation = false;
      window.releaseAssociation();
    });
    await page.getByRole('button', { name: '重新选择 BDF 文件' }).waitFor();
    assert.match(await row.innerText(), /BDF 已关联/);
    await page.getByRole('button', { name: '导出实验日志' }).click();
    await page.getByText('C:/preview/export/experiment-archive', { exact: false }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.archiveActions), [
      {
        command: 'experiment_associate_bdf',
        args: { runId: run.runId, userId, bdfFiles: [run.expectedRecordingName] },
      },
      { command: 'experiment_export', args: { runId: run.runId, path: 'C:/preview/export' } },
    ]);
    const paths = [
      'C:/preview/sub-001/' + 'long_'.repeat(30) + 'part1.bdf',
      'C:/preview/sub-001/part2.bdf',
    ];
    await page.evaluate((value) => (window.archiveFiles = value), [...paths].reverse());
    const replace = records.getByRole('button', { name: '重新选择 BDF 文件' });
    await replace.click();
    const review = page.getByRole('dialog');
    await review.waitFor();
    for (const path of paths) await review.getByText(path, { exact: true }).waitFor();
    assert(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await review.getByRole('button', { name: '取消' }).click();
    await review.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.archiveActions.length), 2);
    await replace.click();
    await review.getByRole('button', { name: '上移第 2 卷' }).click();
    assert.deepEqual(await review.locator('li code').allTextContents(), paths);
    await review.getByRole('button', { name: '确认替换关联' }).click();
    await records.getByText('part2.bdf', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.archiveActions.at(-1).args), {
      runId: run.runId,
      userId,
      bdfFiles: paths,
    });
    for (const matched of [true, false]) {
      const audit = {
        matched,
        expected: 10,
        observed: matched ? 10 : 9,
        message: matched ? '全部标记一致' : '第 6 个标记不一致',
      };
      await page.evaluate((result) => (window.archiveAudit = result), audit);
      await records.getByRole('button', { name: '导出实验日志' }).click();
      const report = records
        .getByRole(matched ? 'status' : 'alert')
        .filter({ hasText: audit.message });
      await report.waitFor();
      assert.match(await report.innerText(), new RegExp('实际 ' + audit.observed + '.*预期 10'));
      await records.getByText('C:/preview/export/experiment-archive', { exact: false }).waitFor();
    }
    const archive = records.getByRole('button', { name: '核验并归档', exact: true });
    await page.evaluate(() => (window.holdArchive = true));
    await archive.click();
    await page.waitForFunction(() => !!window.releaseArchive);
    for (const name of ['归档中…', '刷新记录', '导出实验日志', '删除记录', '重新选择 BDF 文件']) {
      assert(await records.getByRole('button', { name }).isDisabled(), name);
    }
    await page.evaluate(() => {
      window.holdArchive = false;
      window.releaseArchive();
    });
    await records.getByText(/67 个窗口/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.archiveActions.at(-1)), {
      command: 'experiment_archive',
      args: { runId: run.runId, userId, bdfFiles: paths },
    });
    await row.click();
    await row.click();
    await records.getByText(/67 个窗口/).waitFor();
    await page.evaluate(() => {
      window.analysisState = 'skipped';
      window.archiveFiles = ['C:/preview/wrong.bdf'];
    });
    await replace.click();
    await review.getByRole('button', { name: '核验并归档', exact: true }).click();
    await records.getByRole('alert').filter({ hasText: '已跳过 MNE 分窗' }).waitFor();
    await records.getByText('part2.bdf', { exact: true }).waitFor();
    await page.evaluate(() => (window.analysisState = 'failed'));
    await archive.click();
    await records.getByRole('alert').filter({ hasText: '缺少本地 MNE 环境' }).waitFor();
    await page.evaluate(() => (window.failRefresh = true));
    await records.getByRole('button', { name: '刷新记录' }).click();
    await records.getByRole('alert').filter({ hasText: '读取实验记录失败' }).waitFor();
    assert.match(await row.innerText(), /BDF 已关联/);
    await page.evaluate((record) => {
      sessionStorage.setItem('biosemi.experimentPreferences.v1',JSON.stringify({mode:'formal',expectedRecordingName:'',externalRecordingConfirmed:false}));
      sessionStorage.setItem(
        'effectEvaluation.flowState.v1',
        JSON.stringify({
          version: 7,
          step: 5,
          preparedBy: record.userId,
          session:record.session,
          hardwareTest: true,
          subjectId: 'sub-01',
          runId: record.runId,
          runMode: 'formal',
          emotion: record.emotion,
          condition: record.condition,
          method: 'music',
          durationMinutes: 1,
          preInductionRecordId: 'deq-0',
          baselineRecordId: 'deq-1',
          postRecordId: 'deq-2',
          regulationStartedAtMs: null,
          regulationStartedAtMonotonicMs: null,
          regulationSkipped: false,
          eventLogStatus: 'saved',
          interrupted: false,
        }),
      );
    }, run);
    await page.goto(new URL('/effect-evaluation', page.url()).href);
    // A restored 12-item evaluation still has all three observed dimensions.
    await assertResultRows(page, ['焦虑', '悲伤', '恐惧']);
    const directExport = page.getByRole('button', { name: '导出实验日志' });
    const link = page.getByRole('button', { name: '核验并关联本次 BDF' });
    await link.waitFor();
    assert.equal(await page.evaluate(() => window.archiveReads), 1);
    assert.equal(await directExport.count(), 0);
    await link.click();
    await page.evaluate(() => {
      window.archiveAudit = {
        matched: true,
        expected: 10,
        observed: 10,
        message: '与本次记录一致',
      };
    });
    await directExport.click();
    await page.getByRole('status').filter({ hasText: '与本次记录一致' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '删除记录' }).count(), 0);
    assert.deepEqual(await page.evaluate(() => window.archiveActions.map((a) => a.args.runId)), [
      run.runId,
      run.runId,
    ]);
    await page.reload();
    await page.getByRole('button', { name: '核验并归档', exact: true }).click();
    await page.getByText(/67 个窗口/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.archiveActions), [
      {
        command: 'experiment_archive',
        args: { runId: run.runId, userId, bdfFiles: [run.expectedRecordingName] },
      },
    ]);
    for (const width of [390, 800, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      const area = page.getByRole('region', { name: 'BDF 归档' });
      assert(await area.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    }
    const saved=await page.evaluate(()=>sessionStorage.getItem('effectEvaluation.flowState.v1'));
    await page.getByRole('button',{name:'同一被试下一条件'}).click();
    await page.waitForURL('**/experiment-settings');
    assert.equal(await page.getByLabel('被试 ID',{exact:true}).inputValue(),'sub-01');
    assert.equal(await page.getByLabel('数据用途',{exact:true}).inputValue(),'test');
    await page.getByText(/前导零不同/).waitFor();
    const next = await page.evaluate(()=>JSON.parse(sessionStorage.getItem('effectEvaluation.flowState.v1')));
    assert.equal(next.runId,null);
    assert.equal(next.step,0);
    assert.equal(next.durationMinutes,1);
    assert.equal(next.hardwareTest,true);
    assert.equal(next.session,2);
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('biosemi.experimentPreferences.v1')).externalRecordingConfirmed),false);
    await page.getByRole('button',{name:'使用账号编号 sub-001'}).click();
    assert.equal(await page.getByLabel('被试 ID',{exact:true}).inputValue(),'sub-001');
    await page.evaluate(data=>sessionStorage.setItem('effectEvaluation.flowState.v1',data),saved);
    await page.goto(new URL('/effect-evaluation',page.url()).href);
    await page.getByRole('button',{name:'同一被试下一 Session'}).click();
    await page.waitForURL('**/experiment-settings');
    assert.equal(await page.getByLabel('访视编号',{exact:true}).inputValue(),'3');
    assert.equal(await page.getByLabel('被试 ID',{exact:true}).inputValue(),'sub-01');
    console.log(
      'Verified archive reads, BDF review, locks, one-click analysis and error recovery from history and results.',
    );
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
