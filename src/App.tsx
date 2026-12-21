import { Suspense, lazy, useCallback, useEffect, useRef } from 'react';
import {
  HashRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { convertFileSrc } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { ThemeProvider } from './components/Common/ThemeProvider';
import { Layout } from './components/Common/Layout';
import { Dashboard } from './pages/Dashboard';
import { getAchievementDefinitionById } from './features/achievements/definitions';
import {
  clearRestStartsSoonNotification,
  notifyAchievementUnlocked,
  notifyRestStartsSoon,
} from './services/notifications';
import { useAppStore } from './store';
import type { Settings as AppSettings } from './types';
import * as api from './utils/api';
import { changeLanguage, normalizeLanguage } from './i18n';
import { isNewerVersion } from './utils/version';
import { debugLog } from './utils/debug';
import './i18n';

// Secondary pages and the auxiliary windows load on demand so the main
// window's startup bundle only carries the dashboard.
const Reminder = lazy(() =>
  import('./components/Reminder/Reminder').then((m) => ({ default: m.Reminder }))
);
const TrayMenu = lazy(() =>
  import('./components/TrayMenu/TrayMenu').then((m) => ({ default: m.TrayMenu }))
);
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Analytics = lazy(() =>
  import('./pages/Analytics').then((m) => ({ default: m.Analytics }))
);
const DailyReport = lazy(() =>
  import('./pages/DailyReport').then((m) => ({ default: m.DailyReport }))
);
const Achievements = lazy(() =>
  import('./pages/Achievements').then((m) => ({ default: m.Achievements }))
);

function PageFallback() {
  const { t } = useTranslation();
  return (
    <div className="page">
      <div className="container">
        <div className="loading">{t('common.loading')}</div>
      </div>
    </div>
  );
}

/**
 * Helper to cleanup event unsubscribers safely
 */
const cleanupUnsubscribers = (
  unsubscribers: Array<Promise<() => void>>,
  isMountedRef: React.MutableRefObject<boolean>
) => {
  unsubscribers.forEach((p) =>
    p.then((unsub) => {
      // Only unsubscribe if component is still mounted or being unmounted
      // This prevents race conditions during rapid mount/unmount cycles
      unsub();
    }).catch((err) => {
      // Ignore errors during cleanup (component may have unmounted)
      if (isMountedRef.current) {
        console.warn('Failed to cleanup event listener:', err);
      }
    })
  );
};

const PRE_BREAK_NOTIFICATION_WINDOW_MS = 60_000;
const PRE_BREAK_NOTIFICATION_MIN_MS = 5_000;
const PRE_BREAK_REMINDER_WINDOW_AUTO_CLOSE_MS = 10_000;

const isWindowsPlatform = () =>
  typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);

/**
 * 根应用组件：负责初始化设置、监听 Tauri 后端事件，并配置全局路由/主题。
 */
function App() {
  const { i18n } = useTranslation();
  const settings = useAppStore((state) => state.settings);
  const timerPhase = useAppStore((state) => state.timerInfo.phase);
  const setTimerInfo = useAppStore((state) => state.setTimerInfo);
  const setAppVersion = useAppStore((state) => state.setAppVersion);
  const setUpdateManifest = useAppStore((state) => state.setUpdateManifest);
  const analyticsDisabled = settings.disableAnalytics;

  const isReminderWindow = (() => {
    if (typeof window === 'undefined') return false;
    const hash = window.location.hash.replace(/^#\/?/, '');
    return hash.startsWith('reminder') || hash.startsWith('pre-break-reminder');
  })();

  const isPreBreakReminderWindow = (() => {
    if (typeof window === 'undefined') return false;
    const hash = window.location.hash.replace(/^#\/?/, '');
    return hash.startsWith('pre-break-reminder');
  })();

  const isTrayMenuWindow = (() => {
    if (typeof window === 'undefined') return false;
    const hash = window.location.hash.replace(/^#\/?/, '');
    return hash.startsWith('tray-menu');
  })();

  const isSpecialWindow = isReminderWindow || isTrayMenuWindow;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentTrackRef = useRef<string | null>(null);
  const restMusicRequestRef = useRef(0);
  const notifiedAchievementKeysRef = useRef<Set<string>>(new Set());
  const preBreakNotifiedTargetRef = useRef<string | null>(null);
  const preBreakScheduledTargetRef = useRef<string | null>(null);
  const preBreakNotificationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopRestMusic = useCallback(() => {
    restMusicRequestRef.current += 1;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.src = '';
    }
    audioRef.current = null;
    currentTrackRef.current = null;
  }, []);

  const startRestMusic = useCallback(
    async (enabled: boolean, directory: string) => {
      if (isSpecialWindow) return;
      if (!enabled || !directory) {
        stopRestMusic();
        return;
      }

      const previousTrack = currentTrackRef.current;
      const requestId = restMusicRequestRef.current + 1;
      restMusicRequestRef.current = requestId;

      try {
        const files = await api.getRestMusicFiles();
        if (restMusicRequestRef.current !== requestId) return;
        if (files.length === 0) {
          stopRestMusic();
          return;
        }

        let nextTrack = files[Math.floor(Math.random() * files.length)];
        if (files.length > 1 && previousTrack) {
          const maxAttempts = files.length;
          let attempts = 0;
          while (nextTrack === previousTrack && attempts < maxAttempts) {
            nextTrack = files[Math.floor(Math.random() * files.length)];
            attempts += 1;
          }
        }

        const existingAudio = audioRef.current;
        if (existingAudio) {
          existingAudio.pause();
          existingAudio.src = '';
        }
        audioRef.current = null;
        currentTrackRef.current = null;

        const audio = new Audio(convertFileSrc(nextTrack));
        audio.loop = true;
        audioRef.current = audio;
        currentTrackRef.current = nextTrack;

        try {
          await audio.play();
          if (restMusicRequestRef.current !== requestId) {
            audio.pause();
            audio.src = '';
          }
        } catch (error) {
          console.error('Failed to play rest music:', error);
          if (audioRef.current === audio) {
            audioRef.current = null;
            currentTrackRef.current = null;
          }
        }
      } catch (error) {
        console.error('Failed to load rest music files:', error);
        if (restMusicRequestRef.current === requestId) {
          stopRestMusic();
        }
      }
    },
    [isSpecialWindow, stopRestMusic]
  );

  const clearPreBreakNotificationTimer = useCallback(() => {
    if (preBreakNotificationTimerRef.current) {
      clearTimeout(preBreakNotificationTimerRef.current);
      preBreakNotificationTimerRef.current = null;
    }
    preBreakScheduledTargetRef.current = null;
  }, []);

  const sendPreBreakNotification = useCallback(
    async (nextBreakTime: string) => {
      if (preBreakNotifiedTargetRef.current === nextBreakTime) return;

      const millisUntilBreak = Date.parse(nextBreakTime) - Date.now();
      if (
        Number.isNaN(millisUntilBreak) ||
        millisUntilBreak <= PRE_BREAK_NOTIFICATION_MIN_MS
      ) {
        return;
      }

      preBreakNotifiedTargetRef.current = nextBreakTime;
      const supportsPreBreakActions = isWindowsPlatform();
      const notificationResult = await notifyRestStartsSoon(
        i18n.t('notifications.restStartSoon.title', {
          defaultValue: 'Break starts soon',
        }),
        i18n.t('notifications.restStartSoon.body', {
          defaultValue: 'Break starts in 1 minute.',
        }),
        {
          dismiss: i18n.t('notifications.restStartSoon.dismissAction', {
            defaultValue: 'Got it',
          }),
          breakNow: i18n.t('notifications.restStartSoon.breakNowAction', {
            defaultValue: 'Break now',
          }),
        },
        supportsPreBreakActions ? 'actions' : 'plain'
      );
      if (notificationResult === 'permissionMissing') {
        console.warn('Pre-break system notification was skipped because permission is missing.');
      }
    },
    [i18n]
  );

  const schedulePreBreakNotification = useCallback(
    (nextBreakTime: string | null | undefined, remainingSeconds?: number) => {
      const preBreakEnabled = useAppStore.getState().settings.restStartSoonNotificationEnabled;
      if (isSpecialWindow || !preBreakEnabled || !nextBreakTime) {
        clearPreBreakNotificationTimer();
        return;
      }

      const millisUntilBreak = Date.parse(nextBreakTime) - Date.now();
      if (Number.isNaN(millisUntilBreak)) {
        clearPreBreakNotificationTimer();
        return;
      }

      if (
        preBreakNotifiedTargetRef.current &&
        preBreakNotifiedTargetRef.current !== nextBreakTime
      ) {
        preBreakNotifiedTargetRef.current = null;
        void clearRestStartsSoonNotification();
      }

      if (preBreakNotifiedTargetRef.current === nextBreakTime) {
        clearPreBreakNotificationTimer();
        return;
      }

      const isPhaseTransition = remainingSeconds != null && remainingSeconds <= 1;
      if (
        !isPhaseTransition &&
        millisUntilBreak > PRE_BREAK_NOTIFICATION_MIN_MS &&
        millisUntilBreak <= PRE_BREAK_NOTIFICATION_WINDOW_MS
      ) {
        clearPreBreakNotificationTimer();
        void sendPreBreakNotification(nextBreakTime);
        return;
      }

      const delayMs = millisUntilBreak - PRE_BREAK_NOTIFICATION_WINDOW_MS;
      if (delayMs > 0) {
        // Avoid tearing down and recreating the same timeout on every 1-second tick.
        if (
          preBreakNotificationTimerRef.current !== null &&
          preBreakScheduledTargetRef.current === nextBreakTime
        ) {
          return;
        }
        clearPreBreakNotificationTimer();
        preBreakScheduledTargetRef.current = nextBreakTime;
        preBreakNotificationTimerRef.current = setTimeout(() => {
          preBreakNotificationTimerRef.current = null;
          preBreakScheduledTargetRef.current = null;
          void sendPreBreakNotification(nextBreakTime);
        }, delayMs);
      } else {
        clearPreBreakNotificationTimer();
      }
    },
    [
      clearPreBreakNotificationTimer,
      isSpecialWindow,
      sendPreBreakNotification,
    ]
  );

  useEffect(() => {
    // Track mounted state to prevent state updates after unmount
    const isMountedRef = { current: true };

    /**
     * 根据当前阶段处理窗口清理与休息音乐。
     * 休息提醒窗口由 Rust 侧 `show-break-reminder` 事件统一打开，避免重复聚焦/恢复窗口状态。
     */
    const handlePhaseSideEffects = (phase: string, settingsOverride?: AppSettings) => {
      if (!isMountedRef.current) return;

      const activeSettings = settingsOverride ?? useAppStore.getState().settings;

      if (!isSpecialWindow) {
        if (phase === 'break') {
          void api.closePreBreakReminderWindow();
        } else {
          api.closeReminderWindow().catch((error) => {
            console.error('Failed to close reminder window:', error);
          });
        }

        if (phase === 'break') {
          void startRestMusic(activeSettings.restMusicEnabled, activeSettings.restMusicDirectory);
        } else {
          stopRestMusic();
        }
      }
    };

    // 初始化加载持久化设置，并同步语言环境
    api.loadSettings().then(async (loaded) => {
      if (!isMountedRef.current) return;

      const normalizedLanguage = normalizeLanguage(loaded.language);
      const normalizedSettings = {
        ...loaded,
        language: normalizedLanguage,
      } as AppSettings;

      useAppStore.getState().setSettings(normalizedSettings);
      await changeLanguage(normalizedLanguage);

      if (!import.meta.env.DEV) {
        // Sync autostart with persisted setting outside dev to keep startup responsive.
        api.setAutostart(loaded.autostart).catch((error) => {
          console.error('Failed to sync autostart on init:', error);
        });
      }

      // Ensure main window is visible after frontend initialization (skip for reminder window)
      // This is a fallback in case backend setup didn't show the window
      // Menu-bar-only mode (macOS) starts hidden like silent autostart; the
      // backend already normalizes the flag to false on other platforms.
      if (!isSpecialWindow && !loaded.silentAutostart && !loaded.macosMenuBarOnly) {
        api.showMainWindow().catch((error) => {
          console.error('Failed to show main window:', error);
        });
      }
    }).catch((error) => {
      console.error('Failed to load settings:', error);
    });

    // Set up event listeners
    const unsubscribers: Array<Promise<() => void>> = [];

    // Listen for timer updates
    unsubscribers.push(
      api.onTimerUpdate((info) => {
        if (!isMountedRef.current) return;

        const store = useAppStore.getState();
        const previousPhase = store.timerInfo.phase;
        store.setTimerInfo(info);

        if (!isSpecialWindow) {
          const breakCompleted = previousPhase === 'break' && info.phase === 'work';
          const switchedToIdle = previousPhase !== 'idle' && info.phase === 'idle';
          if (breakCompleted || switchedToIdle) {
            preBreakNotifiedTargetRef.current = null;
            void clearRestStartsSoonNotification();
          }

          const preBreakEnabled = store.settings.restStartSoonNotificationEnabled;
          if (!preBreakEnabled) {
            if (preBreakNotifiedTargetRef.current) {
              preBreakNotifiedTargetRef.current = null;
              void clearRestStartsSoonNotification();
              void api.closePreBreakReminderWindow();
            }
          } else if (info.phase === 'work' && info.state === 'running') {
            const nextBreakTime = info.nextBreakTime ?? null;
            if (!nextBreakTime) {
              if (preBreakNotifiedTargetRef.current) {
                preBreakNotifiedTargetRef.current = null;
                void clearRestStartsSoonNotification();
                void api.closePreBreakReminderWindow();
              }
              clearPreBreakNotificationTimer();
            } else {
              schedulePreBreakNotification(nextBreakTime, info.remainingSeconds);
            }
          }
        }

        if (previousPhase !== info.phase) {
          handlePhaseSideEffects(info.phase, store.settings);
        }
      })
    );

    unsubscribers.push(
      api.onSettingsChange((nextSettings) => {
        if (!isMountedRef.current) return;
        const normalizedLanguage = normalizeLanguage(nextSettings.language);
        useAppStore.getState().setSettings({
          ...nextSettings,
          language: normalizedLanguage,
        } as AppSettings);
        if (i18n.language !== normalizedLanguage) {
          changeLanguage(normalizedLanguage).catch((error) => {
            console.error('Failed to change language after settings update:', error);
          });
        }
      })
    );

    // For reminder window, proactively fetch timer info once for immediate render
    // and tear down all Tauri event listeners cleanly before native window destruction.
    if (isSpecialWindow) {
      api.getTimerInfo().then((info) => {
        if (isMountedRef.current) {
          setTimerInfo(info);
        }
      }).catch((error) => {
        console.error('Failed to load timer info:', error);
      });

      if (isReminderWindow) {
        unsubscribers.push(
          api.onReminderPrepareClose(() => {
            if (!isMountedRef.current) return;
            isMountedRef.current = false;
            cleanupUnsubscribers(unsubscribers, isMountedRef);
          })
        );
      }
    }

    let preBreakNativeListenerDispose: (() => void) | null = null;
    if (!isSpecialWindow) {
      const handlePreBreakAction = (actionId: string) => {
        if (actionId !== 'dismiss' && actionId !== 'break-now') return;
        // 对于 "break-now" 立刻进入休息，阶段切换会由其它逻辑清理 ref；
        // 对于 "dismiss" 保留 ref，避免同一个 nextBreakTime 再次触发通知，
        // 否则点击“知道了”关闭通知后会立刻被下一次 timer 更新再弹出一次。
        if (actionId === 'break-now') {
          preBreakNotifiedTargetRef.current = null;
        }
        void clearRestStartsSoonNotification();
        void api.closePreBreakReminderWindow();
        if (actionId === 'break-now') {
          const currentPhase = useAppStore.getState().timerInfo.phase;
          const enterBreak =
            currentPhase === 'break' ? Promise.resolve() : api.startBreak();
          enterBreak.catch((error) => {
            console.error('Failed to start break immediately:', error);
          });
        }
      };

      api
        .onPreBreakAction(handlePreBreakAction)
        .then((unsub) => {
          if (!isMountedRef.current) {
            unsub();
            return;
          }
          preBreakNativeListenerDispose = unsub;
        })
        .catch((error) => {
          console.warn('Failed to register native pre-break action listener:', error);
        });
    }

    // 清理事件监听，避免内存泄漏
    return () => {
      isMountedRef.current = false;
      cleanupUnsubscribers(unsubscribers, isMountedRef);
      if (preBreakNativeListenerDispose) {
        preBreakNativeListenerDispose();
        preBreakNativeListenerDispose = null;
      }
      if (!isSpecialWindow) {
        stopRestMusic();
        clearPreBreakNotificationTimer();
        void clearRestStartsSoonNotification();
        void api.closePreBreakReminderWindow();
        preBreakNotifiedTargetRef.current = null;
      }
    };
  }, [
    clearPreBreakNotificationTimer,
    i18n,
    isSpecialWindow,
    schedulePreBreakNotification,
    setTimerInfo,
    startRestMusic,
    stopRestMusic,
  ]);

  // Update language when settings change
  useEffect(() => {
    const lang = normalizeLanguage(settings.language);
    if (i18n.language !== lang) {
      changeLanguage(lang).catch((error) => {
        console.error('Failed to change language:', error);
      });
    }
  }, [settings.language, i18n]);

  useEffect(() => {
    if (isSpecialWindow) return;
    if (settings.restStartSoonNotificationEnabled) return;

    clearPreBreakNotificationTimer();
    preBreakNotifiedTargetRef.current = null;
    void clearRestStartsSoonNotification();
    void api.closePreBreakReminderWindow();
  }, [
    clearPreBreakNotificationTimer,
    isSpecialWindow,
    settings.restStartSoonNotificationEnabled,
  ]);

  useEffect(() => {
    if (isSpecialWindow) return;

    if (!settings.restMusicEnabled) {
      stopRestMusic();
      return;
    }

    if (timerPhase === 'break') {
      void startRestMusic(settings.restMusicEnabled, settings.restMusicDirectory);
    }
  }, [
    isSpecialWindow,
    settings.restMusicEnabled,
    settings.restMusicDirectory,
    timerPhase,
    startRestMusic,
    stopRestMusic,
  ]);

  useEffect(() => {
    if (isSpecialWindow) return;

    const checkForUpdates = async () => {
      try {
        const currentVersion = await getVersion();
        if (currentVersion) {
          setAppVersion(currentVersion);
        }

        if (import.meta.env.DEV) {
          debugLog('updates', 'skip update check in dev');
          return;
        }

        const shouldRunAutoSilentUpdate =
          isWindowsPlatform() && settings.autoSilentUpdateEnabled;

        if (shouldRunAutoSilentUpdate) {
          setUpdateManifest(null);
          return;
        }

        const manifest = await api.checkForUpdates();
        if (manifest?.version && isNewerVersion(manifest.version, currentVersion)) {
          setUpdateManifest(manifest);
        } else {
          setUpdateManifest(null);
        }
      } catch (error) {
        console.error('Failed to check for updates:', error);
      }
    };

    void checkForUpdates();
  }, [isSpecialWindow, setAppVersion, setUpdateManifest, settings.autoSilentUpdateEnabled]);

  useEffect(() => {
    if (!isPreBreakReminderWindow) return undefined;

    const closeTimer = window.setTimeout(() => {
      void api.closePreBreakReminderWindow();
    }, PRE_BREAK_REMINDER_WINDOW_AUTO_CLOSE_MS);

    return () => window.clearTimeout(closeTimer);
  }, [isPreBreakReminderWindow]);

  useEffect(() => {
    if (isSpecialWindow) {
      return;
    }

    const isMountedRef = { current: true };
    const unsubscribers: Array<Promise<() => void>> = [];

    unsubscribers.push(
      api.onAchievementUnlocked((achievement) => {
        if (!isMountedRef.current) {
          return;
        }

        const dedupeKey = `${achievement.id}:${achievement.unlockedAt ?? ''}`;
        if (notifiedAchievementKeysRef.current.has(dedupeKey)) {
          return;
        }
        notifiedAchievementKeysRef.current.add(dedupeKey);

        const definition = getAchievementDefinitionById(achievement.id);
        const achievementName = definition
          ? i18n.t(definition.titleKey, definition.titleParams ?? {})
          : achievement.id;

        void notifyAchievementUnlocked(
          i18n.t('achievements.unlockModal.title', { defaultValue: 'Achievement Unlocked' }),
          i18n.t('achievements.unlockModal.body', {
            defaultValue: 'Unlocked achievement: {{name}}',
            name: achievementName,
          })
        );
      })
    );

    return () => {
      isMountedRef.current = false;
      cleanupUnsubscribers(unsubscribers, isMountedRef);
    };
  }, [i18n, isSpecialWindow]);

  return (
    <ThemeProvider>
      {isTrayMenuWindow ? (
        <Suspense fallback={null}>
          <TrayMenu />
        </Suspense>
      ) : isReminderWindow ? (
        <Suspense fallback={null}>
          <Reminder
            isFullscreen={!isPreBreakReminderWindow && settings.reminderMode === 'fullscreen'}
            mode={isPreBreakReminderWindow ? 'preBreak' : 'break'}
          />
        </Suspense>
      ) : (
        <HashRouter>
          {/* Bridge: listen to backend events and navigate */}
          <RouteDebugLogger />
          <RouteEventBridge />
          <Layout>
            <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              {!analyticsDisabled && (
                <Route path="/daily-report" element={<DailyReport />} />
              )}
              <Route path="/settings" element={<Settings />} />
              {!analyticsDisabled && <Route path="/analytics" element={<Analytics />} />}
              {!analyticsDisabled && (
                <Route path="/achievements" element={<Achievements />} />
              )}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
          </Layout>
        </HashRouter>
      )}
    </ThemeProvider>
  );
}

export default App;

function RouteDebugLogger() {
  const location = useLocation();

  useEffect(() => {
    debugLog('route', 'location changed', {
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      href: window.location.href,
    });
  }, [location.hash, location.pathname, location.search]);

  return null;
}

/**
 * A tiny component that subscribes to backend events and performs router navigation.
 */
function RouteEventBridge() {
  const navigate = useNavigate();
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubs: Array<Promise<() => void>> = [];
    unsubs.push(
      api.onOpenSettings(() => {
        if (isMountedRef.current) {
          navigate('/settings');
        }
      })
    );
    return () => {
      isMountedRef.current = false;
      cleanupUnsubscribers(unsubs, isMountedRef);
    };
  }, [navigate]);
  return null;
}
