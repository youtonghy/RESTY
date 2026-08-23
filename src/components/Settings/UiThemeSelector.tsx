import { useTranslation } from 'react-i18next';
import { UI_THEMES, resolveUiTheme } from '../../themes';
import { UiThemePreviewCard } from './UiThemePreviewCard';
import './UiThemeSelector.css';

export interface UiThemeSelectorProps {
  value: string | null | undefined;
  onChange: (themeId: string) => void;
  disabled?: boolean;
}

/**
 * 外观主题大卡片选择器：
 * 在经典与现代模式下统一呈现为左右并排的大卡片及微缩风格样式预览，支持直观对比与快捷切换。
 */
export function UiThemeSelector({
  value,
  onChange,
  disabled = false,
}: UiThemeSelectorProps) {
  const { t } = useTranslation();
  const currentThemeId = resolveUiTheme(value);

  return (
    <div className="ui-theme-selector">
      <div
        className="ui-theme-grid"
        role="radiogroup"
        aria-label={t('settings.appearance.uiTheme', { defaultValue: '界面主题' })}
      >
        {UI_THEMES.map((theme) => {
          const isSelected = currentThemeId === theme.id;
          return (
            <UiThemePreviewCard
              key={theme.id}
              themeId={theme.id}
              isSelected={isSelected}
              disabled={disabled || UI_THEMES.length === 1}
              onSelect={onChange}
            />
          );
        })}
      </div>
    </div>
  );
}
