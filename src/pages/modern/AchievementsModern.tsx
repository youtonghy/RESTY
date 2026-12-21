import { useCallback, useEffect, useMemo, useState, type ReactNode, type SVGProps } from 'react';
import { useTranslation } from 'react-i18next';
import {
  generateVisibleAchievements,
  getAchievementDefinitionById,
  type AchievementDefinition,
  type AchievementGroup,
} from '../../features/achievements/definitions';
import type { AchievementUnlock } from '../../types';
import * as api from '../../utils/api';
import { XIcon, LockIcon, LayersIcon, ChevronUpIcon } from '../../components/Common/Icons';
import { Badge } from '../../components/reui/badge';

interface AchievementGroupDefinition {
  id: AchievementGroup;
  titleKey: string;
  defaultTitle: string;
}

const ACHIEVEMENT_GROUPS: AchievementGroupDefinition[] = [
  { id: 'system', titleKey: 'achievements.groups.system', defaultTitle: 'System' },
  { id: 'work', titleKey: 'achievements.groups.work', defaultTitle: 'Work' },
  { id: 'rest', titleKey: 'achievements.groups.rest', defaultTitle: 'Rest' },
];

const DEFAULT_EXPANDED_GROUPS: Record<AchievementGroup, boolean> = {
  system: true,
  work: true,
  rest: true,
};

const BreakAchievementIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="1em"
    height="1em"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    stroke="currentColor"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d="M10 2v2" />
    <path d="M14 2v2" />
    <path d="M16 8a1 1 0 0 1 1 1v2a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h12Z" />
    <path d="M6 2v2" />
    <path d="M17 11h1a2 2 0 0 0 0-4h-1" />
    <path d="M4 19h14" />
  </svg>
);

const WorkAchievementIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="1em"
    height="1em"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    stroke="currentColor"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
  </svg>
);

const AutostartAchievementIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    width="1em"
    height="1em"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    stroke="currentColor"
    aria-hidden="true"
    focusable="false"
    {...props}
  >
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

function getAchievementIcon(def: AchievementDefinition): ReactNode {
  if (def.id === 'enable_autostart') return <AutostartAchievementIcon />;
  if (def.group === 'rest') return <BreakAchievementIcon />;
  return <WorkAchievementIcon />;
}

function getAchievementGroupClass(def: AchievementDefinition): string {
  if (def.id === 'enable_autostart') return 'achievement-card--group-system';
  if (def.group === 'rest') return 'achievement-card--group-rest';
  return 'achievement-card--group-work';
}

const POPUP_AUTO_CLOSE_MS = 4000;

/**
 * 现代成就页面：包含立体勋章徽章、ReUI Badge 与 3D 堆叠折叠/展开功能。
 */
export function AchievementsModern() {
  const { t } = useTranslation();
  const [unlocks, setUnlocks] = useState<AchievementUnlock[]>([]);
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const [unlockPopupQueue, setUnlockPopupQueue] = useState<AchievementUnlock[]>([]);
  const [activePopup, setActivePopup] = useState<AchievementUnlock | null>(null);
  const [expandedGroups, setExpandedGroups] =
    useState<Record<AchievementGroup, boolean>>(DEFAULT_EXPANDED_GROUPS);
  const [expandedStacks, setExpandedStacks] =
    useState<Record<string, boolean>>({});

  const unlockedIds = useMemo(() => new Set(unlocks.map((item) => item.id)), [unlocks]);

  const visibleAchievements = useMemo(
    () => generateVisibleAchievements(unlockedIds),
    [unlockedIds]
  );

  const activePopupDefinition = useMemo(
    () => (activePopup ? getAchievementDefinitionById(activePopup.id) : undefined),
    [activePopup]
  );
  const activePopupAchievementName = activePopupDefinition
    ? t(activePopupDefinition.titleKey, activePopupDefinition.titleParams ?? {})
    : activePopup?.id;

  const orderedAchievementsByGroup = useMemo(() => {
    return ACHIEVEMENT_GROUPS.reduce<Record<AchievementGroup, AchievementDefinition[]>>(
      (result, group) => {
        const inGroup = visibleAchievements.filter((item) => item.group === group.id);
        const unlocked = inGroup.filter((item) => unlockedIds.has(item.id));
        const locked = inGroup.filter((item) => !unlockedIds.has(item.id));
        result[group.id] = [...unlocked, ...locked];
        return result;
      },
      {
        system: [],
        work: [],
        rest: [],
      }
    );
  }, [visibleAchievements, unlockedIds]);

  const toggleFlip = useCallback((id: string) => {
    setFlipped((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }, []);

  const toggleGroup = useCallback((group: AchievementGroup) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [group]: !prev[group],
    }));
  }, []);

  const toggleStack = useCallback((groupId: string) => {
    setExpandedStacks((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  }, []);

  useEffect(() => {
    let active = true;
    if (import.meta.env.DEV && typeof window !== 'undefined') {
      (window as any).__setAchievements = setUnlocks;
    }
    api
      .getAchievements()
      .then((data) => {
        if (!active) return;
        setUnlocks(data);
      })
      .catch((error) => {
        console.error('Failed to load achievements:', error);
      });
    return () => {
      active = false;
      if (
        import.meta.env.DEV &&
        typeof window !== 'undefined' &&
        (window as any).__setAchievements === setUnlocks
      ) {
        delete (window as any).__setAchievements;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const subscribe = async () => {
      try {
        const dispose = await api.onAchievementUnlocked((achievement) => {
          if (!active) return;
          setUnlocks((prev) => {
            if (prev.some((item) => item.id === achievement.id)) {
              return prev;
            }

            setUnlockPopupQueue((queue) => [...queue, achievement]);
            return [...prev, achievement];
          });
        });
        if (!active) {
          dispose();
          return;
        }
        unlisten = dispose;
      } catch (error) {
        console.error('Failed to subscribe to achievement updates:', error);
      }
    };

    void subscribe();

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const closeActivePopup = useCallback(() => {
    setActivePopup(null);
  }, []);

  useEffect(() => {
    if (activePopup || unlockPopupQueue.length === 0) {
      return;
    }
    setActivePopup(unlockPopupQueue[0]);
    setUnlockPopupQueue((queue) => queue.slice(1));
  }, [activePopup, unlockPopupQueue]);

  useEffect(() => {
    if (!activePopup) {
      return;
    }

    const timerId = window.setTimeout(() => {
      closeActivePopup();
    }, POPUP_AUTO_CLOSE_MS);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [activePopup, closeActivePopup]);

  return (
    <div className="page achievements-page">
      <div className="container">
        {activePopup && (
          <div className="achievement-unlock-popup" role="status" aria-live="polite">
            <div className="achievement-unlock-popup__header">
              <h2 className="achievement-unlock-popup__title">
                {t('achievements.unlockModal.title', { defaultValue: 'Achievement Unlocked' })}
              </h2>
              <button
                type="button"
                className="achievement-unlock-popup__close"
                onClick={closeActivePopup}
                aria-label={t('achievements.unlockModal.close', { defaultValue: 'Close' })}
                title={t('achievements.unlockModal.close', { defaultValue: 'Close' })}
              >
                <XIcon size={14} />
              </button>
            </div>
            <p className="achievement-unlock-popup__body">
              {t('achievements.unlockModal.body', {
                defaultValue: 'Unlocked achievement: {{name}}',
                name: activePopupAchievementName,
              })}
            </p>
          </div>
        )}
        <h1 className="page-title">{t('achievements.title', { defaultValue: 'Achievements' })}</h1>
        <div className="achievement-groups">
          {ACHIEVEMENT_GROUPS.map((group) => {
            const groupTitle = t(group.titleKey, { defaultValue: group.defaultTitle });
            const groupContentId = `achievements-group-${group.id}`;
            const isExpanded = expandedGroups[group.id];
            const toggleLabel = isExpanded
              ? t('achievements.actions.collapse', { defaultValue: '收起' })
              : t('achievements.actions.expand', { defaultValue: '展开' });
            const groupedAchievements = orderedAchievementsByGroup[group.id];
            const unlockedCount = groupedAchievements.filter((item) =>
              unlockedIds.has(item.id)
            ).length;
            const totalCount = groupedAchievements.length;

            return (
              <section className="achievement-group" key={group.id}>
                <div className="achievement-group__header">
                  <div className="achievement-group__title-wrapper">
                    <h2 className="achievement-group__title">{groupTitle}</h2>
                    <Badge variant="primary-light" size="default">
                      {unlockedCount} / {totalCount}
                    </Badge>
                  </div>
                  <button
                    type="button"
                    className="achievement-group__toggle"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={isExpanded}
                    aria-controls={groupContentId}
                    aria-label={`${toggleLabel} ${groupTitle}`}
                  >
                    {toggleLabel}
                  </button>
                </div>
                <div
                  id={groupContentId}
                  className={`achievement-group__content ${isExpanded ? 'is-expanded' : 'is-collapsed'}`}
                  hidden={!isExpanded}
                >
                  <div className="achievements-grid" role="list">
                    {(() => {
                      const unlockedList = groupedAchievements.filter((item) =>
                        unlockedIds.has(item.id)
                      );
                      const lockedList = groupedAchievements.filter(
                        (item) => !unlockedIds.has(item.id)
                      );
                      const isStackExpandable = unlockedList.length > 5;
                      const isStackExpanded = Boolean(expandedStacks[group.id]);
                      const displayedUnlocked =
                        isStackExpandable && !isStackExpanded
                          ? unlockedList.slice(0, 5)
                          : unlockedList;
                      const hiddenCount = unlockedList.length - 5;

                      const renderCard = (achievement: AchievementDefinition) => {
                        const title = t(achievement.titleKey, achievement.titleParams ?? {});
                        const condition = t(
                          achievement.conditionKey,
                          achievement.conditionParams ?? {}
                        );
                        const isUnlocked = unlockedIds.has(achievement.id);
                        const isFlipped = Boolean(flipped[achievement.id]);
                        return (
                          <div className="achievement-cell" role="listitem" key={achievement.id}>
                            <button
                              type="button"
                              className={[
                                'achievement-card',
                                getAchievementGroupClass(achievement),
                                isUnlocked ? 'is-unlocked' : 'is-locked',
                                isFlipped ? 'is-flipped' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              onClick={() => toggleFlip(achievement.id)}
                              aria-pressed={isFlipped}
                              aria-label={`${title} - ${condition}`}
                              title={`${title} (${isUnlocked ? '已达成' : '未解锁'}) - 点击查看要求`}
                            >
                              <div className="achievement-card__inner">
                                <div className="achievement-card__face achievement-card__front">
                                  <div className="achievement-emblem">
                                    <span className="achievement-icon" aria-hidden="true">
                                      {getAchievementIcon(achievement)}
                                    </span>
                                    {!isUnlocked && (
                                      <span
                                        className="achievement-lock-indicator"
                                        aria-hidden="true"
                                      >
                                        <LockIcon size={11} />
                                      </span>
                                    )}
                                  </div>
                                  <span className="achievement-title">{title}</span>
                                  <span className="achievement-status-tag">
                                    {isUnlocked ? (
                                      <span className="achievement-status-tag--unlocked">
                                        <span className="achievement-status-dot" />
                                        已达成
                                      </span>
                                    ) : (
                                      <span className="achievement-status-tag--locked">
                                        未解锁
                                      </span>
                                    )}
                                  </span>
                                </div>
                                <div className="achievement-card__face achievement-card__back">
                                  <span className="achievement-condition-label">达成条件</span>
                                  <span className="achievement-condition">{condition}</span>
                                </div>
                              </div>
                            </button>
                          </div>
                        );
                      };

                      return (
                        <>
                          {/* 渲染已获得的成就卡片（折叠时前5个，展开时全部） */}
                          {displayedUnlocked.map(renderCard)}

                          {/* 堆叠折叠/展开指示卡片 */}
                          {isStackExpandable && !isStackExpanded && (
                            <div
                              className="achievement-cell"
                              role="listitem"
                              key={`${group.id}-stack-expand`}
                            >
                              <button
                                type="button"
                                className={`achievement-card achievement-stack-card achievement-card--group-${group.id}`}
                                onClick={() => toggleStack(group.id)}
                                aria-label={t('achievements.stack.expandAria', {
                                  defaultValue: `展开 ${groupTitle} 的其余 ${hiddenCount} 项已获得成就`,
                                  group: groupTitle,
                                  count: hiddenCount,
                                })}
                                title={t('achievements.stack.expand', {
                                  defaultValue: '点击展开全部已获得成就',
                                })}
                              >
                                <div className="achievement-card__inner">
                                  <div className="achievement-card__face achievement-card__front achievement-stack-card__front">
                                    <div className="achievement-emblem achievement-stack-emblem">
                                      <span className="achievement-icon" aria-hidden="true">
                                        <LayersIcon size={22} />
                                      </span>
                                    </div>
                                    <span className="achievement-title achievement-stack-title">
                                      {t('achievements.stack.more', {
                                        defaultValue: `+${hiddenCount} 更多成就`,
                                        count: hiddenCount,
                                      })}
                                    </span>
                                    <span className="achievement-status-tag">
                                      <span className="achievement-status-tag--action">
                                        {t('achievements.stack.expand', {
                                          defaultValue: '展开已获得',
                                        })}
                                      </span>
                                    </span>
                                  </div>
                                </div>
                              </button>
                            </div>
                          )}

                          {/* 展开全部后显示的收起卡片 */}
                          {isStackExpandable && isStackExpanded && (
                            <div
                              className="achievement-cell"
                              role="listitem"
                              key={`${group.id}-stack-collapse`}
                            >
                              <button
                                type="button"
                                className="achievement-card achievement-collapse-card"
                                onClick={() => toggleStack(group.id)}
                                aria-label={t('achievements.stack.collapseAria', {
                                  defaultValue: `收起 ${groupTitle} 已获得成就堆叠`,
                                  group: groupTitle,
                                })}
                                title={t('achievements.stack.collapse', {
                                  defaultValue: '收起已获得成就',
                                })}
                              >
                                <div className="achievement-card__inner">
                                  <div className="achievement-card__face achievement-card__front achievement-collapse-card__front">
                                    <div className="achievement-emblem achievement-collapse-emblem">
                                      <span className="achievement-icon" aria-hidden="true">
                                        <ChevronUpIcon size={22} />
                                      </span>
                                    </div>
                                    <span className="achievement-title">
                                      {t('achievements.stack.collapse', {
                                        defaultValue: '收起已获得',
                                      })}
                                    </span>
                                    <span className="achievement-status-tag">
                                      <span className="achievement-status-tag--collapsed">
                                        {t('achievements.stack.expandedCount', {
                                          defaultValue: `${unlockedList.length} 项已展开`,
                                          count: unlockedList.length,
                                        })}
                                      </span>
                                    </span>
                                  </div>
                                </div>
                              </button>
                            </div>
                          )}

                          {/* 渲染未解锁的成就卡片 */}
                          {lockedList.map(renderCard)}
                        </>
                      );
                    })()}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
