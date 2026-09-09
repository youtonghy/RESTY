import assert from 'node:assert/strict';

/** Browser-only fixtures: no real settings, notifications or analytics are written. */
export async function checkThemeInteractions(page, output) {
  const openAppearance = async () => {
    await page.locator('.settings-layout').waitFor();
    const button = page.locator('.settings-nav-button').filter({ hasText: '外观' });
    if (await button.isVisible()) await button.click();
    else await page.locator('.settings-nav-select-control').selectOption('appearance');
  };
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/index.ts');
    const today = new Date();
    today.setHours(9, 0, 0, 0);
    const start = today.getTime();
    const sessions = [
      { id: 'work-fixture', type: 'work', startTime: new Date(start).toISOString(), endTime: new Date(start + 5_400_000).toISOString(), duration: 5400, plannedDuration: 5400, isSkipped: false, extendedSeconds: 0 },
      { id: 'break-fixture', type: 'break', startTime: new Date(start + 5_400_000).toISOString(), endTime: new Date(start + 5_700_000).toISOString(), duration: 300, plannedDuration: 300, isSkipped: false, extendedSeconds: 0 },
    ];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      unregisterCallback() {},
      invoke: async (command, args) => {
        if (command === 'load_settings') return useAppStore.getState().settings;
        if (command === 'get_timer_info') return useAppStore.getState().timerInfo;
        if (command === 'get_sessions_bounds') return { earliestStart: sessions[0].startTime, latestEnd: sessions[1].endTime };
        if (command === 'get_analytics') {
          const filtered = sessions.filter(session => session.startTime >= args.query.startDate && session.startTime <= args.query.endDate);
          return { totalWorkSeconds: 5400, totalBreakSeconds: 300, breakCount: 1, completedBreaks: 1, skippedBreaks: 0, sessions: filtered };
        }
        if (command === 'get_achievements') return ['first_work', 'first_break', 'enable_autostart', 'work_10_hours', 'work_50_hours', 'break_10_hours'].map(id => ({ id, unlockedAt: sessions[0].startTime }));
        if (command === 'get_rest_music_files') return [];
        if (command.includes('is_enabled')) return false;
        if (command === 'fetch_tip_quote') return '休息片刻，眺望远方。';
        if (command === 'plugin:app|version') return '0.0.0-test';
        if (command === 'plugin:event|listen') return 1;
        return null;
      },
    };
  });

  await page.evaluate(() => { location.hash = '/settings'; });
  await openAppearance();
  const glyphs = {};
  for (const theme of ['modern', 'classic', 'modern', 'classic']) {
    await page.getByTestId(`theme-card-${theme}`).click();
    await page.waitForFunction(theme => document.documentElement.dataset.uiTheme === theme, theme);
    assert.equal(await page.locator('style[data-resty-theme]').count(), 1);
    assert.equal(await page.locator('#settings-appearance').count(), 1, 'Switch keeps the active settings section');
    assert.equal(await page.getByTestId(`theme-card-${theme}`).getAttribute('aria-checked'), 'true');
    const glyph = await page.locator('.nav-item--dashboard svg').innerHTML();
    if (glyphs[theme]) assert.equal(glyph, glyphs[theme], 'Switching back restores the same glyph');
    glyphs[theme] = glyph;
  }
  assert.notEqual(glyphs.classic, glyphs.modern);

  // System color mode follows changes without replacing the selected UI theme.
  await page.locator('#theme').selectOption('auto');
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(color => document.documentElement.dataset.theme === color, colorScheme);
    assert.equal(await page.locator('style[data-resty-theme]').getAttribute('data-resty-theme'), 'classic');
  }

  for (const theme of ['classic', 'modern']) {
    for (const color of ['light', 'dark']) {
      await page.evaluate(async ({ theme, color }) => {
        const { useAppStore } = await import('/src/store/index.ts');
        useAppStore.getState().setSettings({ uiTheme: theme, theme: color });
      }, { theme, color });
      for (const route of ['achievements', 'analytics', 'daily-report']) {
        await page.evaluate(route => { location.hash = `/${route}`; }, route);
        const selector = { achievements: '.achievement-card', analytics: '.stat-card', 'daily-report': '.report-card' }[route];
        await page.locator(selector).first().waitFor();
        await page.waitForTimeout(350);
        await page.evaluate(() => window.scrollTo(0, 0));
        assert.ok(await page.locator(selector).count() > 0, `${theme} ${route} must render data`);
        await page.screenshot({ path: new URL(`data-${theme}-${color}-${route}.png`, output).pathname, fullPage: true });
      }
    }

    await page.setViewportSize({ width: 800, height: 600 });
    await page.evaluate(() => { location.hash = '/settings'; });
    await openAppearance();
    await page.waitForTimeout(250);
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${theme}: settings must fit the minimum window width`);
    await page.screenshot({ path: new URL(`minimum-window-${theme}.png`, output).pathname, fullPage: true });

    await page.evaluate(() => { location.hash = '/'; });
    await page.locator('.draggable-card').filter({ hasText: '倒计时' }).click();
    await page.locator('.card-style-modal').waitFor();
    assert.equal(await page.locator('body > .card-style-modal-overlay').count(), 1, 'Modal uses its body portal');
    assert.equal(await page.locator('.card-style-modal-footer').count(), theme === 'modern' ? 1 : 0);
    const close = await page.locator('.card-style-modal-close').boundingBox();
    assert.ok(close && close.y >= 0 && close.y + close.height <= 600, 'Modal close button remains visible');
    await page.screenshot({ path: new URL(`modal-${theme}.png`, output).pathname });
    await page.locator('.card-style-modal-close').click();
    assert.equal(await page.locator('.card-style-modal-overlay').count(), 0);
    await page.setViewportSize({ width: 1100, height: 800 });
  }

  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/index.ts');
    useAppStore.getState().setSettings({ uiTheme: 'unregistered-theme' });
  });
  await page.waitForFunction(() => document.documentElement.dataset.uiTheme === 'classic');
  assert.equal(await page.locator('style[data-resty-theme]').getAttribute('data-resty-theme'), 'classic');
}
