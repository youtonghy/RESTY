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

  await page.goto('http://127.0.0.1:21421/#/settings');
  await page.waitForTimeout(1000);

  // 1. Classic Light
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'classic');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_classic_light.png'), fullPage: true });

  // 2. Classic Dark
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'classic');
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_classic_dark.png'), fullPage: true });

  // 3. Modern Light
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'modern');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_modern_light.png'), fullPage: true });

  // 4. Modern Dark (ReUI style)
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'modern');
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_modern_dark.png'), fullPage: true });

  // 5. Modern Dark Dashboard
  await page.goto('http://127.0.0.1:21421/#/');
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'modern');
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_modern_dark_dashboard.png'), fullPage: true });

  // 6. Classic Light Dashboard
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-ui-theme', 'classic');
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, 'compare_classic_light_dashboard.png'), fullPage: true });

  await browser.close();
  console.log('Theme comparison captured successfully!');
}

run().catch(console.error);
