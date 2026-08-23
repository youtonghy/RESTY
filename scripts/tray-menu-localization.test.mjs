import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const localeFiles = [
  '../public/locales/en-US/translation.json',
  '../public/locales/en-GB/translation.json',
  '../public/locales/zh-CN/translation.json',
  '../public/locales/zh-TW/translation.json',
];

test('all locales contain complete tray menu keys with correct translations', async () => {
  for (const file of localeFiles) {
    const locale = JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
    const tray = locale.tray;

    assert.equal(typeof tray.skip, 'string', `${file} missing tray.skip`);
    assert.equal(typeof tray.skipCurrentBreak, 'string', `${file} missing tray.skipCurrentBreak`);
    assert.equal(typeof tray.noBreak1h, 'string', `${file} missing tray.noBreak1h`);
    assert.equal(typeof tray.noBreak2h, 'string', `${file} missing tray.noBreak2h`);
    assert.equal(typeof tray.noBreak5h, 'string', `${file} missing tray.noBreak5h`);
    assert.equal(typeof tray.noBreakTomorrow, 'string', `${file} missing tray.noBreakTomorrow`);
    assert.equal(typeof tray.settings, 'string', `${file} missing tray.settings`);
    assert.equal(typeof tray.quit, 'string', `${file} missing tray.quit`);
  }

  const zhCN = JSON.parse(
    await readFile(new URL('../public/locales/zh-CN/translation.json', import.meta.url), 'utf8')
  );
  assert.equal(zhCN.tray.skipCurrentBreak, '跳过当前休息');
  assert.equal(zhCN.tray.noBreak1h, '1 小时不休息');
  assert.equal(zhCN.tray.noBreak2h, '2 小时不休息');
  assert.equal(zhCN.tray.noBreak5h, '5 小时不休息');
  assert.equal(zhCN.tray.noBreakTomorrow, '直到明天早晨不休息');
  assert.equal(zhCN.tray.settings, '设置');
  assert.equal(zhCN.tray.quit, '退出');

  const zhTW = JSON.parse(
    await readFile(new URL('../public/locales/zh-TW/translation.json', import.meta.url), 'utf8')
  );
  assert.equal(zhTW.tray.skipCurrentBreak, '跳過目前休息');
  assert.equal(zhTW.tray.noBreak1h, '1 小時不休息');
  assert.equal(zhTW.tray.noBreak2h, '2 小時不休息');
  assert.equal(zhTW.tray.noBreak5h, '5 小時不休息');
  assert.equal(zhTW.tray.noBreakTomorrow, '直到明天早晨不休息');
  assert.equal(zhTW.tray.settings, '設定');
  assert.equal(zhTW.tray.quit, '結束');
});

test('Rust backend dynamically resolves and updates tray menu upon language changes', async () => {
  const libSource = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const commandsSource = await readFile(
    new URL('../src-tauri/src/commands/mod.rs', import.meta.url),
    'utf8'
  );

  // lib.rs defines TrayMenuLabels, resolve_tray_labels, create_tray_menu and update_tray_menu
  assert.match(libSource, /struct TrayMenuLabels/);
  assert.match(libSource, /fn resolve_tray_labels/);
  assert.match(libSource, /fn create_tray_menu/);
  assert.match(libSource, /fn update_tray_menu/);

  // commands/mod.rs invokes update_tray_menu in save_settings
  assert.match(commandsSource, /crate::update_tray_menu\(&app, settings\.language\.as_str\(\)\)/);
});
