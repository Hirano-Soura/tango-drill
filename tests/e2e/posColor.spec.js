// 品詞の色(T-5.11。新LP版から移した)を画面で通す。品詞と色の鍵の対応と、色の値の宣言の揃い方は tests/core/posColor.test.js が見る。
// ここでは、単語帳の各語の左端と学習の問題カードの上端の帯が、その語の品詞の色(CSS 変数 --pos-<鍵>)になること、
// 品詞の印に色が付くこと、4 択の選択肢には付かないことを、明るいテーマと暗いテーマで見る。
import { test, expect } from '@playwright/test';
import { seedBook, tab, fits, openAllFolds } from './helpers.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */

/** @type {import('../../core/book.js').Book} */
const BOOK = {
  words: [
    { en: 'dog', pos: '名', ja: '犬' },
    { en: 'run', pos: '動', trans: 'vt/vi', ja: '走る、経営する' },
    { en: 'fast', pos: '形/副', ja: '(形)速い ／ (副)速く' },
    { en: 'in advance', pos: '副詞句', kind: 'phrase', ja: '前もって' },
    { en: 'hello', pos: '', ja: 'こんにちは' },
  ],
  added: { 'dog|名': '2026-12-19', 'run|動': '2026-12-19', 'fast|形/副': '2026-12-19', 'in advance|副詞句': '2026-12-19', 'hello|': '2026-12-19' },
  records: { hist: {}, self: {}, last: {}, log: {} },
  starred: [],
};

/** 見出し語 → 帯の色の鍵 */
const KEYS = /** @type {Record<string, string[]>} */ ({ dog: ['n'], run: ['v'], fast: ['adj', 'adv'], 'in advance': ['adv'], hello: ['none'] });

/**
 * CSS 変数の色を rgb(…) にして返す。
 * @param {Page} page
 * @param {string} key
 */
const colorOf = (page, key) => page.evaluate((k) => {
  const i = document.createElement('i');
  i.style.color = `var(--pos-${k})`;
  document.body.append(i);
  const c = getComputedStyle(i).color;
  i.remove();
  return c;
}, key);

/**
 * 帯(::before)の色と、グラデーションの画像。
 * @param {Locator} loc
 */
const stripeOf = (loc) => loc.evaluate((el) => {
  const s = getComputedStyle(el, '::before');
  return { color: s.backgroundColor, image: s.backgroundImage, content: s.content };
});

/**
 * 帯が、その語の品詞の色になっていること(品詞が 2 つなら、両方の色が等分の並びに入っていること)。
 * @param {Page} page
 * @param {Locator} loc
 * @param {string} en
 */
async function expectStripe(page, loc, en) {
  const keys = KEYS[en];
  const s = await stripeOf(loc);
  expect(s.content, `${en} の帯`).not.toBe('none');
  if (keys.length === 1) {
    expect(s.color, `${en} の帯の色`).toBe(await colorOf(page, keys[0]));
  } else {
    expect(s.image, `${en} の帯`).toContain('linear-gradient');
    for (const k of keys) expect(s.image, `${en} の帯の ${k}`).toContain(await colorOf(page, k));
  }
}

test('単語帳: 各語の左端の帯と品詞の印が、その語の品詞の色になる(品詞が 2 つなら 2 色・句は元の品詞・品詞なしは無彩色)', async ({ page }) => {
  await page.goto('/');
  await seedBook(page, BOOK);
  await tab(page, '単語帳').click();
  for (const en of Object.keys(KEYS)) {
    const row = page.locator('li.word', { has: page.locator('.en', { hasText: new RegExp(`^${en}$`) }) });
    await expectStripe(page, row, en);
    await expect(row.locator('.pc')).toHaveCount(KEYS[en].length);
    for (const [i, k] of KEYS[en].entries()) await expect(row.locator('.pc').nth(i)).toHaveClass(new RegExp(`\\bk-${k}\\b`));
  }
  // 品詞の文字は残る(色だけに頼らない)。句表現の印と自他の印も今のまま
  await expect(page.locator('li.word', { hasText: 'fast' }).locator('.meta').first()).toContainText('形/副');
  await expect(page.locator('li.word', { hasText: 'in advance' }).locator('.kind.ph')).toHaveText('句表現');
  await expect(page.locator('li.word', { hasText: 'hello' }).locator('.pc')).toHaveText('品詞なし');
  await expect(page.locator('li.word', { hasText: 'run' }).locator('.tr.both')).toHaveText('他自');
  // 名詞と動詞の帯は違う色
  expect(await colorOf(page, 'n')).not.toBe(await colorOf(page, 'v'));
  await openAllFolds(page);
  await fits(page, '単語帳');
});

test('暗いテーマでは、帯が暗いテーマの品詞の色になる', async ({ page }) => {
  await page.goto('/');
  await seedBook(page, BOOK);
  await tab(page, '単語帳').click();
  const light = await colorOf(page, 'n');
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await colorOf(page, 'n');
  expect(dark).not.toBe(light);
  const dog = page.locator('li.word', { hasText: 'dog' });
  await expectStripe(page, dog, 'dog');
  expect((await stripeOf(dog)).color).toBe(dark);
});

test('学習: 問題カードの上端の帯と品詞の印が品詞の色になり、4 択の選択肢には色を付けない。記録の表の印も色になる', async ({ page }) => {
  await page.goto('/');
  await seedBook(page, BOOK);
  await tab(page, '学習').click();
  await page.getByRole('button', { name: '始める' }).click();
  const en = (await page.locator('.q .stem').innerText()).trim();
  expect(Object.keys(KEYS)).toContain(en);
  const q = page.locator('.q.striped');
  await expectStripe(page, q, en);
  await expect(q.locator('.pos .pc')).toHaveCount(KEYS[en].length);
  // 第 2 段階の選択肢
  await page.getByRole('button', { name: 'わかる', exact: true }).click();
  await expect(page.locator('.choices .choice')).not.toHaveCount(0);
  await expect(page.locator('.choices .pc')).toHaveCount(0);
  await expect(page.locator('.choices [style*="--stripe"]')).toHaveCount(0);
  await expectStripe(page, q, en);
  await fits(page, '学習');
  await page.locator('.choices .choice').first().click();
  await expect(page.locator('.fb')).toBeVisible();
  // 記録の表
  await tab(page, '記録').click();
  const row = page.locator('tbody tr', { hasText: en });
  await expect(row.locator('.pc')).toHaveCount(KEYS[en].length);
  await expect(row.locator('.pc').first()).toHaveClass(new RegExp(`\\bk-${KEYS[en][0]}\\b`));
});
