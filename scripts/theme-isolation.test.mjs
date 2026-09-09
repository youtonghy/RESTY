import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const sourceRoot = new URL('../src/', import.meta.url);

async function filesBelow(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => {
    const file = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    return entry.isDirectory() ? filesBelow(file) : [file];
  }))).flat();
}

async function stylesheetDependencies(file, theme, visited = new Set()) {
  if (visited.has(file.href)) return visited;
  visited.add(file.href);
  const source = await readFile(file, 'utf8');
  for (const [, path] of source.matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
    const imported = new URL(path, file);
    assert.ok(imported.href.startsWith(new URL(`themes/${theme}/`, sourceRoot).href), `${file.pathname} imports outside its own theme: ${path}`);
    await stylesheetDependencies(imported, theme, visited);
  }
  return visited;
}

test('theme bundles have disjoint CSS dependencies and own every stylesheet', async () => {
  const classic = await stylesheetDependencies(new URL('themes/classic.css', sourceRoot), 'classic');
  const modern = await stylesheetDependencies(new URL('themes/modern.css', sourceRoot), 'modern');
  for (const file of classic) assert.ok(!modern.has(file), `Shared CSS: ${file}`);
  const stylesheets = (await filesBelow(sourceRoot)).filter(file => file.pathname.endsWith('.css'));
  assert.deepEqual(new Set(stylesheets.map(file => file.href)), new Set([...classic, ...modern]), 'No orphaned/global stylesheet may bypass theme ownership');
});

test('components cannot inject CSS outside the active theme stylesheet', async () => {
  for (const file of (await filesBelow(sourceRoot)).filter(file => /\.tsx?$/.test(file.pathname))) {
    const source = await readFile(file, 'utf8');
    for (const [statement] of source.matchAll(/import\s+[^;\n]*['"][^'"]+\.css(?:\?inline)?['"]/g)) {
      assert.equal(file.pathname.endsWith('/themes/ThemeStyles.tsx'), true, `Unexpected CSS import: ${file.pathname}`);
      assert.match(statement, /\.css\?inline['"]$/, 'Theme imports must disable Vite global injection');
    }
  }
});

test('classic has its own original color, layout, navigation and form styling', async () => {
  const read = name => readFile(new URL(`themes/classic/${name}.css`, sourceRoot), 'utf8');
  assert.match(await read('Base'), /--color-primary: #3b82f6/);
  assert.match(await read('Settings'), /grid-template-columns: 240px 1fr/);
  assert.match(await read('Dashboard'), /--tile-icon-size: 44px/);
  assert.match(await read('Navigation'), /--nav-accent: var\(--color-warning\)/);
  for (const file of await filesBelow(new URL('themes/classic/', sourceRoot))) {
    if (file.pathname.endsWith('.css')) assert.doesNotMatch(await readFile(file, 'utf8'), /data-ui-theme=['"]modern/, `${file.pathname} contains modern theme rules`);
  }
});

test('both settings themes reference a translated color-mode label in every language', async () => {
  for (const theme of ['classic', 'modern']) {
    const name = theme === 'classic' ? 'SettingsClassic' : 'SettingsModern';
    const source = await readFile(new URL(`pages/${theme}/${name}.tsx`, sourceRoot), 'utf8');
    assert.match(source, /t\('settings.appearance.colorMode'\)/);
    assert.doesNotMatch(source, /t\('settings.appearance.theme'\)/);
  }
  for (const language of ['en-US', 'en-GB', 'zh-CN', 'zh-TW']) {
    const locale = JSON.parse(await readFile(new URL(`../public/locales/${language}/translation.json`, import.meta.url), 'utf8'));
    assert.equal(typeof locale.settings.appearance.colorMode, 'string');
  }
});
