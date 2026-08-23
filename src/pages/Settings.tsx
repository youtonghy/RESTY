import { useAppStore } from '../store';
import { SettingsClassic } from './classic/SettingsClassic';
import { SettingsModern } from './modern/SettingsModern';

/**
 * 设置页面统一入口：根据当前激活的 UI 主题隔离分发渲染经典模式或现代 ReUI 模式。
 */
export function Settings() {
  const uiTheme = useAppStore((state) => state.settings.uiTheme ?? 'classic');

  if (uiTheme === 'modern') {
    return <SettingsModern />;
  }

  return <SettingsClassic />;
}
