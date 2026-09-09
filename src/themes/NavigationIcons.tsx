import type { ComponentProps } from 'react';
import { useAppStore } from '../store';
import * as Classic from './classic/NavigationIcons';
import * as Modern from '../components/Common/Icons';

export function DashboardIcon(props: ComponentProps<typeof Modern.DashboardIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.DashboardIcon : Classic.DashboardIcon;
  return <Icon {...props} />;
}

export function DailyReportIcon(props: ComponentProps<typeof Modern.DailyReportIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.DailyReportIcon : Classic.DailyReportIcon;
  return <Icon {...props} />;
}

export function AnalyticsIcon(props: ComponentProps<typeof Modern.AnalyticsIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.AnalyticsIcon : Classic.AnalyticsIcon;
  return <Icon {...props} />;
}

export function AchievementsIcon(props: ComponentProps<typeof Modern.AchievementsIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.AchievementsIcon : Classic.AchievementsIcon;
  return <Icon {...props} />;
}

export function SettingsIcon(props: ComponentProps<typeof Modern.SettingsIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.SettingsIcon : Classic.SettingsIcon;
  return <Icon {...props} />;
}
