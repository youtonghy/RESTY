# 前端界面主题

RESTY 的界面主题与颜色模式是两个独立设置：`theme` 控制浅色、深色或跟随系统，`uiTheme` 控制组件和设计令牌的视觉风格。当前内置主题为 `classic`。

## 新增主题

1. 在 `src/themes/index.ts` 的 `UI_THEMES` 中注册稳定的主题 ID 和 i18n 标签键。
2. 在 `src/App.css` 或主题专用 CSS 中增加 `[data-ui-theme='主题ID']` 作用域，只覆盖该主题需要变化的设计令牌。
3. 为 `public/locales/*/translation.json` 添加对应的 `settings.appearance.uiThemes.<主题ID>` 文案。
4. 保持主题 ID 向后兼容；删除主题前应先提供回退或迁移，避免已保存的设置失效。
5. 更新 `scripts/ui-theme.test.mjs`，覆盖注册表、DOM 属性和翻译资源。

未知或未注册的主题 ID 会在前端解析为 `classic`，并保留原始设置字符串以便未来版本恢复。主题选择器只有在注册多个主题时才启用。
