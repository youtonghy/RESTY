import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const localeFiles = [
  '../public/locales/en-US/translation.json',
  '../public/locales/en-GB/translation.json',
  '../public/locales/zh-CN/translation.json',
  '../public/locales/zh-TW/translation.json',
];

test('every locale contains achievement stack collapse and expand copy', async () => {
  for (const file of localeFiles) {
    const locale = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    assert.ok(locale.achievements?.stack, `${file} missing achievements.stack`);
    assert.equal(typeof locale.achievements.stack.more, 'string', `${file} missing stack.more`);
    assert.equal(typeof locale.achievements.stack.expand, 'string', `${file} missing stack.expand`);
    assert.equal(typeof locale.achievements.stack.collapse, 'string', `${file} missing stack.collapse`);
    assert.equal(typeof locale.achievements.stack.expandedCount, 'string', `${file} missing stack.expandedCount`);
    assert.equal(typeof locale.achievements.stack.expandAria, 'string', `${file} missing stack.expandAria`);
    assert.equal(typeof locale.achievements.stack.collapseAria, 'string', `${file} missing stack.collapseAria`);
  }
});

test('Achievements page implements 5-card stack collapse and expansion logic', async () => {
  const tsxSource = await readFile(new URL('../src/pages/modern/AchievementsModern.tsx', import.meta.url), 'utf8');

  // 验证超过 5 个阈值判断与截取
  assert.match(tsxSource, /unlockedList\.length\s*>\s*5/);
  assert.match(tsxSource, /unlockedList\.slice\(0,\s*5\)/);

  // 验证堆叠展开卡片与收起卡片类名及 toggle 逻辑
  assert.match(tsxSource, /achievement-stack-card/);
  assert.match(tsxSource, /achievement-collapse-card/);
  assert.match(tsxSource, /toggleStack/);
  assert.match(tsxSource, /expandedStacks/);
});

test('Achievements css contains 3D stacked card styles and hover interaction', async () => {
  const cssSource = await readFile(new URL('../src/pages/modern/AchievementsModern.css', import.meta.url), 'utf8');

  assert.match(cssSource, /\.achievement-stack-card/);
  assert.match(cssSource, /\.achievement-collapse-card/);
  assert.match(cssSource, /\.achievement-stack-card \.achievement-card__inner::before/);
  assert.match(cssSource, /\.achievement-stack-card \.achievement-card__inner::after/);
  assert.match(cssSource, /\.achievement-status-tag--action/);
});
