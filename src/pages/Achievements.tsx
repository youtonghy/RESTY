import { useAppStore } from '../store';
import { AchievementsClassic } from './classic/AchievementsClassic';
import { AchievementsModern } from './modern/AchievementsModern';

/**
 * 成就页面统一入口：根据当前激活的 UI 主题隔离分发渲染经典模式或现代 ReUI 模式。
 */
export function Achievements() {
  const uiTheme = useAppStore((state) => state.settings.uiTheme ?? 'classic');

  if (uiTheme === 'modern') {
    return <AchievementsModern />;
  }

  return <AchievementsClassic />;
}
