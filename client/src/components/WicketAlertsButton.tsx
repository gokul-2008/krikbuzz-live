import { Bell, BellOff, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { ApiClientError } from '../services/apiClient';
import {
  fetchVapidPublicKey,
  subscribeToWicketAlerts,
  unsubscribeFromWicketAlerts,
  urlBase64ToUint8Array,
} from '../services/pushApi';
import { Button } from './ui/Button';

export interface WicketAlertsButtonProps {
  matchId: string;
  isOfflineCache?: boolean;
  compact?: boolean;
}

const SW_READY_TIMEOUT_MS = 8000;

class ServiceWorkerSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceWorkerSetupError';
  }
}

async function ensureServiceWorkerReady(): Promise<ServiceWorkerRegistration> {
  const sw = navigator.serviceWorker;
  if (typeof sw.getRegistration === 'function') {
    const existing = await sw.getRegistration();
    if (!existing) {
      if (typeof sw.register !== 'function') {
        throw new ServiceWorkerSetupError(
          'Service worker registration is unavailable in this browser.',
        );
      }
      try {
        await sw.register('/sw.js');
      } catch {
        throw new ServiceWorkerSetupError('Could not register the notification service worker.');
      }
    }
  }

  let timeoutId: number | undefined;
  try {
    return await Promise.race([
      sw.ready,
      new Promise<never>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(
            new ServiceWorkerSetupError(
              'Service worker did not become ready in time. Please reload and try again.',
            ),
          );
        }, SW_READY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
  }
}

function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export function WicketAlertsButton({
  matchId,
  isOfflineCache = false,
  compact = false,
}: WicketAlertsButtonProps) {
  const { isAuthenticated, token, logout } = useAuth();
  const supported = isPushSupported();

  const [isSubscribed, setIsSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(
    () => supported && Notification.permission === 'denied',
  );

  useEffect(() => {
    if (!supported || !isAuthenticated) {
      return;
    }

    let cancelled = false;
    const sw = navigator.serviceWorker;
    const registrationPromise =
      typeof sw.getRegistration === 'function'
        ? sw.getRegistration().then((reg) => reg ?? null)
        : sw.ready;

    void registrationPromise
      .then((reg) => (reg ? reg.pushManager.getSubscription() : null))
      .then((sub) => {
        if (!cancelled) {
          setIsSubscribed(Boolean(sub));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsSubscribed(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [supported, isAuthenticated]);

  if (!isAuthenticated || isOfflineCache) {
    return null;
  }

  if (!supported) {
    if (compact) {
      return null;
    }
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#091124]/85 px-3.5 py-2.5 text-xs text-slate-400">
        <span className="flex items-center gap-2">
          <BellOff className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          Wicket push alerts are not supported in this browser.
        </span>
      </div>
    );
  }

  const handleEnable = async () => {
    if (!token || busy) {
      return;
    }
    setBusy(true);
    setStatusMessage(null);

    try {
      if (Notification.permission === 'denied') {
        setPermissionDenied(true);
        setStatusMessage('Notification permission is blocked in browser settings.');
        return;
      }

      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();

      if (permission !== 'granted') {
        if (permission === 'denied') {
          setPermissionDenied(true);
        }
        setStatusMessage('Notification permission was not granted.');
        return;
      }

      const vapidInfo = await fetchVapidPublicKey(matchId);
      if (!vapidInfo.configured || !vapidInfo.publicKey) {
        setStatusMessage('Wicket push notifications are not configured on the server yet.');
        return;
      }

      const registration = await ensureServiceWorkerReady();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidInfo.publicKey),
        });
      }

      const json = subscription.toJSON();
      const endpoint = json.endpoint ?? subscription.endpoint;
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;

      if (!endpoint || !p256dh || !auth) {
        setStatusMessage('Unable to read browser push subscription keys.');
        return;
      }

      await subscribeToWicketAlerts(matchId, { endpoint, keys: { p256dh, auth } }, token);
      setIsSubscribed(true);
      setStatusMessage('Wicket push alerts enabled for this match.');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        logout();
        setStatusMessage('Session expired. Please log in again to enable alerts.');
      } else if (err instanceof ApiClientError || err instanceof ServiceWorkerSetupError) {
        setStatusMessage(err.message);
      } else {
        setStatusMessage('Unable to enable wicket alerts right now.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    if (!token || busy) {
      return;
    }
    setBusy(true);
    setStatusMessage(null);

    try {
      const registration = await ensureServiceWorkerReady();
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        const endpoint = subscription.endpoint;
        await subscription.unsubscribe();
        await unsubscribeFromWicketAlerts(matchId, endpoint, token);
      }
      setIsSubscribed(false);
      setStatusMessage('Wicket push alerts disabled.');
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) {
        logout();
        setStatusMessage('Session expired. Please log in again.');
      } else if (err instanceof ApiClientError || err instanceof ServiceWorkerSetupError) {
        setStatusMessage(err.message);
      } else {
        setStatusMessage('Unable to disable wicket alerts right now.');
      }
    } finally {
      setBusy(false);
    }
  };

  if (compact) {
    return (
      <div className="flex flex-col items-start gap-1 sm:items-end">
        {isSubscribed ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void handleDisable()}
            aria-label="Disable Wicket Alerts"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Bell className="h-3.5 w-3.5 text-[#2FD48F]" aria-hidden="true" />
            )}
            <span>Disable Wicket Alerts</span>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || permissionDenied}
            onClick={() => void handleEnable()}
            aria-label="Enable Wicket Alerts"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <BellOff className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            )}
            <span>Enable Wicket Alerts</span>
          </Button>
        )}
        {statusMessage && (
          <p
            role="status"
            aria-live="polite"
            className="max-w-xs text-[11px] leading-snug text-slate-300 sm:text-right"
          >
            {statusMessage}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/90 bg-gradient-to-r from-[#0C1428]/95 to-[#080E1E]/95 px-3.5 py-2.5 ring-1 ring-white/5">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          {isSubscribed ? (
            <Bell className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          ) : (
            <BellOff className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          )}
          <span>Wicket Push Alerts</span>
        </p>
        {statusMessage && (
          <p role="status" aria-live="polite" className="mt-0.5 text-[11px] text-slate-400">
            {statusMessage}
          </p>
        )}
      </div>

      {isSubscribed ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void handleDisable()}
          aria-label="Disable Wicket Alerts"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          <span>Disable Wicket Alerts</span>
        </Button>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || permissionDenied}
          onClick={() => void handleEnable()}
          aria-label="Enable Wicket Alerts"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          <span>Enable Wicket Alerts</span>
        </Button>
      )}
    </div>
  );
}
