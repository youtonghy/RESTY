import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const localeFiles = [
  '../public/locales/en-US/translation.json',
  '../public/locales/en-GB/translation.json',
  '../public/locales/zh-CN/translation.json',
  '../public/locales/zh-TW/translation.json',
];

test('UiThemeSelector renders unified big cards and abstract preview canvases', async () => {
  const selectorSource = await readFile(
    new URL('../src/components/Settings/UiThemeSelector.tsx', import.meta.url),
    'utf8'
  );
  const cardSource = await readFile(
    new URL('../src/components/Settings/UiThemePreviewCard.tsx', import.meta.url),
    'utf8'
  );
  const cssSource = await readFile(
    new URL('../src/components/Settings/UiThemeSelector.css', import.meta.url),
    'utf8'
  );

  // UiThemeSelector should render radiogroup and map UI_THEMES
  assert.match(selectorSource, /role="radiogroup"/);
  assert.match(selectorSource, /UI_THEMES\.map/);
  assert.match(selectorSource, /UiThemePreviewCard/);

  // UiThemePreviewCard should render abstract design canvases for classic and modern
  assert.match(cardSource, /preview-canvas--classic/);
  assert.match(cardSource, /preview-canvas--modern/);
  assert.match(cardSource, /classic-mini-header/);
  assert.match(cardSource, /modern-mini-switch/);
  assert.match(cardSource, /role="radio"/);
  assert.match(cardSource, /aria-checked=\{isSelected\}/);

  // CSS contains responsive grid and card styling
  assert.match(cssSource, /\.ui-theme-grid/);
  assert.match(cssSource, /\.ui-theme-preview-card/);
  assert.match(cssSource, /\.ui-theme-preview-card\.is-active/);
  assert.match(cssSource, /\.preview-canvas--classic/);
  assert.match(cssSource, /\.preview-canvas--modern/);
});

test('Settings top-level manages activeSection to preserve active tab during theme switch', async () => {
  const settingsSource = await readFile(
    new URL('../src/pages/Settings.tsx', import.meta.url),
    'utf8'
  );
  const classicSource = await readFile(
    new URL('../src/pages/classic/SettingsClassic.tsx', import.meta.url),
    'utf8'
  );
  const modernSource = await readFile(
    new URL('../src/pages/modern/SettingsModern.tsx', import.meta.url),
    'utf8'
  );

  // Settings.tsx maintains activeSection and passes down to both children
  assert.match(settingsSource, /const \[activeSection, setActiveSection\] = useState/);
  assert.match(settingsSource, /<SettingsModern\s+activeSection=\{activeSection\}\s+onSectionChange=\{setActiveSection\}/);
  assert.match(settingsSource, /<SettingsClassic\s+activeSection=\{activeSection\}\s+onSectionChange=\{setActiveSection\}/);

  // Both Settings pages import and use UiThemeSelector in appearance section
  assert.match(classicSource, /import\s+\{\s*UiThemeSelector\s*\}\s+from/);
  assert.match(classicSource, /<UiThemeSelector/);
  assert.match(modernSource, /import\s+\{\s*UiThemeSelector\s*\}\s+from/);
  assert.match(modernSource, /<UiThemeSelector/);
});

test('all locales contain rich theme descriptions, tags and active indicator copy', async () => {
  for (const file of localeFiles) {
    const locale = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    const appearance = locale.settings.appearance;

    assert.equal(typeof appearance.preview, 'string', `${file} missing preview`);
    assert.equal(typeof appearance.currentActive, 'string', `${file} missing currentActive`);
    assert.equal(typeof appearance.uiThemes.classicDesc, 'string', `${file} missing classicDesc`);
    assert.equal(typeof appearance.uiThemes.classicTag1, 'string', `${file} missing classicTag1`);
    assert.equal(typeof appearance.uiThemes.classicTag2, 'string', `${file} missing classicTag2`);
    assert.equal(typeof appearance.uiThemes.modernDesc, 'string', `${file} missing modernDesc`);
    assert.equal(typeof appearance.uiThemes.modernTag1, 'string', `${file} missing modernTag1`);
    assert.equal(typeof appearance.uiThemes.modernTag2, 'string', `${file} missing modernTag2`);
  }
});
