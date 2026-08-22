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

  console.log('Navigating to Settings...');
  await page.goto('http://127.0.0.1:21421/#/settings');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(outDir, '01_settings_timer.png'), fullPage: true });

  // 点击侧边栏其他项
  const navButtons = await page.$$('.settings-nav-button');
  console.log(`Found ${navButtons.length} nav buttons`);

  // Reminder
  if (navButtons[1]) {
    await navButtons[1].click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, '02_settings_reminder.png'), fullPage: true });
  }

  // Appearance
  if (navButtons[2]) {
    await navButtons[2].click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, '03_settings_appearance.png'), fullPage: true });
  }

  // System
  if (navButtons[3]) {
    await navButtons[3].click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, '04_settings_system.png'), fullPage: true });
  }

  // macOS (if present)
  if (navButtons[4]) {
    await navButtons[4].click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, '05_settings_macos.png'), fullPage: true });
  }

  // Dashboard
  console.log('Navigating to Dashboard...');
  await page.goto('http://127.0.0.1:21421/#/');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(outDir, '06_dashboard.png'), fullPage: true });

  // Daily Report
  console.log('Navigating to Daily Report...');
  await page.goto('http://127.0.0.1:21421/#/daily-report');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(outDir, '07_daily_report.png'), fullPage: true });

  // Analytics
  console.log('Navigating to Analytics...');
  await page.goto('http://127.0.0.1:21421/#/analytics');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(outDir, '08_analytics.png'), fullPage: true });

  // Achievements
  console.log('Navigating to Achievements...');
  await page.goto('http://127.0.0.1:21421/#/achievements');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(outDir, '09_achievements.png'), fullPage: true });

  await browser.close();
  console.log('All screenshots captured successfully!');
}

run().catch(console.error);
