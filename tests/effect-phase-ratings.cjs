const assert = require('node:assert/strict');

// Keep the expected questionnaire independent of the application's item selector.
const questions = {
  诱发前: {
    phase: 'pre_induction',
    key: 'beforeIntensity',
    text: '观看前，此刻你的焦虑有多强？',
  },
  诱发后: {
    phase: 'baseline',
    key: 'afterVideoIntensity',
    text: '看完视频后，你现在感受到多强的焦虑？',
  },
  条件结束后: {
    phase: 'post',
    key: 'afterConditionIntensity',
    text: '本轮结束时，你此刻的焦虑程度如何？',
  },
};

async function assertAnxietyForm(dialog, phaseLabel) {
  const question = questions[phaseLabel];
  assert.deepEqual(await dialog.locator('fieldset legend').allTextContents(), [question.text]);
  const rows = await dialog.locator('fieldset').evaluateAll((groups) =>
    groups.map((group) =>
      Array.from(group.querySelectorAll('input[type=radio]'), (input) => [input.name, input.value]),
    ),
  );
  assert.deepEqual(rows, [['1', '2', '3', '4', '5', '6', '7'].map((v) => [question.key, v])]);
  const choices = dialog.getByRole('radio');
  assert.match(await choices.first().getAttribute('aria-label'), /1 完全没有$/);
  assert.match(await choices.last().getAttribute('aria-label'), /7 极其强烈$/);
  assert.equal(await dialog.locator('input:checked').count(), 0);
  assert.ok(await dialog.getByRole('button', { name: '提交评分' }).isDisabled());
  return question;
}

function assertAnxietyRecord(record, question, intensity) {
  const { phase, key } = question;
  assert.equal(record.phase, phase);
  assert.equal(record.scaleId, 'effect_emotion_probe_zh_v1');
  assert.deepEqual(record.rawAnswers, { ratings: { [key]: intensity }, timeframe: 'now' });
  assert.deepEqual(record.measuredDimensions, ['anxiety']);
  assert.deepEqual(record.dimensionScores, { anxiety: intensity });
}

async function assertResultRows(page, expected = ['焦虑']) {
  const result = page.getByRole('region', { name: '三次情绪评分' });
  await result.waitFor();
  assert.deepEqual(await result.locator('tbody th[scope="row"]').allTextContents(), expected);
  if (expected.length === 1) {
    assert.match(await result.innerText(), /探索性/);
  } else {
    assert.doesNotMatch(await result.innerText(), /探索性/);
  }
  return result;
}

module.exports = { assertAnxietyForm, assertAnxietyRecord, assertResultRows };
