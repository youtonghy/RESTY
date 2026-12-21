import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../../store';
import * as api from '../../utils/api';
import { useTheme } from '../Common/ThemeProvider';
import { Dashboard } from '../../pages/Dashboard';

interface ReminderProps {
  isFullscreen?: boolean;
  mode?: 'break' | 'preBreak';
}

const TIMER_SYNC_KEY = 'resty-timer-sync';

export function Reminder({ isFullscreen = true, mode = 'break' }: ReminderProps) {
  const { t, i18n } = useTranslation();
  const timerPhase = useAppStore((state) => state.timerInfo.phase);
  const timerState = useAppStore((state) => state.timerInfo.state);
  const timerRemainingSeconds = useAppStore((state) => state.timerInfo.remainingSeconds);
  const timerTotalSeconds = useAppStore((state) => state.timerInfo.totalSeconds);
  const timerNextTransitionTime = useAppStore((state) => state.timerInfo.nextTransitionTime);
  const enableForceBreak = useAppStore((state) => state.settings.enableForceBreak);
  const reminderFullscreenDisplay = useAppStore(
    (state) => state.settings.reminderFullscreenDisplay
  );
  const reminderOpacity = useAppStore((state) => state.settings.opacity);
  const setTimerInfo = useAppStore((state) => state.setTimerInfo);
  const { effectiveTheme } = useTheme();
  const [optimisticSeconds, setOptimisticSeconds] = useState<number | null>(null);
  const [optimisticTargetTotal, setOptimisticTargetTotal] = useState<number | null>(null);
  const [isReady, setIsReady] = useState(false);
  const syncChannelRef = useRef<BroadcastChannel | null>(null);
  const safeRemainingSeconds = Math.max(0, timerRemainingSeconds);
  const isBreak = timerPhase === 'break';
  const canSkip = !enableForceBreak || !isBreak;
  const isPreBreak = mode === 'preBreak';
  const isPanelDisplay = !isPreBreak && isFullscreen && reminderFullscreenDisplay === 'panel';
  const isZh = i18n.language.startsWith('zh');
  // Compute base remaining seconds using nextTransitionTime for higher precision
  const computeBaseSeconds = useMemo(() => {
    return () => {
      let baseSeconds = safeRemainingSeconds;
      if (timerNextTransitionTime) {
        const endTs = Date.parse(timerNextTransitionTime);
        if (!Number.isNaN(endTs)) {
          const nowTs = Date.now();
          baseSeconds = Math.max(0, Math.floor((endTs - nowTs) / 1000));
        }
      }
      // Apply optimistic extension (if any)
      if (optimisticSeconds != null) {
        const deltaSec = Math.max(0, optimisticSeconds - safeRemainingSeconds);
        baseSeconds += deltaSec;
      }
      return baseSeconds;
    };
  }, [timerNextTransitionTime, safeRemainingSeconds, optimisticSeconds]);

  const [displaySeconds, setDisplaySeconds] = useState<number>(() => computeBaseSeconds());

  const isPaused = timerState === 'paused';

  // Keep local seconds ticking smoothly; a paused timer stays frozen.
  useEffect(() => {
    setDisplaySeconds(computeBaseSeconds());
    if (isPaused) return;
    const id = setInterval(() => {
      setDisplaySeconds((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [computeBaseSeconds, isPaused]);

  const mm = Math.floor(displaySeconds / 60);
  const ss = displaySeconds % 60;
  const formattedTime = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;

  const handleSkip = async () => {
    if (canSkip) {
      setOptimisticSeconds(null);
      setOptimisticTargetTotal(null);
      await api.skipPhase();
      await api.closeReminderWindow();
    }
  };

  const broadcastTimerSync = () => {
    if (syncChannelRef.current) {
      syncChannelRef.current.postMessage('timer-sync');
      return;
    }
    try {
      localStorage.setItem(TIMER_SYNC_KEY, Date.now().toString());
    } catch (err) {
      console.warn('Failed to broadcast timer sync:', err);
    }
  };

  const handleExtend = async () => {
    // Optimistically bump by 5 minutes (300 seconds) for immediate UI feedback
    setOptimisticSeconds((prev) => {
      const base = prev ?? safeRemainingSeconds;
      return base + 300;
    });
    setOptimisticTargetTotal((prev) => {
      const base = prev ?? timerTotalSeconds;
      return base + 300;
    });
    try {
      await api.extendPhase();
      try {
        const latest = await api.getTimerInfo();
        setTimerInfo(latest);
      } catch (err) {
        console.error('Failed to refresh timer info after extend:', err);
      }
      broadcastTimerSync();
    } catch (err) {
      // Revert optimistic update on failure
      setOptimisticSeconds(null);
      setOptimisticTargetTotal(null);
      console.error('Failed to extend phase:', err);
    }
  };

  const handleTogglePause = async () => {
    try {
      if (timerState === 'paused') {
        await api.resumeTimer();
      } else {
        await api.pauseTimer();
      }
      const latest = await api.getTimerInfo();
      setTimerInfo(latest);
      broadcastTimerSync();
    } catch (err) {
      console.error('Failed to toggle pause state:', err);
    }
  };

  // Reconcile optimistic state when real timer info catches up
  useEffect(() => {
    const shouldClearByTotal =
      optimisticTargetTotal != null && timerTotalSeconds >= optimisticTargetTotal;
    const shouldClearByRemaining =
      optimisticSeconds != null && safeRemainingSeconds >= optimisticSeconds - 2;

    if (timerPhase !== 'break' || shouldClearByTotal || shouldClearByRemaining) {
      if (optimisticSeconds != null) setOptimisticSeconds(null);
      if (optimisticTargetTotal != null) setOptimisticTargetTotal(null);
    }
  }, [
    safeRemainingSeconds,
    timerPhase,
    timerTotalSeconds,
    optimisticSeconds,
    optimisticTargetTotal,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const browserWindow = window as Window;
    let active = true;
    let unlistenPrepareClose: (() => void) | undefined;

    const syncFromBackend = () => {
      api.getTimerInfo().then((info) => {
        if (!active) return;
        setTimerInfo(info);
      }).catch((err) => {
        console.error('Failed to sync timer info:', err);
      });
    };

    const closeSyncResources = () => {
      if (syncChannelRef.current) {
        syncChannelRef.current.onmessage = null;
        syncChannelRef.current.close();
        syncChannelRef.current = null;
      }
    };

    void api
      .onReminderPrepareClose(() => {
        active = false;
        closeSyncResources();
        if (unlistenPrepareClose) {
          const dispose = unlistenPrepareClose;
          unlistenPrepareClose = undefined;
          dispose();
        }
      })
      .then((dispose) => {
        if (!active) {
          dispose();
          return;
        }
        unlistenPrepareClose = dispose;
      })
      .catch((err) => {
        console.warn('Failed to subscribe to reminder close cleanup:', err);
      });

    if ('BroadcastChannel' in browserWindow) {
      const channel = new BroadcastChannel(TIMER_SYNC_KEY);
      syncChannelRef.current = channel;
      channel.onmessage = (event) => {
        if (event.data === 'timer-sync') {
          syncFromBackend();
        }
      };
      return () => {
        active = false;
        closeSyncResources();
        if (unlistenPrepareClose) {
          unlistenPrepareClose();
          unlistenPrepareClose = undefined;
        }
      };
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === TIMER_SYNC_KEY) {
        syncFromBackend();
      }
    };

    browserWindow.addEventListener('storage', handleStorage);
    return () => {
      active = false;
      browserWindow.removeEventListener('storage', handleStorage);
      if (unlistenPrepareClose) {
        unlistenPrepareClose();
        unlistenPrepareClose = undefined;
      }
    };
  }, [setTimerInfo]);

  const skipLabel = t('reminder.actions.skip');
  const extendLabel = t('reminder.actions.extendShort');
  const pauseToggleLabel =
    timerState === 'paused'
      ? t('reminder.actions.resume')
      : t('reminder.actions.pause');
  const timerLabel = t('reminder.simpleLabel');
  const panelCountdownLabel = t('reminder.panel.breakCountdown', {
    defaultValue: isZh ? '休息倒计时' : 'Break countdown',
  });
  const panelActionLabel = t('reminder.panel.actionLabel', {
    defaultValue: isZh ? '休息倒计时操作' : 'Break countdown actions',
  });
  const panelSkipLabel = t('reminder.panel.skipBreak', {
    defaultValue: isZh ? '跳过休息' : 'Skip break',
  });
  const panelExtendLabel = t('reminder.panel.extendBreak', {
    defaultValue: isZh ? '增加5分钟' : 'Add 5 minutes',
  });
  const preBreakTitle = t('reminder.preBreak.title', {
    defaultValue: isZh ? '即将休息' : 'Break starts soon',
  });
  const preBreakMessage = t('reminder.preBreak.message', {
    defaultValue: isZh ? '还有 1 分钟进入休息时间。' : 'Your break starts in 1 minute.',
  });
  const preBreakCountdownLabel = t('reminder.preBreak.countdownLabel', {
    defaultValue: isZh ? '距离休息开始' : 'Until break starts',
  });

  const phaseClass = `phase-${timerPhase ?? 'break'}`;

  // Mark ready on the next paint to trigger panel fade-in.
  useEffect(() => {
    const raf = requestAnimationFrame(() => setIsReady(true));
    return () => {
      cancelAnimationFrame(raf);
    };
  }, []);

  const rootClassName = [
    'reminder',
    isPreBreak ? 'reminder-pre-break' : '',
    isFullscreen ? 'reminder-fullscreen' : 'reminder-floating',
    phaseClass,
    `theme-${effectiveTheme}`,
    isReady ? 'is-ready' : '',
    isPanelDisplay ? 'reminder-panel-mode' : '',
  ].join(' ');
  const rootStyle = {
    '--reminder-opacity': String(Math.max(0, Math.min(100, reminderOpacity)) / 100),
  } as CSSProperties;

  return (
    <div className={rootClassName} style={rootStyle}>
      {isPreBreak ? (
        <div
          className="reminder-panel reminder-pre-break-panel"
          role="dialog"
          aria-label={preBreakTitle}
        >
          <div className="reminder-content">
            <div className="reminder-simple-label">{preBreakCountdownLabel}</div>
            <div className="reminder-simple-timer" aria-live="polite">{formattedTime}</div>
            <h1 className="reminder-heading">{preBreakTitle}</h1>
            <p className="reminder-message">{preBreakMessage}</p>
          </div>
        </div>
      ) : isPanelDisplay ? (
        <div className="reminder-dashboard">
          <Dashboard
            isReadOnly
            nextCardAction={{
              primary: formattedTime,
              secondary: panelCountdownLabel,
              actionLabel: panelActionLabel,
              splitActions: {
                enabled: true,
                revealMode: 'hover',
                touchFallback: true,
                left: {
                  label: skipLabel,
                  onClick: handleSkip,
                  disabled: !canSkip,
                  title: !canSkip && isBreak ? t('reminder.forceBreakTooltip') : undefined,
                  ariaLabel: panelSkipLabel,
                },
                right: {
                  label: extendLabel,
                  onClick: handleExtend,
                  ariaLabel: panelExtendLabel,
                },
              },
            }}
          />
        </div>
      ) : (
        <>
          <div className="reminder-scene" aria-hidden="true">
            <div className="scene-group scene-day">
              <div className="scene scene-day-sky" />
              <div className="scene scene-day-sun" />
              <div className="scene scene-day-mountain scene-day-mountain-back" />
              <div className="scene scene-day-mountain scene-day-mountain-front" />
              <div className="scene scene-day-water" />
              <div className="scene scene-day-cloud scene-day-cloud-1" />
              <div className="scene scene-day-cloud scene-day-cloud-2" />
            </div>
            <div className="scene-group scene-night">
              <div className="scene scene-night-sky" />
              <div className="scene scene-night-stars" />
              <div className="scene scene-night-moon" />
              <div className="scene scene-night-city scene-night-city-back" />
              <div className="scene scene-night-city scene-night-city-front" />
              <div className="scene scene-night-haze" />
            </div>
            <div className="scene-phase-overlay" />
          </div>
          <div className="reminder-panel" role="dialog" aria-label={t('reminder.simpleLabel')}>
            <div className="reminder-content">
              <div className="reminder-simple-label">{timerLabel}</div>
              <div className="reminder-simple-timer" aria-live="polite">{formattedTime}</div>

              <div className="reminder-actions">
                <button
                  className="btn btn-secondary btn-lg"
                  onClick={handleTogglePause}
                >
                  {pauseToggleLabel}
                </button>

                <button
                  className="btn btn-secondary btn-lg"
                  onClick={handleSkip}
                  disabled={!canSkip}
                  title={!canSkip && isBreak ? t('reminder.forceBreakTooltip') : undefined}
                >
                  {skipLabel}
                </button>

                <button className="btn btn-primary btn-lg" onClick={handleExtend}>
                  {extendLabel}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
