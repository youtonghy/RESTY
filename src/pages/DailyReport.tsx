import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import * as api from '../utils/api';
import type { AnalyticsQuery, Session } from '../types';
import { augmentSessionsWithMoreRest } from '../utils/analytics';
import {
  effectiveOverlapSeconds,
  isCompletedBreak,
  isSettledBreak,
  localDayKeysForSession,
  toLocalDateKey,
} from '../utils/sessionStats';
import { debugError, debugLog, debugWarn } from '../utils/debug';
import { XIcon } from '../components/Common/Icons';
import { Badge } from '../components/reui/badge';

type ReportLevel = 'excellent' | 'good' | 'fair' | 'poor';

interface DailyStats {
  date: string;
  workDuration: number; // seconds
  restDuration: number; // seconds
  totalBreaks: number;
  completedBreaks: number;
  completionRate: number; // 0-100
  maxContinuousWork: number; // seconds
}

interface ReportCardData extends DailyStats {
  level: ReportLevel;
  scoreDetails: ScoreDetails;
}

interface ScoreDetails {
  score: number;
  continuousSteps: number;
  continuousPenalty: number;
  screenBasePenalty: number;
  screenExtraSteps: number;
  screenExtraPenalty: number;
  rawPenalty: number;
  appliedPenalty: number;
  capped: boolean;
}

// 日报评分阈值与扣分配置
const MIN_EFFECTIVE_BREAK_SEC = 180;
const SCORE_MAX = 100;
const SCORE_MIN = 20;
const CONTINUOUS_WORK_STEP_SEC = 40 * 60;
const CONTINUOUS_WORK_PENALTY = 5;
const SCREEN_BASE_SEC = 4 * 60 * 60;
const SCREEN_BASE_PENALTY = 5;
const SCREEN_STEP_SEC = 2 * 60 * 60;
const SCREEN_STEP_PENALTY = 10;

const PAGE_SIZE = 15;
const WINDOW_DAYS = 15;
const MAX_WINDOWS_PER_BATCH = 8;

const getBreakResetThreshold = (session: Session) =>
  Math.max(MIN_EFFECTIVE_BREAK_SEC, session.plannedDuration * 0.5);

// 计算最长连续专注时长
const calculateMaxContinuousWork = (
  sessions: Session[],
  getSeconds: (session: Session) => number
) => {
  const ordered = [...sessions].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  let currentWork = 0;
  let maxWork = 0;
  let previousEnd: number | null = null;

  ordered.forEach(session => {
    const duration = getSeconds(session);
    const startMs = new Date(session.startTime).getTime();
    const endMs = new Date(session.endTime).getTime();

    if (previousEnd !== null) {
      const gapSec = (startMs - previousEnd) / 1000;
      if (gapSec >= MIN_EFFECTIVE_BREAK_SEC) {
        currentWork = 0;
      }
    }

    if (session.type === 'break') {
      const resetThreshold = getBreakResetThreshold(session);
      if (duration >= resetThreshold) {
        currentWork = 0;
      }
    } else {
      currentWork += duration;
      if (currentWork > maxWork) {
        maxWork = currentWork;
      }
    }

    previousEnd = endMs;
  });

  return maxWork;
};

const calculateDailyScoreDetails = (stats: DailyStats): ScoreDetails => {
  const continuousSteps = Math.floor(stats.maxContinuousWork / CONTINUOUS_WORK_STEP_SEC);
  const continuousPenalty = continuousSteps * CONTINUOUS_WORK_PENALTY;

  let screenBasePenalty = 0;
  let screenExtraSteps = 0;
  let screenExtraPenalty = 0;

  if (stats.workDuration > SCREEN_BASE_SEC) {
    screenBasePenalty = SCREEN_BASE_PENALTY;
    const extraSec = stats.workDuration - SCREEN_BASE_SEC;
    screenExtraSteps = Math.floor(extraSec / SCREEN_STEP_SEC);
    screenExtraPenalty = screenExtraSteps * SCREEN_STEP_PENALTY;
  }

  const rawPenalty = continuousPenalty + screenBasePenalty + screenExtraPenalty;
  const maxPenalty = SCORE_MAX - SCORE_MIN;
  const appliedPenalty = Math.min(maxPenalty, rawPenalty);
  const score = SCORE_MAX - appliedPenalty;

  return {
    score,
    continuousSteps,
    continuousPenalty,
    screenBasePenalty,
    screenExtraSteps,
    screenExtraPenalty,
    rawPenalty,
    appliedPenalty,
    capped: rawPenalty > maxPenalty,
  };
};

const toLocalMiddayISOString = (date: Date) => {
  const d = new Date(date);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};

const endOfLocalDay = (base: Date) => {
  const d = new Date(base);
  d.setHours(23, 59, 59, 999);
  return d;
};

const startOfLocalDay = (base: Date) => {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  return d;
};

const previousLocalDayEnd = (base: Date) => {
  const d = new Date(base);
  d.setDate(d.getDate() - 1);
  d.setHours(23, 59, 59, 999);
  return d;
};

const getReportLevel = (score: number): ReportLevel => {
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 40) return 'fair';
  return 'poor';
};

// A session crossing midnight is listed under every day it overlaps; each day
// only counts the part of it that falls inside that day.
const groupSessionsByLocalDay = (sessions: Session[]) => {
  const map = new Map<string, Session[]>();
  sessions.forEach((session) => {
    localDayKeysForSession(session).forEach((key) => {
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(session);
      } else {
        map.set(key, [session]);
      }
    });
  });
  return map;
};

const buildDailyReport = (day: Date, daySessions: Session[]): ReportCardData | null => {
  const dayStartMs = startOfLocalDay(day).getTime();
  const dayEndMs = endOfLocalDay(day).getTime() + 1;
  const dayKey = toLocalDateKey(day);
  const secondsInDay = (session: Session) =>
    effectiveOverlapSeconds(session, dayStartMs, dayEndMs);

  let workSec = 0;
  let restSec = 0;
  let totalBreaks = 0;
  let completedBreaks = 0;

  daySessions.forEach((s) => {
    const dur = secondsInDay(s);
    if (s.type === 'work') {
      workSec += dur;
      return;
    }
    if (s.type !== 'break') return;
    restSec += dur;
    // Break counts belong to the day the break started; placeholders for a
    // break still in progress are not counted yet.
    if (toLocalDateKey(new Date(s.startTime)) !== dayKey || !isSettledBreak(s)) return;
    totalBreaks += 1;
    if (isCompletedBreak(s)) {
      completedBreaks += 1;
    }
  });

  const maxContinuousWork = calculateMaxContinuousWork(daySessions, secondsInDay);

  // If very little activity, skip
  if (workSec < 60 && totalBreaks === 0) {
    return null;
  }

  const completionRate =
    totalBreaks > 0 ? Math.round((completedBreaks / Math.max(1, totalBreaks)) * 100) : 0;

  const stats: DailyStats = {
    date: toLocalMiddayISOString(day),
    workDuration: workSec,
    restDuration: restSec,
    totalBreaks,
    completedBreaks,
    completionRate,
    maxContinuousWork,
  };

  const scoreDetails = calculateDailyScoreDetails(stats);
  const level = getReportLevel(scoreDetails.score);

  return {
    ...stats,
    level,
    scoreDetails,
  };
};

export function DailyReport() {
  const modern = useAppStore((state) => state.settings.uiTheme === 'modern');
  const { t, i18n } = useTranslation();
  const moreRestEnabled = useAppStore((state) => state.settings.moreRestEnabled);
  const [reports, setReports] = useState<ReportCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [activeReport, setActiveReport] = useState<ReportCardData | null>(null);

  // Callback ref: the sentinel mounts only after the initial load, so the
  // observer effect must re-run when the node appears.
  const [sentinelNode, setSentinelNode] = useState<HTMLDivElement | null>(null);
  const cursorEndRef = useRef<Date>(endOfLocalDay(new Date()));
  const earliestStartMsRef = useRef<number | null>(null);
  const requestSeqRef = useRef(0);
  const hasMoreRef = useRef(true);
  const inFlightSeqRef = useRef<number | null>(null);

  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  // 时长格式化：用于统计指标展示
  const formatDuration = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours > 0) {
      return `${hours}${t('common.hours')} ${minutes}${t('common.minutes')}`;
    }
    return `${minutes}${t('common.minutes')}`;
  };

  const formatReportDate = (date: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date(date));

  useEffect(() => {
    if (!activeReport) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActiveReport(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeReport]);

  const penaltyItems = activeReport
    ? [
        {
          key: 'continuous',
          show: activeReport.scoreDetails.continuousPenalty > 0,
          label: t('dailyReport.details.continuousPenalty', {
            count: activeReport.scoreDetails.continuousSteps,
          }),
          points: activeReport.scoreDetails.continuousPenalty,
        },
        {
          key: 'screen-base',
          show: activeReport.scoreDetails.screenBasePenalty > 0,
          label: t('dailyReport.details.screenBasePenalty'),
          points: activeReport.scoreDetails.screenBasePenalty,
        },
        {
          key: 'screen-extra',
          show: activeReport.scoreDetails.screenExtraPenalty > 0,
          label: t('dailyReport.details.screenExtraPenalty', {
            count: activeReport.scoreDetails.screenExtraSteps,
          }),
          points: activeReport.scoreDetails.screenExtraPenalty,
        },
      ].filter((item) => item.show)
    : [];

  const fetchNextPage = useCallback(
    async (seq: number) => {
      const page: ReportCardData[] = [];
      let cursorEnd = cursorEndRef.current;
      let scannedWindows = 0;

      debugLog('daily-report', 'fetch page start', {
        seq,
        cursorEnd: cursorEnd.toISOString(),
        earliestStart: earliestStartMsRef.current,
      });

      while (page.length < PAGE_SIZE && scannedWindows < MAX_WINDOWS_PER_BATCH) {
        scannedWindows += 1;
        const earliestStartMs = earliestStartMsRef.current;
        if (earliestStartMs !== null && cursorEnd.getTime() < earliestStartMs) {
          break;
        }

        const windowEnd = endOfLocalDay(cursorEnd);
        const windowStart = startOfLocalDay(windowEnd);
        windowStart.setDate(windowStart.getDate() - (WINDOW_DAYS - 1));

        const query: AnalyticsQuery = {
          startDate: windowStart.toISOString(),
          endDate: windowEnd.toISOString(),
        };

        const queryStartedAt = performance.now();
        const data = await api.getAnalytics(query);
        debugLog('daily-report', 'analytics window loaded', {
          seq,
          scannedWindows,
          startDate: query.startDate,
          endDate: query.endDate,
          sessions: data.sessions.length,
          durationMs: Math.round(performance.now() - queryStartedAt),
        });

        if (requestSeqRef.current !== seq) {
          return {
            page: [] as ReportCardData[],
            nextCursorEnd: cursorEndRef.current,
            reachedEnd: false,
            aborted: true,
          };
        }

        const sessions = augmentSessionsWithMoreRest(data.sessions, moreRestEnabled);
        const sessionsByDay = groupSessionsByLocalDay(sessions);

        let lastProcessedDay = windowStart;

        for (let offset = 0; offset < WINDOW_DAYS; offset += 1) {
          const day = new Date(windowEnd);
          day.setDate(day.getDate() - offset);
          lastProcessedDay = day;

          const dayKey = toLocalDateKey(day);
          const daySessions = sessionsByDay.get(dayKey) ?? [];
          if (daySessions.length === 0) {
            continue;
          }

          const report = buildDailyReport(day, daySessions);
          if (!report) {
            continue;
          }

          page.push(report);
          if (page.length >= PAGE_SIZE) {
            break;
          }
        }

        cursorEnd = previousLocalDayEnd(lastProcessedDay);
      }

      const earliestStartMs = earliestStartMsRef.current;
      const reachedEnd = earliestStartMs !== null && cursorEnd.getTime() < earliestStartMs;

      if (!reachedEnd && page.length < PAGE_SIZE && scannedWindows >= MAX_WINDOWS_PER_BATCH) {
        debugWarn('daily-report', 'page scan paused before reaching the end', {
          seq,
          scannedWindows,
          collected: page.length,
          nextCursorEnd: cursorEnd.toISOString(),
        });
      }

      debugLog('daily-report', 'fetch page done', {
        seq,
        scannedWindows,
        collected: page.length,
        reachedEnd,
        nextCursorEnd: cursorEnd.toISOString(),
      });

      return {
        page,
        nextCursorEnd: cursorEnd,
        reachedEnd,
        aborted: false,
      };
    },
    [moreRestEnabled]
  );

  const loadMore = useCallback(async () => {
    const seq = requestSeqRef.current;
    if (!hasMoreRef.current) return;
    if (inFlightSeqRef.current === seq) return;

    inFlightSeqRef.current = seq;
    setLoadingMore(true);

    try {
      debugLog('daily-report', 'load more start', { seq });
      const result = await fetchNextPage(seq);
      if (requestSeqRef.current !== seq || result.aborted) {
        return;
      }

      cursorEndRef.current = result.nextCursorEnd;

      if (result.page.length > 0) {
        setReports((prev) => [...prev, ...result.page]);
      }

      if (result.reachedEnd) {
        hasMoreRef.current = false;
        setHasMore(false);
      }
    } catch (error) {
      debugError('daily-report', 'load more failed', error);
      console.error('Failed to load more daily reports:', error);
    } finally {
      if (inFlightSeqRef.current === seq) {
        inFlightSeqRef.current = null;
      }
      if (requestSeqRef.current === seq) {
        setLoadingMore(false);
      }
    }
  }, [fetchNextPage]);

  useEffect(() => {
    let active = true;
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;

    hasMoreRef.current = true;
    setHasMore(true);
    setLoading(true);
    setLoadingMore(false);
    setReports([]);
    setActiveReport(null);
    cursorEndRef.current = endOfLocalDay(new Date());

    const loadInitial = async () => {
      try {
        debugLog('daily-report', 'initial load start', { seq });
        const bounds = await api.getSessionsBounds();
        if (!active || requestSeqRef.current !== seq) return;

        const earliestStartMs = bounds.earliestStart
          ? new Date(bounds.earliestStart).getTime()
          : null;
        earliestStartMsRef.current = earliestStartMs;

        const latestEnd = bounds.latestEnd ? new Date(bounds.latestEnd) : null;
        if (latestEnd && !Number.isNaN(latestEnd.getTime())) {
          cursorEndRef.current = endOfLocalDay(latestEnd);
        }

        debugLog('daily-report', 'session bounds loaded', {
          seq,
          earliestStart: bounds.earliestStart,
          latestEnd: bounds.latestEnd,
          initialCursorEnd: cursorEndRef.current.toISOString(),
        });

        if (earliestStartMs === null) {
          hasMoreRef.current = false;
          setHasMore(false);
          return;
        }

        const result = await fetchNextPage(seq);
        if (!active || requestSeqRef.current !== seq || result.aborted) return;

        cursorEndRef.current = result.nextCursorEnd;
        setReports(result.page);

        if (result.reachedEnd) {
          hasMoreRef.current = false;
          setHasMore(false);
        }
      } catch (error) {
        debugError('daily-report', 'initial load failed', error);
        console.error('Failed to load daily reports:', error);
      } finally {
        if (!active) return;
        if (requestSeqRef.current !== seq) return;
        setLoading(false);
      }
    };

    void loadInitial();

    return () => {
      active = false;
    };
  }, [fetchNextPage]);

  useEffect(() => {
    if (!hasMore || loadingMore) return;
    const node = sentinelNode;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry?.isIntersecting) {
          void loadMore();
        }
      },
      { rootMargin: '240px 0px', threshold: 0 }
    );

    observer.observe(node);

    return () => {
      observer.disconnect();
    };
    // Re-observing after each page fires again if the sentinel is still in
    // view, so short pages keep loading until the viewport is filled.
  }, [hasMore, loadMore, loadingMore, sentinelNode]);

  // 加载中状态
  if (loading) {
    return (
      <div className="page daily-report-page">
        <div className="container">
          <div className="loading">{t('common.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="page daily-report-page">
      <div className="container">
        <h1 className="page-title">{t('dailyReport.title')}</h1>
        
        {/* 无数据时展示空态 */}
        {reports.length === 0 ? (
          <div className="empty-state">
            <p>{t('dailyReport.empty')}</p>
          </div>
        ) : (
          <div className="report-timeline">
            {reports.map((report) => (
              <div key={report.date} className={`report-card-container`}>
                <div className={`timeline-dot level-${report.level}`} />
                <button
                  type="button"
                  className={`report-card level-${report.level}`}
                  onClick={() => setActiveReport(report)}
                >
                  {modern ? (
                    <div className="report-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <div className="report-date" style={{ margin: 0 }}>{formatReportDate(report.date)}</div>
                      <Badge
                        variant={
                          report.level === 'excellent'
                            ? 'success-light'
                            : report.level === 'good'
                              ? 'primary-light'
                              : report.level === 'fair'
                                ? 'warning-light'
                                : 'destructive-light'
                        }
                        size="sm"
                      >
                        {t(`dailyReport.templates.${report.level}.title`)}
                      </Badge>
                    </div>
                  ) : (
                    <div className="report-date">{formatReportDate(report.date)}</div>
                  )}
                  <div className="report-title">
                    {t(`dailyReport.templates.${report.level}.title`)}
                  </div>
                  <div className="report-message">
                    {t(`dailyReport.templates.${report.level}.message`)}
                  </div>
                  
                  <div className="report-metrics">
                    <div className="metric-item">
                      <span className="metric-value">{formatDuration(report.workDuration)}</span>
                      <span className="metric-label">{t('dailyReport.metrics.workDuration')}</span>
                    </div>
                    <div className="metric-item">
                      <span className="metric-value">{formatDuration(report.restDuration)}</span>
                      <span className="metric-label">{t('dailyReport.metrics.restDuration')}</span>
                    </div>
                    <div className="metric-item">
                      <span className="metric-value">{report.completionRate}%</span>
                      <span className="metric-label">{t('dailyReport.metrics.completionRate')}</span>
                    </div>
                  </div>
                </button>
              </div>
            ))}

            {hasMore && (
              <div
                ref={setSentinelNode}
                aria-hidden="true"
                style={{ height: 1, width: '100%' }}
              />
            )}

            {loadingMore && (
              <div className="loading" style={{ padding: '1rem 0', textAlign: 'center' }}>
                {t('common.loading')}
              </div>
            )}
          </div>
        )}
        {activeReport && (
          <div
            className="daily-report-modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-labelledby="daily-report-score-title"
            onClick={() => setActiveReport(null)}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
          >
            <div
              className="daily-report-modal"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="daily-report-modal-header">
                <div>
                  <h2 className="daily-report-modal-title" id="daily-report-score-title">
                    {t('dailyReport.details.title')}
                  </h2>
                  <div className="daily-report-modal-date">{formatReportDate(activeReport.date)}</div>
                </div>
                <button
                  type="button"
                  className="daily-report-modal-close"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setActiveReport(null);
                  }}
                  aria-label={t('common.close')}
                >
                  {modern ? <XIcon size={16} /> : '×'}
                </button>
              </div>
              <div className="daily-report-modal-body">
                <div className="daily-report-score">
                  <div className="daily-report-score-label">{t('dailyReport.details.scoreLabel')}</div>
                  <div className="daily-report-score-value">
                    {activeReport.scoreDetails.score}
                    <span className="daily-report-score-unit">/100</span>
                  </div>
                </div>
                <div className="daily-report-penalties">
                  <div className="daily-report-penalties-title">
                    {t('dailyReport.details.penaltyTitle')}
                  </div>
                  {penaltyItems.length === 0 ? (
                    <div className="daily-report-penalties-empty">{t('dailyReport.details.noPenalty')}</div>
                  ) : (
                    <ul className="daily-report-penalties-list">
                      {penaltyItems.map((item) => (
                        <li key={item.key} className="daily-report-penalty-item">
                          <span className="daily-report-penalty-label">{item.label}</span>
                          <span className="daily-report-penalty-value">
                            {t('dailyReport.details.penaltyValue', { points: item.points })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="daily-report-penalties-total">
                    <span className="daily-report-penalties-total-label">
                      {t('dailyReport.details.totalPenalty')}
                    </span>
                    <span className="daily-report-penalties-total-value">
                      {t('dailyReport.details.penaltyValue', {
                        points: activeReport.scoreDetails.appliedPenalty,
                      })}
                    </span>
                  </div>
                  {activeReport.scoreDetails.capped && (
                    <div className="daily-report-penalties-note">
                      {t('dailyReport.details.cappedNote')}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
