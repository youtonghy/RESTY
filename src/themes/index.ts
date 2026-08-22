export const DEFAULT_UI_THEME = 'classic';

export interface UiThemeDefinition {
  id: string;
  labelKey: string;
}

export const UI_THEMES: readonly UiThemeDefinition[] = [
  { id: DEFAULT_UI_THEME, labelKey: 'settings.appearance.uiThemes.classic' },
  { id: 'modern', labelKey: 'settings.appearance.uiThemes.modern' },
];

const registeredThemeIds = new Set(UI_THEMES.map((theme) => theme.id));

/** Resolve persisted theme IDs without allowing unknown values into DOM attributes. */
export function resolveUiTheme(themeId: string | null | undefined): string {
  if (themeId && registeredThemeIds.has(themeId)) {
    return themeId;
  }

  if (themeId) {
    console.warn(`Unknown UI theme \"${themeId}\"; falling back to ${DEFAULT_UI_THEME}.`);
  }
  return DEFAULT_UI_THEME;
}
