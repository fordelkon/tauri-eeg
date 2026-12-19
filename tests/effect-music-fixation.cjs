const assert = require('node:assert/strict');

async function checkMusicFixation(page, timed) {
  const screen = page.getByRole('dialog', { name: '音乐调控，请注视中央十字' });
  await screen.waitFor();
  assert.equal(await page.evaluate(() => window.nativeFullscreen), true);
  assert.equal((await screen.innerText()).trim(), '');
  assert.equal(await screen.locator('button, [role="progressbar"], video, audio[controls]').count(), 0);
  const { width, height } = page.viewportSize();
  assert.deepEqual(await screen.boundingBox(), { x: 0, y: 0, width, height });
  const appearance = await screen.evaluate((element) => {
    const { backgroundColor, cursor } = getComputedStyle(element);
    const cross = element.querySelector('span[aria-hidden="true"]');
    const { x, y, width, height } = cross.getBoundingClientRect();
    const strokes = ['::before', '::after'].map((side) => {
      const style = getComputedStyle(cross, side);
      return [parseFloat(style.width), parseFloat(style.height)];
    });
    return { backgroundColor, cursor, center: [x + width / 2, y + height / 2], strokes };
  });
  assert.equal(appearance.backgroundColor, 'rgb(0, 0, 0)');
  assert.equal(appearance.cursor, 'none');
  assert.deepEqual(appearance.center, [width / 2, height / 2]);
  assert.ok(appearance.strokes.some(([w, h]) => w > h && h > 0));
  assert.ok(appearance.strokes.some(([w, h]) => h > w && w > 0));

  if (!timed) await page.keyboard.press('Control+Shift+s');
  await page.getByRole('dialog', { name: '此刻的情绪感受' })
    .getByText('条件结束后', { exact: true }).waitFor({ timeout: timed ? 42000 : 5000 });
  assert.equal(await screen.count(), 0);
  assert.equal(await page.locator('audio').count(), 0);
  assert.equal(await page.evaluate(() => window.nativeFullscreen), false);
}

module.exports = { checkMusicFixation };
