import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const localeFiles = [
  '../public/locales/en-US/translation.json',
  '../public/locales/en-GB/translation.json',
  '../public/locales/zh-CN/translation.json',
  '../public/locales/zh-TW/translation.json',
];

test('UI theme registry exposes classic and modern, and safely resolves unknown IDs', async () => {
  const source = await readFile(new URL('../src/themes/index.ts', import.meta.url), 'utf8');

  assert.match(source, /DEFAULT_UI_THEME = ['"]classic['"]/);
  assert.match(source, /labelKey: ['"]settings\.appearance\.uiThemes\.classic['"]/);
  assert.match(source, /id: ['"]modern['"], labelKey: ['"]settings\.appearance\.uiThemes\.modern['"]/);
  assert.match(source, /return DEFAULT_UI_THEME/);
});

test('theme provider keeps color mode and UI theme on separate DOM attributes', async () => {
  const source = await readFile(
    new URL('../src/components/Common/ThemeProvider.tsx', import.meta.url),
    'utf8'
  );

  assert.match(source, /setAttribute\('data-theme', theme\)/);
  assert.match(source, /setAttribute\('data-ui-theme', resolveUiTheme\(uiThemePreference\)\)/);
});

test('legacy settings default the UI theme and every locale has theme copy', async () => {
  const typesSource = await readFile(new URL('../src/types/index.ts', import.meta.url), 'utf8');
  const rustSource = await readFile(
    new URL('../src-tauri/src/models/mod.rs', import.meta.url),
    'utf8'
  );

  assert.match(typesSource, /uiTheme: ['"]classic['"]/);
  assert.match(rustSource, /serde\(default = "default_ui_theme"\)[\s\S]*pub ui_theme: String/);

  for (const file of localeFiles) {
    const locale = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    assert.equal(typeof locale.settings.appearance.uiTheme, 'string', `${file} missing uiTheme`);
    assert.equal(typeof locale.settings.appearance.uiThemeHint, 'string', `${file} missing uiThemeHint`);
    assert.equal(locale.settings.appearance.uiThemes.classic.length > 0, true, `${file} missing classic label`);
    assert.equal(locale.settings.appearance.uiThemes.modern.length > 0, true, `${file} missing modern label`);
    assert.equal(typeof locale.settings.appearance.colorMode, 'string', `${file} missing colorMode`);
  }
});
