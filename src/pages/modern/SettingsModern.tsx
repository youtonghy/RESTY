import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener';
import { confirm as confirmDialog, open, save } from '@tauri-apps/plugin-dialog';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../store';
import {
  getNotificationPermissionStatus,
  requestNotificationPermissionStatus,
  type NotificationPermissionStatus,
} from '../../services/notifications';
import * as api from '../../utils/api';
import {
  DEFAULT_SETTINGS,
  type Language,
  type Settings as SettingsType,
  type WorkSegment,
} from '../../types';
import { DEFAULT_UI_THEME, UI_THEMES, resolveUiTheme } from '../../themes';
import { Badge } from '../../components/reui/badge';
import {
  TimerIcon,
  CoffeeIcon,
  SparklesIcon,
  SettingsIcon as SettingsMenuIcon,
  LaptopIcon,
  ClockIcon,
  AchievementsIcon,
  SunIcon,
  MoonIcon,
  PlusIcon,
  TrashIcon,
  ExternalLinkIcon,
  GithubIcon,
  FolderIcon,
} from '../../components/Common/Icons';
import iconLight from '../../../src-tauri/icons/128x128.png';
import iconDark from '../../../src-tauri/icons/128x128Night.png';
import './SettingsModern.css';

const MAX_SEGMENTS = 12;
const MAX_DURATION_MINUTES = 120;
const MAX_REPEAT = 12;
const IS_WINDOWS_PLATFORM =
  typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
const IS_MACOS_PLATFORM =
  typeof navigator !== 'undefined' &&
  /macintosh|mac os x|macos/i.test(`${navigator.userAgent} ${navigator.platform ?? ''}`);
const MACOS_NOTIFICATION_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.youtonghy.resty';
const MACOS_NOTIFICATION_SETTINGS_FALLBACK_URL =
  'x-apple.systempreferences:com.apple.preference.notifications';

// 设置数值归一化工具
const clampNumber = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const toInt = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalizeSegmentValues = (segment: WorkSegment): WorkSegment => ({
  workMinutes: clampNumber(toInt(segment.workMinutes), 1, MAX_DURATION_MINUTES),
  breakMinutes: clampNumber(toInt(segment.breakMinutes), 1, MAX_DURATION_MINUTES),
  repeat: clampNumber(toInt(segment.repeat) || 1, 1, MAX_REPEAT),
});

const normalizeSegmentWithFallback = (
  segment: Partial<WorkSegment>,
  fallbackWork: number,
  fallbackBreak: number
): WorkSegment =>
  normalizeSegmentValues({
    workMinutes: segment.workMinutes ?? fallbackWork,
    breakMinutes: segment.breakMinutes ?? fallbackBreak,
    repeat: segment.repeat ?? 1,
  });

const normalizeSegments = (
  segments: WorkSegment[] | undefined,
  fallbackWork: number,
  fallbackBreak: number
): WorkSegment[] => {
  const source =
    segments && segments.length
      ? segments
      : [{ workMinutes: fallbackWork, breakMinutes: fallbackBreak, repeat: 1 }];
  return source
    .map((segment) => normalizeSegmentWithFallback(segment, fallbackWork, fallbackBreak))
    .slice(0, MAX_SEGMENTS);
};

const buildBackupFilename = () => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `resty-backup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
    now.getDate()
  )}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
};

const enforceTrayDefaults = (settings: SettingsType): SettingsType => {
  const baseWork = clampNumber(
    toInt(settings.workDuration || DEFAULT_SETTINGS.workDuration),
    1,
    MAX_DURATION_MINUTES
  );
  const baseBreak = clampNumber(
    toInt(settings.breakDuration || DEFAULT_SETTINGS.breakDuration),
    1,
    MAX_DURATION_MINUTES
  );
  const normalizedSegments = normalizeSegments(settings.workSegments, baseWork, baseBreak);
  const normalized: SettingsType = {
    ...settings,
    workDuration: baseWork,
    breakDuration: baseBreak,
    minimizeToTray: true,
    closeToTray: true,
    silentAutostart: settings.silentAutostart ?? false,
    reminderFullscreenDisplay:
      settings.reminderFullscreenDisplay ?? DEFAULT_SETTINGS.reminderFullscreenDisplay,
    floatingPosition: settings.floatingPosition ?? DEFAULT_SETTINGS.floatingPosition,
    moreRestEnabled: settings.moreRestEnabled ?? DEFAULT_SETTINGS.moreRestEnabled,
    autoSilentUpdateEnabled:
      settings.autoSilentUpdateEnabled ?? DEFAULT_SETTINGS.autoSilentUpdateEnabled,
    macosMenuBarOnly: settings.macosMenuBarOnly ?? DEFAULT_SETTINGS.macosMenuBarOnly,
    restStartSoonNotificationEnabled:
      settings.restStartSoonNotificationEnabled ??
      DEFAULT_SETTINGS.restStartSoonNotificationEnabled,
    disableAnalytics: settings.disableAnalytics ?? DEFAULT_SETTINGS.disableAnalytics,
    uiTheme: settings.uiTheme ?? DEFAULT_UI_THEME,
    segmentedWorkEnabled:
      (settings.segmentedWorkEnabled ?? false) && normalizedSegments.length > 0,
    workSegments: normalizedSegments,
  };
  if (!normalized.autostart) {
    normalized.silentAutostart = false;
  }
  if (!normalized.segmentedWorkEnabled && normalized.workSegments.length === 0) {
    normalized.workSegments = normalizeSegments(
      DEFAULT_SETTINGS.workSegments,
      baseWork,
      baseBreak
    );
  }
  return normalized;
};

const notificationPermissionStatusClass = (status: NotificationPermissionStatus) =>
  status === 'notGranted' ? 'not-granted' : status;

const isNotificationPermissionAttentionStatus = (status: NotificationPermissionStatus) =>
  status === 'notGranted' || status === 'unsupported' || status === 'error';

// 语言与提醒位置选项配置
const LANGUAGE_OPTIONS: Array<{ value: Language; labelKey: string }> = [
  { value: 'en-US', labelKey: 'settings.language.options.enUS' },
  { value: 'en-GB', labelKey: 'settings.language.options.enGB' },
  { value: 'zh-CN', labelKey: 'settings.language.options.zhCN' },
  { value: 'zh-TW', labelKey: 'settings.language.options.zhTW' },
];

const FLOATING_POSITION_OPTIONS: Array<{
  value: SettingsType['floatingPosition'];
  labelKey: string;
}> = [
  { value: 'top-right', labelKey: 'settings.reminder.positionOptions.topRight' },
  { value: 'bottom-right', labelKey: 'settings.reminder.positionOptions.bottomRight' },
  { value: 'top-left', labelKey: 'settings.reminder.positionOptions.topLeft' },
  { value: 'bottom-left', labelKey: 'settings.reminder.positionOptions.bottomLeft' },
];

type SettingsSectionId =
  | 'timer'
  | 'reminder'
  | 'appearance'
  | 'system'
  | 'macos'
  | 'language'
  | 'about';

type SettingsSection = {
  id: SettingsSectionId;
  label: string;
};

/**
 * 现代设置页面：基于 ReUI Pro Blocks / Shadcn 规范构建的现代设置中心。
 */
export function SettingsModern() {
  const { t } = useTranslation();
  const settings = useAppStore((state) => state.settings);
  const setSettings = useAppStore((state) => state.setSettings);
  const appVersion = useAppStore((state) => state.appVersion);
  const isWindows = useMemo(() => IS_WINDOWS_PLATFORM, []);
  const isMacos = useMemo(() => IS_MACOS_PLATFORM, []);
  const [localSettings, setLocalSettings] = useState<SettingsType>(enforceTrayDefaults(settings));
  const [message, setMessage] = useState('');
  const [showSuccessToast, setShowSuccessToast] = useState(false);
  const [showClearAnalyticsModal, setShowClearAnalyticsModal] = useState(false);
  const [clearAnalyticsInput, setClearAnalyticsInput] = useState('');
  const [isClearingAnalytics, setIsClearingAnalytics] = useState(false);
  const [isTransferringData, setIsTransferringData] = useState(false);
  const [notificationPermissionStatus, setNotificationPermissionStatus] =
    useState<NotificationPermissionStatus>('unknown');
  const [isCheckingNotificationPermission, setIsCheckingNotificationPermission] =
    useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    if (!appVersion) {
      getVersion()
        .then((ver) => {
          if (ver && isMountedRef.current) {
            useAppStore.getState().setAppVersion(ver);
          }
        })
        .catch(() => {
          if (isMountedRef.current) {
            useAppStore.getState().setAppVersion('0.2.1');
          }
        });
    }
  }, [appVersion]);
  const sectionDefs = useMemo<SettingsSection[]>(
    () => {
      const sections: SettingsSection[] = [
        { id: 'timer', label: t('settings.timer.title') },
        { id: 'reminder', label: t('settings.reminder.title') },
        { id: 'appearance', label: t('settings.appearance.title') },
        { id: 'system', label: t('settings.system.title') },
      ];
      if (isMacos) {
        sections.push({ id: 'macos', label: t('settings.macos.title') });
      }
      sections.push(
        { id: 'language', label: t('settings.language.title') },
        { id: 'about', label: t('settings.about.title') }
      );
      return sections;
    },
    [isMacos, t]
  );
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    sectionDefs[0]?.id ?? 'timer'
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (toastTimer.current) {
        clearTimeout(toastTimer.current);
      }
    };
  }, []);

  const analyticsConfirmPhrase = t('settings.system.analytics.confirmPhrase', {
    defaultValue: '清除统计数据',
  });

  /** 从后端加载配置并同步全局 store。 */
  const loadSettings = useCallback(async () => {
    try {
      const loaded = await api.loadSettings();
      if (!isMountedRef.current) return;
      const normalized = enforceTrayDefaults(loaded);
      setSettings(normalized);
      setLocalSettings(normalized);
    } catch (error) {
      console.error('Failed to load settings:', error);
    }
  }, [setSettings]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (sectionDefs.some((section) => section.id === activeSection)) return;
    setActiveSection(sectionDefs[0]?.id ?? 'timer');
  }, [activeSection, sectionDefs]);

  const refreshNotificationPermissionStatus = useCallback(async () => {
    if (!isMacos) return;
    setIsCheckingNotificationPermission(true);
    const status = await getNotificationPermissionStatus();
    if (!isMountedRef.current) return;
    setNotificationPermissionStatus(status);
    setIsCheckingNotificationPermission(false);
  }, [isMacos]);

  useEffect(() => {
    if (!isMacos) return;
    void refreshNotificationPermissionStatus();

    const handleFocus = () => {
      void refreshNotificationPermissionStatus();
    };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [isMacos, refreshNotificationPermissionStatus]);

  const handleRequestNotificationPermission = useCallback(async () => {
    if (!isMacos) return;
    setMessage('');
    setIsCheckingNotificationPermission(true);
    const status = await requestNotificationPermissionStatus();
    if (!isMountedRef.current) return;
    setNotificationPermissionStatus(status);
    setIsCheckingNotificationPermission(false);
    setMessage(
      status === 'granted'
        ? t('settings.macos.notificationPermission.grantedMessage')
        : t('settings.macos.notificationPermission.notGrantedMessage')
    );
  }, [isMacos, t]);

  const handleOpenNotificationSettings = useCallback(async () => {
    setMessage('');
    try {
      await openUrl(MACOS_NOTIFICATION_SETTINGS_URL);
    } catch (primaryError) {
      try {
        await openUrl(MACOS_NOTIFICATION_SETTINGS_FALLBACK_URL);
      } catch (fallbackError) {
        console.error('Failed to open macOS notification settings:', {
          primaryError,
          fallbackError,
        });
        if (!isMountedRef.current) return;
        setMessage(t('settings.macos.notificationPermission.openFailed'));
      }
    }
  }, [t]);

  const verifyNotificationPermissionForReminder = useCallback(async () => {
    const requestStatus = await requestNotificationPermissionStatus();
    if (!isMountedRef.current) return requestStatus;

    if (isMacos) {
      setNotificationPermissionStatus(requestStatus);
    }

    if (requestStatus === 'granted') {
      setMessage(t('settings.reminder.restStartSoonNotification.permissionGranted'));
      return requestStatus;
    }

    const checkStatus =
      requestStatus === 'notGranted'
        ? await getNotificationPermissionStatus()
        : requestStatus;

    if (!isMountedRef.current) return checkStatus;

    if (isMacos) {
      setNotificationPermissionStatus(checkStatus);
    }

    setMessage(
      isNotificationPermissionAttentionStatus(checkStatus)
        ? t('settings.reminder.restStartSoonNotification.permissionRequired')
        : t('settings.macos.notificationPermission.notGrantedMessage')
    );
    return checkStatus;
  }, [isMacos, t]);

  /** 自动保存：将传入的新设置保存到后端并同步全局状态。 */
  const saveSettingsAuto = useCallback(
    async (next: SettingsType) => {
      if (!isMountedRef.current) return;
      setMessage('');
      try {
        const normalized = enforceTrayDefaults({
          ...next,
          autoSilentUpdateEnabled: isWindows ? next.autoSilentUpdateEnabled : false,
          macosMenuBarOnly: isMacos ? next.macosMenuBarOnly : false,
        });
        await api.saveSettings(normalized);
        if (!isMountedRef.current) return;
        setSettings(normalized);
        setLocalSettings(normalized);

        // 同步系统开机自启状态
        api.setAutostart(normalized.autostart).catch((err) => {
          console.error('Failed to sync autostart:', err);
        });

        if (toastTimer.current) {
          clearTimeout(toastTimer.current);
        }
        setShowSuccessToast(true);
        toastTimer.current = setTimeout(() => {
          if (!isMountedRef.current) return;
          setShowSuccessToast(false);
          toastTimer.current = null;
        }, 2200);
      } catch (error) {
        console.error('Failed to save settings:', error);
        if (!isMountedRef.current) return;
        setMessage(t('errors.saveFailed'));
      }
    },
    [isMacos, isWindows, setSettings, t]
  );

  // 分段番茄的增删改：本地更新并按需持久化
  const updateSegments = useCallback(
    (updater: (segments: WorkSegment[]) => WorkSegment[], persist: boolean) => {
      setLocalSettings((previous) => {
        const working = previous.workSegments.map((segment) => ({ ...segment }));
        const updated = updater(working);
        const fallbackWork = clampNumber(
          toInt(previous.workDuration || DEFAULT_SETTINGS.workDuration),
          1,
          MAX_DURATION_MINUTES
        );
        const fallbackBreak = clampNumber(
          toInt(previous.breakDuration || DEFAULT_SETTINGS.breakDuration),
          1,
          MAX_DURATION_MINUTES
        );
        const sanitized = persist
          ? normalizeSegments(updated, fallbackWork, fallbackBreak)
          : updated;
        const ensured =
          persist && sanitized.length === 0
            ? normalizeSegments(
                DEFAULT_SETTINGS.workSegments,
                fallbackWork,
                fallbackBreak
              )
            : sanitized;
        const nextState: SettingsType = {
          ...previous,
          workSegments: ensured,
        };
        if (persist) {
          const persisted = {
            ...nextState,
            segmentedWorkEnabled:
              nextState.segmentedWorkEnabled && nextState.workSegments.length > 0,
          };
          void saveSettingsAuto(persisted);
          return persisted;
        }
        return nextState;
      });
    },
    [saveSettingsAuto]
  );

  const handleSegmentChange = useCallback(
    (index: number, key: keyof WorkSegment, value: number) => {
      updateSegments((segments) => {
        if (!segments[index]) return segments;
        const next = [...segments];
        next[index] = { ...next[index], [key]: value };
        return next;
      }, false);
    },
    [updateSegments]
  );

  const handleSegmentBlur = useCallback(() => {
    updateSegments((segments) => [...segments], true);
  }, [updateSegments]);

  const handleAddSegment = useCallback(() => {
    setLocalSettings((prev) => {
      if (prev.workSegments.length >= MAX_SEGMENTS) {
        return prev;
      }
      const template = prev.workSegments[prev.workSegments.length - 1] ?? DEFAULT_SETTINGS.workSegments[0];
      const nextSegments = [...prev.workSegments.map((segment) => ({ ...segment })), { ...template }];
      const fallbackWork = clampNumber(
        toInt(prev.workDuration || DEFAULT_SETTINGS.workDuration),
        1,
        MAX_DURATION_MINUTES
      );
      const fallbackBreak = clampNumber(
        toInt(prev.breakDuration || DEFAULT_SETTINGS.breakDuration),
        1,
        MAX_DURATION_MINUTES
      );
      const normalized = normalizeSegments(
        nextSegments,
        fallbackWork,
        fallbackBreak
      );
      const nextState = {
        ...prev,
        workSegments: normalized,
        segmentedWorkEnabled: prev.segmentedWorkEnabled || normalized.length > 0,
      };
      void saveSettingsAuto(nextState);
      return nextState;
    });
  }, [saveSettingsAuto]);

  const handleRemoveSegment = useCallback(
    (index: number) => {
      updateSegments(
        (segments) => {
          if (segments.length <= 1) {
            return segments;
          }
          return segments.filter((_, idx) => idx !== index);
        },
        true
      );
    },
    [updateSegments]
  );

  const handleToggleSegmented = useCallback(
    (enabled: boolean) => {
      setLocalSettings((previous) => {
        const fallbackWork = clampNumber(
          toInt(previous.workDuration || DEFAULT_SETTINGS.workDuration),
          1,
          MAX_DURATION_MINUTES
        );
        const fallbackBreak = clampNumber(
          toInt(previous.breakDuration || DEFAULT_SETTINGS.breakDuration),
          1,
          MAX_DURATION_MINUTES
        );
        const ensuredSegments = normalizeSegments(
          previous.workSegments,
          fallbackWork,
          fallbackBreak
        );
        const nextState: SettingsType = {
          ...previous,
          segmentedWorkEnabled: enabled && ensuredSegments.length > 0,
          workSegments: ensuredSegments.length
            ? ensuredSegments
            : normalizeSegments(
                DEFAULT_SETTINGS.workSegments,
                fallbackWork,
                fallbackBreak
              ),
        };
        void saveSettingsAuto(nextState);
        return nextState;
      });
    },
    [saveSettingsAuto]
  );

  /** 恢复为上次保存的设置。 */
  const handleReset = useCallback(async () => {
    const confirmed = await confirmDialog(t('settings.actions.resetConfirm'), {
      title: t('settings.actions.reset'),
      kind: 'warning',
      okLabel: t('common.confirm'),
      cancelLabel: t('common.cancel'),
    });
    if (confirmed) {
      setLocalSettings(enforceTrayDefaults(settings));
    }
  }, [settings, t]);

  const handleOpenClearAnalytics = useCallback(() => {
    setClearAnalyticsInput('');
    setShowClearAnalyticsModal(true);
  }, []);

  const handleCloseClearAnalytics = useCallback(() => {
    if (isClearingAnalytics) return;
    setShowClearAnalyticsModal(false);
    setClearAnalyticsInput('');
  }, [isClearingAnalytics]);

  const handleClearAnalytics = useCallback(async () => {
    if (clearAnalyticsInput.trim() !== analyticsConfirmPhrase) return;
    setIsClearingAnalytics(true);
    setMessage('');
    try {
      await api.clearAnalyticsData();
      if (!isMountedRef.current) return;
      setShowClearAnalyticsModal(false);
      setClearAnalyticsInput('');
    } catch (error) {
      console.error('Failed to clear analytics data:', error);
      if (!isMountedRef.current) return;
      setMessage(t('settings.system.analytics.clearFailed'));
    } finally {
      if (isMountedRef.current) {
        setIsClearingAnalytics(false);
      }
    }
  }, [analyticsConfirmPhrase, clearAnalyticsInput, t]);

  const handleExportData = useCallback(async () => {
    setMessage('');
    setIsTransferringData(true);
    try {
      const path = await save({
        title: t('settings.system.dataTransfer.exportDialogTitle'),
        defaultPath: buildBackupFilename(),
        filters: [
          {
            name: t('settings.system.dataTransfer.fileType'),
            extensions: ['json'],
          },
        ],
      });
      if (!path) return;
      await api.exportAppDataToFile(path);
      if (!isMountedRef.current) return;
      setMessage(t('notifications.dataExported'));
    } catch (error) {
      console.error('Failed to export data:', error);
      if (!isMountedRef.current) return;
      setMessage(t('errors.dataExportFailed'));
    } finally {
      if (isMountedRef.current) {
        setIsTransferringData(false);
      }
    }
  }, [t]);

  const handleImportData = useCallback(async () => {
    setMessage('');
    setIsTransferringData(true);
    try {
      const selected = await open({
        title: t('settings.system.dataTransfer.importDialogTitle'),
        filters: [
          {
            name: t('settings.system.dataTransfer.fileType'),
            extensions: ['json'],
          },
        ],
        multiple: false,
      });
      if (!selected || Array.isArray(selected)) return;

      const confirmed = await confirmDialog(
        t('settings.system.dataTransfer.importConfirmMessage'),
        {
          title: t('settings.system.dataTransfer.importConfirmTitle'),
          kind: 'warning',
          okLabel: t('common.confirm'),
          cancelLabel: t('common.cancel'),
        }
      );
      if (!confirmed) return;

      const imported = await api.importAppDataFromFile(selected);
      if (!isMountedRef.current) return;
      const normalized = enforceTrayDefaults(imported);
      setSettings(normalized);
      setLocalSettings(normalized);
      setMessage(t('notifications.dataImported'));
      api.setAutostart(normalized.autostart).catch((err) => {
        console.error('Failed to sync autostart:', err);
      });
    } catch (error) {
      console.error('Failed to import data:', error);
      if (!isMountedRef.current) return;
      setMessage(t('errors.dataImportFailed'));
    } finally {
      if (isMountedRef.current) {
        setIsTransferringData(false);
      }
    }
  }, [setSettings, t]);

  // 外部链接/目录打开
  const handleOpenMusicDirectory = useCallback(async () => {
    const directory = localSettings.restMusicDirectory;
    if (!directory) return;
    try {
      await revealItemInDir(directory);
    } catch (error) {
      console.error('Failed to open music directory:', error);
      if (!isMountedRef.current) return;
      setMessage(t('settings.reminder.restMusic.openFailed'));
    }
  }, [localSettings.restMusicDirectory, t]);

  const handleSelectMusicDirectory = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        defaultPath: localSettings.restMusicDirectory || undefined,
      });
      if (typeof selected === 'string' && selected) {
        const next = { ...localSettings, restMusicDirectory: selected };
        setLocalSettings(next);
        saveSettingsAuto(next);
      }
    } catch (error) {
      console.error('Failed to select music directory:', error);
    }
  }, [localSettings, saveSettingsAuto]);

  const handleOpenWebsite = useCallback(async () => {
    try {
      await openUrl('https://resty.tokisantike.net');
    } catch (error) {
      console.error('Failed to open RESTY website:', error);
      if (typeof window !== 'undefined') {
        window.open('https://resty.tokisantike.net', '_blank', 'noopener,noreferrer');
      }
    }
  }, []);

  const handleOpenGithub = useCallback(async () => {
    try {
      await openUrl('https://github.com/youtonghy/RESTY');
    } catch (error) {
      console.error('Failed to open GitHub repository:', error);
      if (typeof window !== 'undefined') {
        window.open('https://github.com/youtonghy/RESTY', '_blank', 'noopener,noreferrer');
      }
    }
  }, []);

  const isSegmented = localSettings.segmentedWorkEnabled;

  // 页面布局：左侧导航 + 右侧分区表单
  return (
    <div className="page">
      {showSuccessToast && (
        <div className="settings-toast" role="status" aria-live="polite">
          {t('notifications.settingsSaved')}
        </div>
      )}
      <div className="container settings-container">
        <h1 className="page-title">{t('settings.title')}</h1>

        <div className="settings-layout">
          <nav
            className="settings-nav"
            aria-label={t('settings.navigation.label', { defaultValue: 'Settings sections' })}
          >
            <div className="settings-nav-select">
              <select
                id="settings-nav-select"
                className="input settings-nav-select-control"
                value={activeSection}
                aria-label={t('settings.navigation.label', { defaultValue: 'Settings sections' })}
                onChange={(event) =>
                  setActiveSection(event.target.value as SettingsSectionId)
                }
              >
                {sectionDefs.map((section) => (
                  <option key={section.id} value={section.id}>
                    {section.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="settings-nav-buttons">
              {sectionDefs.map((section) => {
                let sectionIcon = <SettingsMenuIcon size={18} />;
                if (section.id === 'timer') sectionIcon = <TimerIcon size={18} />;
                else if (section.id === 'reminder') sectionIcon = <CoffeeIcon size={18} />;
                else if (section.id === 'appearance') sectionIcon = <SparklesIcon size={18} />;
                else if (section.id === 'macos') sectionIcon = <LaptopIcon size={18} />;
                else if (section.id === 'language') sectionIcon = <ClockIcon size={18} />;
                else if (section.id === 'about') sectionIcon = <AchievementsIcon size={18} />;

                return (
                  <button
                    key={section.id}
                    type="button"
                    className={`settings-nav-button settings-nav-button--${section.id}${
                      activeSection === section.id ? ' is-active' : ''
                    }`}
                    onClick={() => setActiveSection(section.id)}
                  >
                    <span className="settings-nav-icon">{sectionIcon}</span>
                    <span>{section.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>

          <div className="settings-content">
            {/* Timer Settings */}
            {activeSection === 'timer' && (
              <section id="settings-timer" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.timer.title')}</h2>

              <div className="form-group">
                <span className="form-label">{t('settings.timer.scheduleMode.label')}</span>
                <div
                  className="schedule-mode-options"
                  role="radiogroup"
                  aria-label={t('settings.timer.scheduleMode.label')}
                >
                  <label
                    className={`schedule-mode-option${isSegmented ? '' : ' is-active'}`}
                    htmlFor="schedule-mode-fixed"
                  >
                    <input
                      id="schedule-mode-fixed"
                      type="radio"
                      name="scheduleMode"
                      value="fixed"
                      checked={!isSegmented}
                      onChange={() => handleToggleSegmented(false)}
                    />
                    <div className="schedule-mode-copy">
                      <span className="schedule-mode-title">
                        {t('settings.timer.scheduleMode.fixed')}
                      </span>
                      <span className="schedule-mode-hint">
                        {t('settings.timer.scheduleMode.fixedHint')}
                      </span>
                    </div>
                  </label>

                  <label
                    className={`schedule-mode-option${isSegmented ? ' is-active' : ''}`}
                    htmlFor="schedule-mode-segmented"
                  >
                    <input
                      id="schedule-mode-segmented"
                      type="radio"
                      name="scheduleMode"
                      value="segmented"
                      checked={isSegmented}
                      onChange={() => handleToggleSegmented(true)}
                    />
                    <div className="schedule-mode-copy">
                      <span className="schedule-mode-title">
                        {t('settings.timer.scheduleMode.segmented')}
                      </span>
                      <span className="schedule-mode-hint">
                        {t('settings.timer.segmented.description')}
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {!isSegmented && (
                <div className="schedule-mode-panel">
                  <div className="form-group">
                    <label htmlFor="workDuration">{t('settings.timer.workDuration')}</label>
                    <input
                      id="workDuration"
                      type="number"
                      className="input"
                      value={localSettings.workDuration}
                      onChange={(e) => {
                        const value = parseInt(e.target.value);
                        setLocalSettings({ ...localSettings, workDuration: value });
                      }}
                      onBlur={(e) => {
                        let value = parseInt(e.target.value);
                        if (Number.isNaN(value)) value = localSettings.workDuration;
                        value = Math.max(1, Math.min(120, value));
                        const next = { ...localSettings, workDuration: value };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                      min={1}
                      max={120}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="breakDuration">{t('settings.timer.breakDuration')}</label>
                    <input
                      id="breakDuration"
                      type="number"
                      className="input"
                      value={localSettings.breakDuration}
                      onChange={(e) => {
                        const value = parseInt(e.target.value);
                        setLocalSettings({ ...localSettings, breakDuration: value });
                      }}
                      onBlur={(e) => {
                        let value = parseInt(e.target.value);
                        if (Number.isNaN(value)) value = localSettings.breakDuration;
                        value = Math.max(1, Math.min(120, value));
                        const next = { ...localSettings, breakDuration: value };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                      min={1}
                      max={120}
                    />
                  </div>
                </div>
              )}

              {isSegmented && (
                <div className="segment-editor" role="group" aria-label={t('settings.timer.segmented.enable')}>
                  <p className="helper-text">{t('settings.timer.segmented.helper')}</p>
                  <div className="segment-list">
                    {localSettings.workSegments.map((segment, index) => (
                      <div key={`segment-${index}`} className="segment-row">
                        <div className="segment-row-badge">
                          <Badge variant="primary-light" size="default">
                            {t('settings.timer.segmented.segmentLabel', { index: index + 1 })}
                          </Badge>
                        </div>
                        <div className="segment-row-fields">
                          <div className="segment-field">
                            <span className="segment-field-label">
                              {t('settings.timer.segmented.work')}
                            </span>
                            <div className="segment-input-wrapper">
                              <input
                                id={`segment-work-${index}`}
                                type="number"
                                className="input segment-input"
                                value={segment.workMinutes}
                                min={1}
                                max={MAX_DURATION_MINUTES}
                                onChange={(e) =>
                                  handleSegmentChange(index, 'workMinutes', toInt(e.target.value))
                                }
                                onBlur={handleSegmentBlur}
                              />
                            </div>
                          </div>
                          <div className="segment-field">
                            <span className="segment-field-label">
                              {t('settings.timer.segmented.break')}
                            </span>
                            <div className="segment-input-wrapper">
                              <input
                                id={`segment-break-${index}`}
                                type="number"
                                className="input segment-input"
                                value={segment.breakMinutes}
                                min={1}
                                max={MAX_DURATION_MINUTES}
                                onChange={(e) =>
                                  handleSegmentChange(index, 'breakMinutes', toInt(e.target.value))
                                }
                                onBlur={handleSegmentBlur}
                              />
                            </div>
                          </div>
                          <div className="segment-field">
                            <span className="segment-field-label">
                              {t('settings.timer.segmented.repeat')}
                            </span>
                            <div className="segment-input-wrapper">
                              <input
                                id={`segment-repeat-${index}`}
                                type="number"
                                className="input segment-input"
                                value={segment.repeat}
                                min={1}
                                max={MAX_REPEAT}
                                onChange={(e) =>
                                  handleSegmentChange(index, 'repeat', toInt(e.target.value))
                                }
                                onBlur={handleSegmentBlur}
                              />
                              <span className="segment-unit">
                                {t('settings.timer.segmented.repeatSuffix', { defaultValue: '次' })}
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="segment-remove-button"
                          onClick={() => handleRemoveSegment(index)}
                          disabled={localSettings.workSegments.length <= 1}
                          title={t('settings.timer.segmented.remove')}
                          aria-label={t('settings.timer.segmented.remove')}
                        >
                          <TrashIcon size={14} />
                          <span>{t('settings.timer.segmented.remove')}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="segment-actions">
                    <button
                      type="button"
                      className="segment-add-button"
                      onClick={handleAddSegment}
                      disabled={localSettings.workSegments.length >= MAX_SEGMENTS}
                    >
                      <PlusIcon size={15} />
                      <span>{t('settings.timer.segmented.add')}</span>
                    </button>
                  </div>
                </div>
              )}
              <div className="form-group toggle-group timer-toggle-offset">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.timer.enableForceBreak')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.enableForceBreak}
                      onChange={(e) => {
                        const next = { ...localSettings, enableForceBreak: e.target.checked };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.timer.forceBreakDescription')}</p>
              </div>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.timer.flowMode')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.flowModeEnabled}
                      onChange={(e) => {
                        const next = { ...localSettings, flowModeEnabled: e.target.checked };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.timer.flowModeDescription')}</p>
              </div>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.timer.moreRest')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.moreRestEnabled}
                      onChange={(e) => {
                        const next = { ...localSettings, moreRestEnabled: e.target.checked };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.timer.moreRestDescription')}</p>
              </div>

              </section>
            )}

            {/* Reminder Settings */}
            {activeSection === 'reminder' && (
              <section id="settings-reminder" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.reminder.title')}</h2>

              <div className="form-group">
                <label htmlFor="reminderMode">{t('settings.reminder.mode')}</label>
                <select
                  id="reminderMode"
                  className="input"
                  value={localSettings.reminderMode}
                  onChange={(e) => {
                    const next = {
                      ...localSettings,
                      reminderMode: e.target.value as 'fullscreen' | 'floating',
                    } as SettingsType;
                    setLocalSettings(next);
                    saveSettingsAuto(next);
                  }}
                >
                  <option value="fullscreen">{t('settings.reminder.fullscreen')}</option>
                  <option value="floating">{t('settings.reminder.floating')}</option>
                </select>
              </div>

              {localSettings.reminderMode === 'floating' && (
                <>
                  <div className="form-group">
                    <label htmlFor="floatingPosition">
                      {t('settings.reminder.floatingPosition')}
                    </label>
                    <select
                      id="floatingPosition"
                      className="input"
                      value={localSettings.floatingPosition}
                      onChange={(e) => {
                        const next = {
                          ...localSettings,
                          floatingPosition: e.target.value as SettingsType['floatingPosition'],
                        } as SettingsType;
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    >
                      {FLOATING_POSITION_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {t(option.labelKey)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group">
                    <label htmlFor="reminderOpacity">
                      {t('settings.reminder.opacity')}
                      <span className="opacity-value">{localSettings.opacity}%</span>
                    </label>
                    <input
                      id="reminderOpacity"
                      type="range"
                      min={20}
                      max={100}
                      step={5}
                      value={localSettings.opacity}
                      onChange={(e) => {
                        const value = clampNumber(toInt(e.target.value), 20, 100);
                        const next = { ...localSettings, opacity: value };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                  </div>
                </>
              )}

              {localSettings.reminderMode === 'fullscreen' && (
                <div className="form-group">
                  <label htmlFor="reminderFullscreenDisplay">
                    {t('settings.reminder.display')}
                  </label>
                  <select
                    id="reminderFullscreenDisplay"
                    className="input"
                    value={localSettings.reminderFullscreenDisplay}
                    onChange={(e) => {
                      const next = {
                        ...localSettings,
                        reminderFullscreenDisplay:
                          e.target.value as SettingsType['reminderFullscreenDisplay'],
                      } as SettingsType;
                      setLocalSettings(next);
                      saveSettingsAuto(next);
                    }}
                  >
                    <option value="scene">{t('settings.reminder.displayScene')}</option>
                    <option value="panel">{t('settings.reminder.displayPanel')}</option>
                  </select>
                </div>
              )}

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">
                    {t('settings.reminder.restStartSoonNotification.enable')}
                  </span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.restStartSoonNotificationEnabled}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        const next = {
                          ...localSettings,
                          restStartSoonNotificationEnabled: enabled,
                        };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                        if (enabled) {
                          void verifyNotificationPermissionForReminder();
                        } else {
                          setMessage('');
                        }
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">
                  {t('settings.reminder.restStartSoonNotification.description')}
                </p>
              </div>

              <h3 className="card-subtitle">{t('settings.reminder.restMusic.title')}</h3>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.reminder.restMusic.enable')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.restMusicEnabled}
                      onChange={(e) => {
                        const next = { ...localSettings, restMusicEnabled: e.target.checked };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.reminder.restMusic.description')}</p>
              </div>

              <div className="form-group music-directory-group">
                <label className="form-label">{t('settings.reminder.restMusic.directory')}</label>
                <div className="directory-selector-row">
                  <div className="directory-path-box" title={localSettings.restMusicDirectory}>
                    <FolderIcon size={15} />
                    <span className="directory-path-text">
                      {localSettings.restMusicDirectory || t('settings.reminder.restMusic.directoryMissing')}
                    </span>
                  </div>
                  <div className="directory-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleSelectMusicDirectory}
                    >
                      {t('settings.reminder.restMusic.changeDirectory', { defaultValue: '更改目录' })}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleOpenMusicDirectory}
                      disabled={!localSettings.restMusicDirectory}
                    >
                      {t('settings.reminder.restMusic.openDirectory', { defaultValue: '打开目录' })}
                    </button>
                  </div>
                </div>
              </div>
              </section>
            )}

            {/* Appearance Settings */}
            {activeSection === 'appearance' && (
              <section id="settings-appearance" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.appearance.title')}</h2>

                <div className="form-group">
                  <span className="form-label">{t('settings.appearance.uiTheme')}</span>
                  <div className="schedule-mode-options" role="radiogroup" aria-label={t('settings.appearance.uiTheme')}>
                    {UI_THEMES.map((uiTheme) => {
                      const isSelected = resolveUiTheme(localSettings.uiTheme) === uiTheme.id;
                      return (
                        <label
                          key={uiTheme.id}
                          className={`schedule-mode-option${isSelected ? ' is-active' : ''}`}
                        >
                          <input
                            type="radio"
                            name="uiTheme"
                            value={uiTheme.id}
                            checked={isSelected}
                            disabled={UI_THEMES.length === 1}
                            onChange={() => {
                              const next = { ...localSettings, uiTheme: uiTheme.id };
                              setLocalSettings(next);
                              void saveSettingsAuto(next);
                            }}
                          />
                          <div className="schedule-mode-copy">
                            <span className="schedule-mode-title">{t(uiTheme.labelKey)}</span>
                            <span className="schedule-mode-hint">
                              {uiTheme.id === 'modern' ? 'ReUI & 毛玻璃微发光' : '极简经典边框风格'}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                  <p className="helper-text">{t('settings.appearance.uiThemeHint')}</p>
                </div>

                <div className="form-group">
                  <span className="form-label">{t('settings.appearance.colorMode')}</span>
                  <div className="schedule-mode-options" role="radiogroup" aria-label={t('settings.appearance.colorMode')}>
                    <label className={`schedule-mode-option${localSettings.theme === 'light' ? ' is-active' : ''}`}>
                      <input
                        type="radio"
                        name="theme"
                        value="light"
                        checked={localSettings.theme === 'light'}
                        onChange={() => {
                          const next = { ...localSettings, theme: 'light' } as SettingsType;
                          setLocalSettings(next);
                          void saveSettingsAuto(next);
                        }}
                      />
                      <div className="schedule-mode-copy">
                        <span className="schedule-mode-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <SunIcon size={16} /> {t('settings.appearance.light')}
                        </span>
                        <span className="schedule-mode-hint">清爽明亮日间模式</span>
                      </div>
                    </label>

                    <label className={`schedule-mode-option${localSettings.theme === 'dark' ? ' is-active' : ''}`}>
                      <input
                        type="radio"
                        name="theme"
                        value="dark"
                        checked={localSettings.theme === 'dark'}
                        onChange={() => {
                          const next = { ...localSettings, theme: 'dark' } as SettingsType;
                          setLocalSettings(next);
                          void saveSettingsAuto(next);
                        }}
                      />
                      <div className="schedule-mode-copy">
                        <span className="schedule-mode-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <MoonIcon size={16} /> {t('settings.appearance.dark')}
                        </span>
                        <span className="schedule-mode-hint">深邃护眼夜间模式</span>
                      </div>
                    </label>

                    <label className={`schedule-mode-option${localSettings.theme === 'auto' ? ' is-active' : ''}`}>
                      <input
                        type="radio"
                        name="theme"
                        value="auto"
                        checked={localSettings.theme === 'auto'}
                        onChange={() => {
                          const next = { ...localSettings, theme: 'auto' } as SettingsType;
                          setLocalSettings(next);
                          void saveSettingsAuto(next);
                        }}
                      />
                      <div className="schedule-mode-copy">
                        <span className="schedule-mode-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <SparklesIcon size={16} /> {t('settings.appearance.auto')}
                        </span>
                        <span className="schedule-mode-hint">自动跟随系统外观</span>
                      </div>
                    </label>
                  </div>
                </div>
              </section>
            )}

            {/* System Settings */}
            {activeSection === 'system' && (
              <section id="settings-system" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.system.title')}</h2>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.system.autostart')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.autostart}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        const next = {
                          ...localSettings,
                          autostart: enabled,
                          silentAutostart: enabled ? localSettings.silentAutostart : false,
                        };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
              </div>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.system.silentAutostart')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.silentAutostart}
                      disabled={!localSettings.autostart}
                      onChange={(e) => {
                        const next = {
                          ...localSettings,
                          silentAutostart: e.target.checked,
                        };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.system.silentAutostartHint')}</p>
              </div>

              <div className="form-group toggle-group">
                <label className="toggle-row">
                  <span className="toggle-text">{t('settings.system.analytics.disable')}</span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={localSettings.disableAnalytics}
                      onChange={(e) => {
                        const next = { ...localSettings, disableAnalytics: e.target.checked };
                        setLocalSettings(next);
                        saveSettingsAuto(next);
                      }}
                    />
                    <span className="slider" />
                  </span>
                </label>
                <p className="helper-text">{t('settings.system.analytics.disableHint')}</p>
              </div>

              {isWindows && (
                <div className="form-group toggle-group">
                  <label className="toggle-row">
                    <span className="toggle-text">
                      {t('settings.system.autoSilentUpdate')}
                    </span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        checked={localSettings.autoSilentUpdateEnabled}
                        onChange={(e) => {
                          const next = {
                            ...localSettings,
                            autoSilentUpdateEnabled: e.target.checked,
                          };
                          setLocalSettings(next);
                          saveSettingsAuto(next);
                        }}
                      />
                      <span className="slider" />
                    </span>
                  </label>
                  <p className="helper-text">{t('settings.system.autoSilentUpdateHint')}</p>
                </div>
              )}

              <div className="settings-subsection" style={{ marginTop: '1.5rem' }}>
                <h3 className="card-subtitle">{t('settings.system.dataTransfer.title')}</h3>
                <p className="helper-text">{t('settings.system.dataTransfer.description')}</p>
                <div className="data-transfer-actions" style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleImportData}
                    disabled={isTransferringData}
                  >
                    {t('settings.system.dataTransfer.import')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleExportData}
                    disabled={isTransferringData}
                  >
                    {t('settings.system.dataTransfer.export')}
                  </button>
                </div>
              </div>

              <div className="danger-zone-card">
                <div className="danger-zone-header">
                  <div className="danger-zone-info">
                    <h3 className="danger-zone-title">{t('settings.system.analytics.dangerTitle')}</h3>
                    <p className="danger-zone-description">{t('settings.system.analytics.clearDescription')}</p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={handleOpenClearAnalytics}
                    disabled={isClearingAnalytics}
                  >
                    {t('settings.system.analytics.clearButton')}
                  </button>
                </div>
              </div>
              </section>
            )}

            {/* macOS Settings */}
            {isMacos && activeSection === 'macos' && (
              <section id="settings-macos" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.macos.title')}</h2>

                <div className="form-group toggle-group">
                  <label className="toggle-row">
                    <span className="toggle-text">{t('settings.macos.menuBarOnly')}</span>
                    <span className="switch">
                      <input
                        type="checkbox"
                        checked={localSettings.macosMenuBarOnly}
                        onChange={(e) => {
                          const next = {
                            ...localSettings,
                            macosMenuBarOnly: e.target.checked,
                          };
                          setLocalSettings(next);
                          saveSettingsAuto(next);
                        }}
                      />
                      <span className="slider" />
                    </span>
                  </label>
                  <p className="helper-text">{t('settings.macos.menuBarOnlyHint')}</p>
                </div>

                <div className="form-group macos-permission-panel">
                  <div className="macos-permission-header">
                    <div>
                      <span className="toggle-text">
                        {t('settings.macos.notificationPermission.title')}
                      </span>
                      <p className="helper-text">
                        {t('settings.macos.notificationPermission.description')}
                      </p>
                    </div>
                    <Badge
                      variant={
                        notificationPermissionStatus === 'granted'
                          ? 'success-light'
                          : 'warning-light'
                      }
                      size="default"
                      className={`permission-status permission-status--${notificationPermissionStatusClass(
                        notificationPermissionStatus
                      )}`}
                    >
                      {isCheckingNotificationPermission
                        ? t('settings.macos.notificationPermission.status.checking')
                        : t(
                            `settings.macos.notificationPermission.status.${notificationPermissionStatus}`
                          )}
                    </Badge>
                  </div>
                  <div className="permission-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={refreshNotificationPermissionStatus}
                      disabled={isCheckingNotificationPermission}
                    >
                      {t('settings.macos.notificationPermission.check')}
                    </button>
                    {notificationPermissionStatus !== 'granted' && (
                      <button
                        type="button"
                        className="btn"
                        onClick={handleRequestNotificationPermission}
                        disabled={isCheckingNotificationPermission}
                      >
                        {t('settings.macos.notificationPermission.request')}
                      </button>
                    )}
                    {notificationPermissionStatus !== 'granted' && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={handleOpenNotificationSettings}
                      >
                        {t('settings.macos.notificationPermission.openSettings')}
                      </button>
                    )}
                  </div>
                  {notificationPermissionStatus !== 'granted' && (
                    <p className="helper-text">
                      {t('settings.macos.notificationPermission.notGrantedHint')}
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* Language Settings */}
            {activeSection === 'language' && (
              <section id="settings-language" className="settings-card settings-section">
                <h2 className="card-header">{t('settings.language.title')}</h2>

              <div className="form-group">
                <label htmlFor="language">{t('settings.language.select')}</label>
                <select
                  id="language"
                  className="input"
                  value={localSettings.language}
                  onChange={(e) => {
                    const newLang = e.target.value as Language;
                    const next = { ...localSettings, language: newLang } as SettingsType;
                    setLocalSettings(next);
                    saveSettingsAuto(next);
                  }}
                >
                  {LANGUAGE_OPTIONS.map(({ value, labelKey }) => (
                    <option key={value} value={value}>
                      {t(labelKey)}
                    </option>
                  ))}
                </select>
              </div>
              </section>
            )}

            {/* About */}
            {activeSection === 'about' && (
              <section id="settings-about" className="settings-card settings-section about-section">
                <div className="about-hero">
                  <div className="about-app-icon-wrapper">
                    <img
                      src={localSettings.theme === 'dark' ? iconDark : iconLight}
                      alt="RESTY"
                      className="about-app-icon"
                    />
                  </div>
                  <div className="about-hero-details">
                    <div className="about-title-row">
                      <h2 className="about-app-name">{t('app.name')}</h2>
                      <Badge variant="primary-light" size="default">
                        v{appVersion || '0.2.1'}
                      </Badge>
                    </div>
                    <p className="about-app-tagline">
                      {t('app.description', { defaultValue: '极简温和的定时休息与用眼健康提醒助手' })}
                    </p>
                  </div>
                </div>

                <div className="about-details-card">
                  <div className="about-detail-row">
                    <span className="about-detail-label">{t('settings.about.software')}</span>
                    <span className="about-detail-value font-medium">{t('app.name')}</span>
                  </div>
                  <div className="about-detail-row">
                    <span className="about-detail-label">{t('settings.about.author')}</span>
                    <span className="about-detail-value">youtonghy</span>
                  </div>
                  <div className="about-detail-row">
                    <span className="about-detail-label">{t('settings.about.website')}</span>
                    <button
                      type="button"
                      className="about-link-action"
                      onClick={handleOpenWebsite}
                    >
                      <span>https://resty.tokisantike.net</span>
                      <ExternalLinkIcon size={13} />
                    </button>
                  </div>
                  <div className="about-detail-row">
                    <span className="about-detail-label">{t('settings.about.version')}</span>
                    <span className="about-detail-value font-mono">
                      {appVersion || '0.2.1'}
                    </span>
                  </div>
                  <div className="about-detail-row">
                    <span className="about-detail-label">License</span>
                    <span className="about-detail-value">MIT Open Source</span>
                  </div>
                </div>

                <div className="about-actions-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleOpenWebsite}
                  >
                    <ExternalLinkIcon size={14} />
                    <span>{t('settings.about.visitWebsite', { defaultValue: '官方网站' })}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleOpenGithub}
                  >
                    <GithubIcon size={14} />
                    <span>GitHub</span>
                  </button>
                </div>
              </section>
            )}

            {showClearAnalyticsModal && (
              <div
                className="settings-modal-overlay"
                role="dialog"
                aria-modal="true"
                aria-labelledby="clear-analytics-title"
                onClick={handleCloseClearAnalytics}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="settings-modal" onClick={(event) => event.stopPropagation()}>
                  <div className="settings-modal-header">
                    <h2 className="settings-modal-title" id="clear-analytics-title">
                      {t('settings.system.analytics.clearTitle')}
                    </h2>
                    <button
                      type="button"
                      className="settings-modal-close"
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        handleCloseClearAnalytics();
                      }}
                      aria-label={t('common.close')}
                    >
                      ×
                    </button>
                  </div>
                  <div className="settings-modal-body">
                    <p className="settings-modal-description">
                      {t('settings.system.analytics.clearHint', {
                        phrase: analyticsConfirmPhrase,
                      })}
                    </p>
                    <label className="settings-modal-label" htmlFor="clear-analytics-input">
                      {t('settings.system.analytics.confirmLabel')}
                    </label>
                    <input
                      id="clear-analytics-input"
                      className="input"
                      type="text"
                      value={clearAnalyticsInput}
                      placeholder={analyticsConfirmPhrase}
                      autoFocus
                      onChange={(event) => setClearAnalyticsInput(event.target.value)}
                    />
                  </div>
                  <div className="settings-modal-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleCloseClearAnalytics}
                      disabled={isClearingAnalytics}
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={handleClearAnalytics}
                      disabled={
                        isClearingAnalytics ||
                        clearAnalyticsInput.trim() !== analyticsConfirmPhrase
                      }
                    >
                      {isClearingAnalytics
                        ? t('settings.system.analytics.clearing')
                        : t('settings.system.analytics.confirmButton')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Actions: 仅保留重置，移除手动保存/导出/导入 */}
            <div className="settings-actions">
              <button className="btn btn-secondary" onClick={handleReset}>
                {t('settings.actions.reset')}
              </button>
            </div>

            {message && <div className="message">{message}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
