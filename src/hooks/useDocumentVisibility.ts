import { useEffect, useState } from 'react';

const readDocumentVisible = () =>
  typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';

/**
 * Tracks whether the current WebView document is visible.
 * Used to pause background timers and defer heavy IPC refreshes while hidden in the tray.
 */
export function useDocumentVisibility(): boolean {
  const [isVisible, setIsVisible] = useState<boolean>(readDocumentVisible);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const syncVisibility = () => {
      setIsVisible(readDocumentVisible());
    };

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('focus', syncVisibility);

    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('focus', syncVisibility);
    };
  }, []);

  return isVisible;
}
