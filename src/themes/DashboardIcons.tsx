import type { ComponentProps } from 'react';
import { useAppStore } from '../store';
import * as Classic from './classic/DashboardIcons';
import * as Modern from './modern/DashboardIcons';

export function WorkFocusIcon(props: ComponentProps<typeof Modern.WorkFocusIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.WorkFocusIcon : Classic.WorkFocusIcon;
  return <Icon {...props} />;
}

export function BreakFocusIcon(props: ComponentProps<typeof Modern.BreakFocusIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.BreakFocusIcon : Classic.BreakFocusIcon;
  return <Icon {...props} />;
}

export function ClockIcon(props: ComponentProps<typeof Modern.ClockIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.ClockIcon : Classic.ClockIcon;
  return <Icon {...props} />;
}

export function ProgressIcon(props: ComponentProps<typeof Modern.ProgressIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.ProgressIcon : Classic.ProgressIcon;
  return <Icon {...props} />;
}

export function CountdownIcon(props: ComponentProps<typeof Modern.CountdownIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.CountdownIcon : Classic.CountdownIcon;
  return <Icon {...props} />;
}

export function NextSessionIcon(props: ComponentProps<typeof Modern.NextSessionIcon>) {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const Icon = modern ? Modern.NextSessionIcon : Classic.NextSessionIcon;
  return <Icon {...props} />;
}
