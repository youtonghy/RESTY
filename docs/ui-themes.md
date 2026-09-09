# 前端界面主题

RESTY 的界面主题与颜色模式是两个独立设置：`theme` 控制浅色、深色或跟随系统，`uiTheme` 控制组件和设计令牌的视觉风格。

## 样式隔离

`src/themes/classic.css` 和 `src/themes/modern.css` 是两套独立入口，只导入各自同名目录里的样式。基础变量、按钮、输入框、导航、各页面、主题选择器、提醒窗口和托盘窗口样式均由主题自己持有，没有共用 CSS。

`ThemeStyles.tsx` 使用 Vite `?inline` 获取完整样式文本；每个窗口只渲染一个 `style[data-resty-theme]`。切换主题会替换整个样式表，未激活主题的规则和动画不会进入 CSSOM。颜色模式和主题 DOM 属性在绘制前同步，Portal 仍使用所属窗口的主题。

经典视觉以引入现代主题之前的 `48b2e4d` 为恢复基准；导航、首页和统计图标也分别保存在主题目录中。现代目录保存拆分前实际生效的样式层叠，包括其原有基础规则，以保持现代主题的外观不变。两套主题可以共用业务状态、计时和数据服务，但不能交叉引用视觉样式。

历史恢复保留了后续功能修复，包括首页自定义弹窗交互、休息面板小窗口尺寸限制和统计时长格式化。新增主题选择预览分别拥有自己的样式文件。

## 内置主题

- **`classic`（经典）**：原版彩色导航、柔和渐变进度卡片、大圆角和经典设置表单。
- **`modern`（现代极简）**：独立的现代组件排版、细边框和 Zinc 深色层级。

## 新增主题

1. 在 `src/themes/index.ts` 的 `UI_THEMES` 中注册稳定的主题 ID 和 i18n 标签键。
2. 在 `src/themes/主题ID.css` 和对应目录中提供完整样式，在 `ThemeStyles.tsx` 注册该入口的 `?inline` 导入。不要从组件导入普通 CSS，也不要引用其他主题的样式文件。
3. 为 `public/locales/*/translation.json` 添加对应的 `settings.appearance.uiThemes.<主题ID>` 文案。
4. 保持主题 ID 向后兼容；删除主题前应先提供回退或迁移，避免已保存的设置失效。
5. 更新 `scripts/ui-theme.test.mjs` 和 `scripts/theme-isolation.test.mjs`，覆盖注册表、DOM 属性、翻译资源及样式依赖隔离。

## 验证

- `bun run test:scripts`：主题边界、图标切换、翻译及已有功能回归。
- `bun run build`，以及在 `src-tauri` 下运行 `cargo check`。
- 启动 Vite 后，`node scripts/theme-visual-check.mjs baseline` 保存修改前现代主题的计算样式；修改后运行 `node scripts/theme-visual-check.mjs verify` 比较，并生成两套主题的深浅色截图。产物位于 `output/playwright`。
- `node scripts/capture-theme-comparison.mjs` 无需旧基准即可截图，并验证主题往返切换、系统颜色模式、模拟数据页面和最小窗口弹窗。浏览器数据全部使用测试替身，不读写真实用户设置或数据库。

未知或未注册的主题 ID 会在前端解析为 `classic`，并保留原始设置字符串以便未来版本恢复。主题选择器只有在注册多个主题时才启用。
