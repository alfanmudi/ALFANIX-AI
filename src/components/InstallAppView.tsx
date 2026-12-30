import { useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  Share,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
  MoreVertical,
  PlusSquare,
} from 'lucide-react';
import { useOnlineStatus, type PWAInstallState } from '../hooks/usePWAInstall';
import { ALFINIX_ICON_URL } from '../types';

export function InstallAppView({
  pwa,
  onOpenChat,
}: {
  pwa: PWAInstallState;
  onOpenChat: () => void;
}) {
  const isOnline = useOnlineStatus();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const handleInstall = async () => {
    setStatusMessage(null);
    setInstalling(true);
    try {
      const outcome = await pwa.install();
      if (outcome === 'accepted') {
        setStatusMessage('ALFINIX AI has been installed on your device.');
      } else if (outcome === 'dismissed') {
        setStatusMessage('Installation canceled. You can install ALFINIX AI anytime from this page.');
      } else {
        setStatusMessage('Use your browser menu instructions below to finish adding ALFINIX AI to your home screen.');
      }
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-8 sm:py-12">
      <div className="max-w-3xl mx-auto animate-fade-in-up">
        {/* Hero Card */}
        <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-6 sm:p-10">
          <div className="flex flex-col sm:flex-row sm:items-center gap-6">
            <div className="w-20 h-20 rounded-2xl overflow-hidden bg-[#0B0F17] shadow-lg shadow-indigo-500/20 shrink-0">
              <img
                src={ALFINIX_ICON_URL}
                alt="ALFINIX AI app icon"
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1.5">
                <span>Progressive Web App</span>
                <span aria-hidden="true">·</span>
                <span>{pwa.isInstalled ? 'Installed' : pwa.isInstallable ? 'Ready to install' : 'Browser install'}</span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  {isOnline ? <Wifi className="w-3.5 h-3.5 text-teal-500" /> : <WifiOff className="w-3.5 h-3.5 text-amber-500" />}
                  {isOnline ? 'Online' : 'Offline'}
                </span>
              </div>

              <h1 className="text-2xl sm:text-3xl font-bold font-display text-slate-900 dark:text-white tracking-tight text-balance">
                {pwa.isInstalled ? 'ALFINIX AI is installed' : 'Install ALFINIX AI'}
              </h1>
              <p className="mt-2 text-sm sm:text-[15px] text-slate-600 dark:text-slate-400 leading-relaxed">
                {pwa.isStandalone
                  ? 'You are running ALFINIX AI in standalone app mode with fast startup and cached offline support.'
                  : pwa.isInstalled
                    ? 'ALFINIX AI is ready on your device home screen or app launcher.'
                    : 'Launch ALFINIX AI full-screen directly from your Android, iPhone, or desktop home screen with fast loading and offline shell caching.'}
              </p>
            </div>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            {pwa.isInstalled ? (
              <>
                <button
                  type="button"
                  onClick={onOpenChat}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-sm font-semibold shadow-sm hover:opacity-95 transition-opacity cursor-pointer"
                >
                  <ExternalLink className="w-4 h-4" />
                  Open App
                </button>
                <span className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300 text-sm font-medium">
                  <CheckCircle2 className="w-4 h-4" />
                  {pwa.isStandalone ? 'Running Installed App' : 'Installed'}
                </span>
              </>
            ) : pwa.isInstallable ? (
              <button
                type="button"
                onClick={handleInstall}
                disabled={installing}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-sm font-semibold shadow-md shadow-indigo-500/20 hover:opacity-95 disabled:opacity-60 transition-opacity cursor-pointer"
              >
                <Download className="w-4 h-4" />
                {installing ? 'Opening prompt…' : 'Install ALFINIX AI'}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenChat}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer"
              >
                <ExternalLink className="w-4 h-4" />
                Continue in App
              </button>
            )}
          </div>

          {statusMessage && (
            <p className="mt-4 text-sm text-indigo-600 dark:text-teal-300 font-medium">{statusMessage}</p>
          )}
        </div>

        {/* Platform-Specific Honest Setup Instructions */}
        {!pwa.isInstalled && (
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div
              className={`rounded-2xl border p-5 bg-white dark:bg-[#131A26] ${
                pwa.isAndroid
                  ? 'border-indigo-500/60 dark:border-teal-400/60'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center gap-2.5 mb-3">
                <Smartphone className="w-5 h-5 text-indigo-500 dark:text-teal-400" />
                <h2 className="text-base font-semibold font-display text-slate-900 dark:text-white">
                  Android (Chrome / Edge)
                </h2>
              </div>
              <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">1.</span>
                  <span>
                    {pwa.isInstallable
                      ? 'Tap the Install ALFINIX AI button above for one-tap setup.'
                      : 'Tap the browser menu icon'}
                    {!pwa.isInstallable && (
                      <MoreVertical className="inline w-4 h-4 mx-1 text-slate-500 align-text-bottom" />
                    )}
                    {!pwa.isInstallable && 'in the top right corner.'}
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">2.</span>
                  <span>Choose Install app or Add to Home screen.</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">3.</span>
                  <span>Confirm to place the ALFINIX AI icon on your home screen.</span>
                </li>
              </ol>
            </div>

            <div
              className={`rounded-2xl border p-5 bg-white dark:bg-[#131A26] ${
                pwa.isIOS
                  ? 'border-indigo-500/60 dark:border-teal-400/60'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center gap-2.5 mb-3">
                <Share className="w-5 h-5 text-indigo-500 dark:text-teal-400" />
                <h2 className="text-base font-semibold font-display text-slate-900 dark:text-white">
                  iPhone & iPad (Safari)
                </h2>
              </div>
              <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">1.</span>
                  <span>
                    Tap the Share button <Share className="inline w-3.5 h-3.5 mx-0.5 text-slate-500" /> in Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">2.</span>
                  <span>
                    Scroll down and select Add to Home Screen{' '}
                    <PlusSquare className="inline w-3.5 h-3.5 mx-0.5 text-slate-500" />.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">3.</span>
                  <span>Tap Add to launch ALFINIX AI full-screen.</span>
                </li>
              </ol>
            </div>
          </div>
        )}

        {/* Real Technical Readiness Summary */}
        <div className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] divide-y divide-slate-100 dark:divide-slate-800/80">
          <div className="flex items-center justify-between px-5 py-4 text-sm">
            <div className="flex items-center gap-3 text-slate-700 dark:text-slate-300">
              <ShieldCheck className="w-4 h-4 text-teal-500" />
              <span>Service worker & offline cache</span>
            </div>
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              {pwa.swReady ? 'Active' : 'Registering on load'}
            </span>
          </div>
          <div className="flex items-center justify-between px-5 py-4 text-sm">
            <div className="flex items-center gap-3 text-slate-700 dark:text-slate-300">
              <Laptop className="w-4 h-4 text-indigo-500" />
              <span>Display mode</span>
            </div>
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              {pwa.isStandalone ? 'Standalone app' : 'Browser tab'}
            </span>
          </div>
          <div className="flex items-center justify-between px-5 py-4 text-sm">
            <div className="flex items-center gap-3 text-slate-700 dark:text-slate-300">
              <Download className="w-4 h-4 text-teal-500" />
              <span>Web App Manifest & adaptive icons</span>
            </div>
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              192px · 512px · Maskable
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
