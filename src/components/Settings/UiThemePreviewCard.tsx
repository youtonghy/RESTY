import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckIcon, SparklesIcon, LayersIcon } from '../Common/Icons';

export interface UiThemePreviewCardProps {
  themeId: string;
  isSelected: boolean;
  onSelect: (themeId: string) => void;
  disabled?: boolean;
}

/**
 * 外观主题风格抽象预览卡片：
 * 不展示繁重具体业务组件，而是通过微缩抽象画板提炼 Classic vs Modern 的核心设计语言与组件样式规范。
 */
export function UiThemePreviewCard({
  themeId,
  isSelected,
  onSelect,
  disabled = false,
}: UiThemePreviewCardProps) {
  const { t } = useTranslation();

  const isClassic = themeId === 'classic';

  const title = useMemo(() => {
    return isClassic
      ? t('settings.appearance.uiThemes.classic', { defaultValue: '经典风格' })
      : t('settings.appearance.uiThemes.modern', { defaultValue: '现代极简' });
  }, [isClassic, t]);

  const description = useMemo(() => {
    return isClassic
      ? t('settings.appearance.uiThemes.classicDesc', {
          defaultValue: '经典毛玻璃与柔和微光色彩，原汁原味的沉浸休息伴侣。',
        })
      : t('settings.appearance.uiThemes.modernDesc', {
          defaultValue: 'ReUI 官方现代规范，精细 1px 微边框与纯净暗黑层级。',
        });
  }, [isClassic, t]);

  const tags = useMemo(() => {
    return isClassic
      ? [
          t('settings.appearance.uiThemes.classicTag1', { defaultValue: '毛玻璃微光' }),
          t('settings.appearance.uiThemes.classicTag2', { defaultValue: '经典色彩' }),
        ]
      : [
          t('settings.appearance.uiThemes.modernTag1', { defaultValue: 'ReUI 规范' }),
          t('settings.appearance.uiThemes.modernTag2', { defaultValue: '1px 微边框' }),
        ];
  }, [isClassic, t]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onSelect(themeId);
    }
  };

  return (
    <div
      role="radio"
      aria-checked={isSelected}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      className={`ui-theme-preview-card ui-theme-preview-card--${themeId}${
        isSelected ? ' is-active' : ''
      }${disabled ? ' is-disabled' : ''}`}
      onClick={() => {
        if (!disabled) onSelect(themeId);
      }}
      onKeyDown={handleKeyDown}
      data-testid={`theme-card-${themeId}`}
    >
      {/* 顶部激活标识角标 */}
      <div className="ui-theme-card__badge-wrapper">
        {isSelected ? (
          <span className="ui-theme-card__badge is-active">
            <CheckIcon size={12} />
            <span>{t('settings.appearance.currentActive', { defaultValue: '当前使用' })}</span>
          </span>
        ) : (
          <span className="ui-theme-card__badge">
            {isClassic ? <LayersIcon size={12} /> : <SparklesIcon size={12} />}
            <span>{isClassic ? 'Classic' : 'ReUI'}</span>
          </span>
        )}
      </div>

      {/* 抽象风格微缩预览画板 (Abstract Design Tokens Canvas) */}
      <div className="ui-theme-card__canvas-container" aria-hidden="true">
        {isClassic ? (
          /* ================= Classic 微缩风格画板 ================= */
          <div className="preview-canvas preview-canvas--classic">
            {/* 顶栏微缩 */}
            <div className="classic-mini-header">
              <div className="classic-mini-dot classic-mini-dot--red" />
              <div className="classic-mini-dot classic-mini-dot--yellow" />
              <div className="classic-mini-dot classic-mini-dot--green" />
              <div className="classic-mini-title-bar" />
            </div>

            <div className="classic-mini-body">
              {/* 微缩侧边条 */}
              <div className="classic-mini-sidebar">
                <div className="classic-mini-nav-item is-active" />
                <div className="classic-mini-nav-item" />
                <div className="classic-mini-nav-item" />
              </div>

              {/* 微缩主区 */}
              <div className="classic-mini-main">
                {/* 经典毛玻璃卡片 */}
                <div className="classic-mini-card classic-mini-card--primary">
                  <div className="classic-mini-card-header">
                    <div className="classic-mini-text-line classic-mini-text-line--title" />
                    <div className="classic-mini-tag classic-mini-tag--blue" />
                  </div>
                  {/* 经典高饱和蓝色按钮与进度条 */}
                  <div className="classic-mini-progress">
                    <div className="classic-mini-progress-fill" />
                  </div>
                  <div className="classic-mini-card-footer">
                    <div className="classic-mini-btn classic-mini-btn--blue" />
                    <div className="classic-mini-btn classic-mini-btn--subtle" />
                  </div>
                </div>

                {/* 经典辅助卡片 */}
                <div className="classic-mini-card classic-mini-card--secondary">
                  <div className="classic-mini-text-line classic-mini-text-line--sm" />
                  <div className="classic-mini-pill-row">
                    <div className="classic-mini-pill classic-mini-pill--green" />
                    <div className="classic-mini-pill classic-mini-pill--orange" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* ================= Modern ReUI 微缩风格画板 ================= */
          <div className="preview-canvas preview-canvas--modern">
            {/* 顶栏微缩 */}
            <div className="modern-mini-header">
              <div className="modern-mini-brand">
                <div className="modern-mini-brand-icon" />
                <div className="modern-mini-brand-title" />
              </div>
              <div className="modern-mini-header-actions">
                <div className="modern-mini-action-dot" />
                <div className="modern-mini-action-dot" />
              </div>
            </div>

            <div className="modern-mini-body">
              {/* 微缩 Ghost 极简侧栏 */}
              <div className="modern-mini-sidebar">
                <div className="modern-mini-nav-item is-active" />
                <div className="modern-mini-nav-item" />
                <div className="modern-mini-nav-item" />
              </div>

              {/* 微缩 ReUI 主区 */}
              <div className="modern-mini-main">
                {/* ReUI 1px 微边框卡片 */}
                <div className="modern-mini-card">
                  <div className="modern-mini-card-header">
                    <div className="modern-mini-text-line modern-mini-text-line--title" />
                    {/* ReUI 现代 Switch 开关 */}
                    <div className="modern-mini-switch is-active">
                      <div className="modern-mini-switch-thumb" />
                    </div>
                  </div>
                  {/* ReUI 分段控制器 Pill */}
                  <div className="modern-mini-segmented">
                    <div className="modern-mini-segmented-item is-active" />
                    <div className="modern-mini-segmented-item" />
                  </div>
                  {/* ReUI 单色高对比主色按钮 */}
                  <div className="modern-mini-card-footer">
                    <div className="modern-mini-btn modern-mini-btn--primary" />
                    <div className="modern-mini-btn modern-mini-btn--ghost" />
                  </div>
                </div>

                {/* ReUI 辅助卡片 */}
                <div className="modern-mini-card modern-mini-card--muted">
                  <div className="modern-mini-text-line modern-mini-text-line--sm" />
                  <div className="modern-mini-badge-row">
                    <div className="modern-mini-badge" />
                    <div className="modern-mini-badge" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 卡片底部说明与选择信息 */}
      <div className="ui-theme-card__content">
        <div className="ui-theme-card__header-row">
          <div className="ui-theme-card__title-group">
            <span className="ui-theme-card__title">{title}</span>
            <span className="ui-theme-card__identifier">
              {isClassic ? 'Classic' : 'Modern ReUI'}
            </span>
          </div>

          {/* 单选圈指示器 */}
          <div className={`ui-theme-card__radio-indicator${isSelected ? ' is-active' : ''}`}>
            {isSelected && <CheckIcon size={12} />}
          </div>
        </div>

        <p className="ui-theme-card__description">{description}</p>

        {/* 风格特征标签 */}
        <div className="ui-theme-card__tags">
          {tags.map((tag) => (
            <span key={tag} className="ui-theme-card__tag">
              {tag}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
