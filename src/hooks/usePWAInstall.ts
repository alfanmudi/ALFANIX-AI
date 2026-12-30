import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean;
  getInstalledRelatedApps?: () => Promise<Array<{ platform: string; url?: string; id?: string }>>;
}

export type InstallPlatform = 'android-chrome' | 'desktop-chromium' | 'ios' | 'other';

export interface PWAInstallState {
  isInstallable: boolean;
  isInstalled: boolean;
  isStandalone: boolean;
  platform: InstallPlatform;
  isIOS: boolean;
  isAndroid: boolean;
  swReady: boolean;
  install: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

function detectPlatform(): { platform: InstallPlatform; isIOS: boolean; isAndroid: boolean } {
  if (typeof navigator === 'undefined') {
    return { platform: 'other', isIOS: false, isAndroid: false };
  }
  const ua = navigator.userAgent.toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua) || (ua.includes('macintosh') && 'ontouchend' in document);
  const isAndroid = /android/.test(ua);
  const isChromium = /chrome|chromium|edg|opr|brave|samsungbrowser/.test(ua);

  if (isIOS) return { platform: 'ios', isIOS: true, isAndroid: false };
  if (isAndroid && isChromium) return { platform: 'android-chrome', isIOS: false, isAndroid: true };
  if (isChromium) return { platform: 'desktop-chromium', isIOS: false, isAndroid: false };
  return { platform: 'other', isIOS: false, isAndroid };
}

export function usePWAInstall(): PWAInstallState {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [swReady, setSwReady] = useState(false);
  const [{ platform, isIOS, isAndroid }, setEnv] = useState(() => detectPlatform());

  useEffect(() => {
    setEnv(detectPlatform());

    const nav = window.navigator as NavigatorWithStandalone;
    const standaloneMedia = window.matchMedia('(display-mode: standalone)');
    const checkStandalone = () => {
      const runningStandalone = standaloneMedia.matches || nav.standalone === true;
      setIsStandalone(runningStandalone);
      if (runningStandalone) {
        setIsInstalled(true);
      }
    };

    checkStandalone();

    if (typeof nav.getInstalledRelatedApps === 'function') {
      nav
        .getInstalledRelatedApps()
        .then((apps) => {
          if (Array.isArray(apps) && apps.length > 0) {
            setIsInstalled(true);
          }
        })
        .catch(() => {
          // Ignore browsers blocking related app checks
        });
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(() => setSwReady(true))
        .catch(() => setSwReady(false));
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    const handleDisplayChange = () => checkStandalone();

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneMedia.addEventListener?.('change', handleDisplayChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneMedia.removeEventListener?.('change', handleDisplayChange);
    };
  }, []);

  const install = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
    }
    return outcome;
  }, [deferredPrompt]);

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isStandalone,
    platform,
    isIOS,
    isAndroid,
    swReady,
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return isOnline;
}
