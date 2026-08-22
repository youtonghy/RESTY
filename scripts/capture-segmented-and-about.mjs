import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const outDir = '/Users/youtonghy/.gemini/antigravity/brain/3a868c38-215c-4749-a7bb-9443d72fd76f/screenshots';
fs.mkdirSync(outDir, { recursive: true });

async function run() {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const context = await browser.newContext({
    viewport: { width: 1100, height: 800 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();

  // 1. 设置页 - 分段计时器 (Light & Dark)
  await page.goto('http://127.0.0.1:21421/#/settings');
  await page.waitForTimeout(1000);

  // 开启分段模式（点击分段节奏单选框）
  const segmentedRadio = page.locator('#schedule-mode-segmented');
  if (await segmentedRadio.count() > 0) {
    await segmentedRadio.click();
    await page.waitForTimeout(500);
  }

  // 截取分段计时器 (Light)
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.setAttribute('data-ui-theme', 'modern');
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'test_segmented_light.png'), fullPage: true });

  // 截取分段计时器 (Dark)
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-ui-theme', 'modern');
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'test_segmented_dark.png'), fullPage: true });

  // 2. 关于页面 (About)
  const aboutBtn = page.locator('.settings-nav-button--about');
  if (await aboutBtn.count() > 0) {
    await aboutBtn.click();
    await page.waitForTimeout(500);
  }

  // 截取关于页面 (Light)
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    document.documentElement.setAttribute('data-ui-theme', 'modern');
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'test_about_light.png'), fullPage: true });

  // 截取关于页面 (Dark)
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-ui-theme', 'modern');
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, 'test_about_dark.png'), fullPage: true });

  await browser.close();
  console.log('Segmented and About screenshots captured successfully!');
}

run().catch(console.error);
