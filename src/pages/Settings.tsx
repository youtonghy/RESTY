import { useState } from 'react';
import { useAppStore } from '../store';
import { SettingsClassic, type SettingsSectionId } from './classic/SettingsClassic';
import { SettingsModern } from './modern/SettingsModern';

export type { SettingsSectionId };

/**
 * 设置页面统一入口：根据当前激活的 UI 主题隔离分发渲染经典模式或现代 ReUI 模式。
 * 在顶层维护 activeSection 状态，确保在主题切换时保留在当前所在的分栏（如外观设置页）。
 */
export function Settings() {
  const uiTheme = useAppStore((state) => state.settings.uiTheme ?? 'classic');
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('timer');

  if (uiTheme === 'modern') {
    return (
      <SettingsModern
        activeSection={activeSection}
        onSectionChange={setActiveSection}
      />
    );
  }

  return (
    <SettingsClassic
      activeSection={activeSection}
      onSectionChange={setActiveSection}
    />
  );
}

