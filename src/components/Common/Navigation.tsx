import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../store';
import {
  DashboardIcon,
  DailyReportIcon,
  AnalyticsIcon,
  AchievementsIcon,
  SettingsIcon,
} from './Icons';
import './Navigation.css';

/**
 * 主导航组件：根据当前路由高亮菜单，并提供多语言标签。
 */
export function Navigation() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const analyticsDisabled = useAppStore((state) => state.settings.disableAnalytics);

  const isActive = (path: string) => location.pathname === path;
  const goTo = (path: string) => {
    if (location.pathname === path) return;
    navigate(path);
  };

  const dashboardLabel = t('navigation.dashboard', { defaultValue: 'Dashboard' });
  const dailyReportLabel = t('navigation.dailyReport', { defaultValue: 'Daily Report' });
  const analyticsLabel = t('navigation.analytics', { defaultValue: 'Analytics' });
  const achievementsLabel = t('navigation.achievements', { defaultValue: 'Achievements' });
  const settingsLabel = t('navigation.settings', { defaultValue: 'Settings' });

  return (
    <nav className="navigation" aria-label={t('navigation.primary', { defaultValue: 'Primary navigation' })}>
      <button
        type="button"
        className={`nav-item nav-item--dashboard ${isActive('/') ? 'active' : ''}`}
        aria-label={dashboardLabel}
        title={dashboardLabel}
        onClick={() => goTo('/')}
      >
        <DashboardIcon className="nav-icon" />
      </button>

      {!analyticsDisabled && (
        <button
          type="button"
          className={`nav-item nav-item--daily-report ${isActive('/daily-report') ? 'active' : ''}`}
          aria-label={dailyReportLabel}
          title={dailyReportLabel}
          onClick={() => goTo('/daily-report')}
        >
          <DailyReportIcon className="nav-icon" />
        </button>
      )}

      {!analyticsDisabled && (
        <button
          type="button"
          className={`nav-item nav-item--analytics ${isActive('/analytics') ? 'active' : ''}`}
          aria-label={analyticsLabel}
          title={analyticsLabel}
          onClick={() => goTo('/analytics')}
        >
          <AnalyticsIcon className="nav-icon" />
        </button>
      )}

      {!analyticsDisabled && (
        <button
          type="button"
          className={`nav-item nav-item--achievements ${isActive('/achievements') ? 'active' : ''}`}
          aria-label={achievementsLabel}
          title={achievementsLabel}
          onClick={() => goTo('/achievements')}
        >
          <AchievementsIcon className="nav-icon" />
        </button>
      )}

      <button
        type="button"
        className={`nav-item nav-item--settings ${isActive('/settings') ? 'active' : ''}`}
        aria-label={settingsLabel}
        title={settingsLabel}
        onClick={() => goTo('/settings')}
      >
        <SettingsIcon className="nav-icon" />
      </button>
    </nav>
  );
}
