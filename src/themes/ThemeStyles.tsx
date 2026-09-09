import classicStyles from './classic.css?inline';
import modernStyles from './modern.css?inline';
import { resolveUiTheme } from './index';

/** Only the active theme enters the CSSOM, including portals and auxiliary windows. */
export function ThemeStyles({ theme }: { theme: string | null | undefined }) {
  const resolved = resolveUiTheme(theme);
  return (
    <style data-resty-theme={resolved}>
      {resolved === 'modern' ? modernStyles : classicStyles}
    </style>
  );
}
