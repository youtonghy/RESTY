import type { ComponentProps } from 'react';
import { useAppStore } from '../store';
import * as Classic from './classic/AnalyticsIcons';
import * as Modern from './modern/AnalyticsIcons';

export function TotalWorkIcon(props: ComponentProps<typeof Modern.TotalWorkIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.TotalWorkIcon : Classic.TotalWorkIcon;
  return <Icon {...props} />;
}

export function TotalBreakIcon(props: ComponentProps<typeof Modern.TotalBreakIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.TotalBreakIcon : Classic.TotalBreakIcon;
  return <Icon {...props} />;
}

export function BreakCountIcon(props: ComponentProps<typeof Modern.BreakCountIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.BreakCountIcon : Classic.BreakCountIcon;
  return <Icon {...props} />;
}

export function CompletionIcon(props: ComponentProps<typeof Modern.CompletionIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.CompletionIcon : Classic.CompletionIcon;
  return <Icon {...props} />;
}
