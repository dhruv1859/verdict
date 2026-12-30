import React, { useEffect, useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export const PWAInstallButton: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [showIosModal, setShowIosModal] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);
    const ua = window.navigator.userAgent.toLowerCase();
    setIsIosSafari(/iphone|ipad|ipod/.test(ua) && !/crios|fxios/.test(ua));

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  if (isStandalone) return null;
  if (!deferredPrompt && !isIosSafari) return null;

  const handleInstall = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      setDeferredPrompt(null);
    } else if (isIosSafari) {
      setShowIosModal(true);
    }
  };

  return (
    <>
      <button type="button" className="btn btn-primary btn-sm" onClick={handleInstall}>
        {isIosSafari && !deferredPrompt ? <Smartphone size={14} /> : <Download size={14} />}
        Install App
      </button>

      {showIosModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install RecallCheck on iOS"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(16, 33, 37, 0.6)',
            zIndex: 60,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div className="panel" style={{ maxWidth: '400px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <h3 style={{ margin: 0 }}>Install RecallCheck on iOS</h3>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowIosModal(false)}
                style={{ border: 0, background: 'transparent', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '14px' }}>
              <li>Tap the <strong>Share</strong> icon in Safari.</li>
              <li>Select <strong>Add to Home Screen</strong>.</li>
              <li>Open <strong>RecallCheck</strong> from your Home Screen in airplane mode.</li>
            </ol>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineBanner: React.FC<{ isOnline: boolean }> = ({ isOnline }) => {
  if (isOnline) return null;
  return (
    <div className="offline-strip no-print">
      <WifiOff size={14} aria-hidden="true" />
      <span>
        <strong>Airplane / Offline Mode:</strong> Service Worker &amp; IndexedDB active — all scans, voice alerts, and
        quarantine logs run locally.
      </span>
    </div>
  );
};
