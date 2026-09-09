import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { checkThemeInteractions } from './theme-interactions.mjs';

// Run against Vite: node scripts/theme-visual-check.mjs baseline|verify|capture
const mode = process.argv[2] ?? 'verify';
assert.ok(['baseline', 'verify', 'capture'].includes(mode), 'Expected baseline, verify or capture');
const output = new URL('../output/playwright/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.goto(process.env.RESTY_TEST_URL ?? 'http://127.0.0.1:21421');
  await page.locator('.app-titlebar').waitFor();
  await page.evaluate(async () => {
    const { changeLanguage } = await import('/src/i18n/index.ts');
    await changeLanguage('zh-CN');
  });
  const results = {};
  for (const theme of mode === 'baseline' ? ['modern'] : ['modern', 'classic']) {
    for (const color of ['light', 'dark']) {
      await page.evaluate(async ({ theme, color }) => {
        const { useAppStore } = await import('/src/store/index.ts');
        useAppStore.getState().setSettings({ uiTheme: theme, theme: color, language: 'zh-CN' });
      }, { theme, color });
      for (const route of ['/', '/settings', '/achievements', '/daily-report', '/analytics']) {
        await page.evaluate((route) => { location.hash = route; }, route);
        await page.waitForTimeout(300);
        if (route === '/settings') {
          await page.locator('.settings-nav-button').filter({ hasText: '外观' }).click();
        }
        await page.waitForTimeout(400);
        await page.evaluate(() => window.scrollTo(0, 0));
        const key = `${theme}-${color}-${route.slice(1) || 'dashboard'}`;
        results[key] = await page.evaluate(() => {
          const selectors = ['html', 'body', '.app-titlebar', '.navigation', '.nav-item', '.dashboard-grid', '.dashboard-card', '.tile-primary', '.page-title', '.settings-layout', '.settings-nav', '.settings-section', '.form-label', '.ui-theme-preview-card', '.achievement-card', '.report-card', '.stat-card'];
          const properties = ['color', 'backgroundColor', 'backgroundImage', 'border', 'borderRadius', 'boxShadow', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'padding', 'margin', 'gap', 'gridTemplateColumns', 'backdropFilter'];
          return Object.fromEntries(selectors.flatMap(selector => {
            const element = document.querySelector(selector);
            if (!element) return [];
            const style = getComputedStyle(element);
            return [[selector, Object.fromEntries(properties.map(name => [name, style[name]]))]];
          }));
        });
        await page.screenshot({ path: new URL(`${mode}-${key}.png`, output).pathname, fullPage: true });
        if (mode !== 'baseline') {
          assert.equal(await page.locator('style[data-resty-theme]').count(), 1);
          assert.equal(await page.locator('style[data-resty-theme]').getAttribute('data-resty-theme'), theme);
          assert.equal(await page.locator('style[data-vite-dev-id$=".css"]').count(), 0, 'No global CSS injection');
          if (route === '/settings') assert.equal(await page.getByText('settings.appearance.theme', { exact: true }).count(), 0);
        }
      }
    }
  }
  if (mode === 'baseline') {
    await writeFile(new URL('modern-baseline.json', output), JSON.stringify(results, null, 2));
  } else if (mode === 'verify') {
    const baseline = JSON.parse(await readFile(new URL('modern-baseline.json', output), 'utf8'));
    for (const [key, value] of Object.entries(baseline)) assert.deepEqual(results[key], value, `${key}: modern appearance changed`);
    await writeFile(new URL('theme-verification.json', output), JSON.stringify(results, null, 2));
    await checkThemeInteractions(page, output);
  } else {
    await checkThemeInteractions(page, output);
  }
  console.log(`${mode}: theme appearance checks passed`);
} finally {
  await browser.close();
}
