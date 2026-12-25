import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WicketAlertsButton } from '../src/components/WicketAlertsButton';
import { AuthContext } from '../src/context/authContextObject';
import * as pushApi from '../src/services/pushApi';

function renderWithFanAuth(ui: React.ReactNode) {
  return render(
    <AuthContext.Provider
      value={{
        user: { id: 'fan-1', name: 'Fan', email: 'fan@example.com', role: 'FAN' },
        token: 'fan-jwt-token',
        isAuthenticated: true,
        isLoading: false,
        login: vi.fn(),
        signup: vi.fn(),
        logout: vi.fn(),
      }}
    >
      {ui}
    </AuthContext.Provider>,
  );
}

describe('WicketAlertsButton', () => {
  const origNotification = globalThis.Notification;
  const origPushManager = (window as unknown as Record<string, unknown>).PushManager;
  const origServiceWorker = navigator.serviceWorker;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'Notification', {
      value: origNotification,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'PushManager', {
      value: origPushManager,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      value: origServiceWorker,
      configurable: true,
    });
  });

  it('renders graceful fallback when browser does not support PushManager', () => {
    Object.defineProperty(window, 'PushManager', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    renderWithFanAuth(<WicketAlertsButton matchId="demo" />);

    expect(
      screen.getByText(/Wicket push alerts are not supported in this browser\./i),
    ).toBeInTheDocument();
  });

  it('handles denied notification permission without prompting or calling backend subscribe', async () => {
    const requestPermissionSpy = vi.fn().mockResolvedValue('denied');
    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'default', requestPermission: requestPermissionSpy },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'PushManager', {
      value: function MockPushManager() {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        ready: Promise.resolve({
          pushManager: { getSubscription: vi.fn().mockResolvedValue(null) },
        }),
      },
      configurable: true,
    });

    const vapidSpy = vi.spyOn(pushApi, 'fetchVapidPublicKey');
    const subSpy = vi.spyOn(pushApi, 'subscribeToWicketAlerts');

    renderWithFanAuth(<WicketAlertsButton matchId="demo" />);

    const btn = screen.getByRole('button', { name: 'Enable Wicket Alerts' });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(screen.getByText(/Notification permission was not granted\./i)).toBeInTheDocument();
    });
    expect(requestPermissionSpy).toHaveBeenCalledTimes(1);
    expect(btn).toBeDisabled();
    expect(vapidSpy).not.toHaveBeenCalled();
    expect(subSpy).not.toHaveBeenCalled();
  });

  it('handles missing server VAPID configuration gracefully', async () => {
    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'granted', requestPermission: vi.fn().mockResolvedValue('granted') },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'PushManager', {
      value: function MockPushManager() {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        ready: Promise.resolve({
          pushManager: { getSubscription: vi.fn().mockResolvedValue(null) },
        }),
      },
      configurable: true,
    });

    vi.spyOn(pushApi, 'fetchVapidPublicKey').mockResolvedValueOnce({
      configured: false,
      publicKey: null,
    });

    renderWithFanAuth(<WicketAlertsButton matchId="demo" />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable Wicket Alerts' }));

    await waitFor(() => {
      expect(
        screen.getByText(/Wicket push notifications are not configured on the server yet\./i),
      ).toBeInTheDocument();
    });
  });

  it('subscribes and unsubscribes cleanly when permission and VAPID key are available', async () => {
    const unsubscribeMock = vi.fn().mockResolvedValue(true);
    const mockSub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
      }),
      unsubscribe: unsubscribeMock,
    };
    const getSubMock = vi.fn().mockResolvedValue(null);
    const subscribeMock = vi.fn().mockResolvedValue(mockSub);

    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'granted', requestPermission: vi.fn().mockResolvedValue('granted') },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'PushManager', {
      value: function MockPushManager() {},
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        ready: Promise.resolve({
          pushManager: { getSubscription: getSubMock, subscribe: subscribeMock },
        }),
      },
      configurable: true,
    });

    vi.spyOn(pushApi, 'fetchVapidPublicKey').mockResolvedValueOnce({
      configured: true,
      publicKey: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
    });
    const apiSubSpy = vi
      .spyOn(pushApi, 'subscribeToWicketAlerts')
      .mockResolvedValueOnce({ subscribed: true, matchId: 'demo' });
    const apiUnsubSpy = vi
      .spyOn(pushApi, 'unsubscribeFromWicketAlerts')
      .mockResolvedValueOnce({ unsubscribed: true });

    renderWithFanAuth(<WicketAlertsButton matchId="demo" />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable Wicket Alerts' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Disable Wicket Alerts' })).toBeInTheDocument();
    });
    expect(apiSubSpy).toHaveBeenCalledWith(
      'demo',
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
      },
      'fan-jwt-token',
    );

    // Next getSubscription returns active subscription for disable
    getSubMock.mockResolvedValueOnce(mockSub);
    fireEvent.click(screen.getByRole('button', { name: 'Disable Wicket Alerts' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Enable Wicket Alerts' })).toBeInTheDocument();
    });
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(apiUnsubSpy).toHaveBeenCalledWith(
      'demo',
      'https://fcm.googleapis.com/fcm/send/sub-1',
      'fan-jwt-token',
    );
  });

  it('service worker rejects protocol-relative //evil.com and external URLs, and accepts safe same-origin paths', async () => {
    const swSource = readFileSync(resolve(__dirname, '../public/sw.js'), 'utf8');
    const listeners: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const openWindow = vi.fn().mockResolvedValue(undefined);

    const mockSelf = {
      location: { origin: 'https://krikbuzz-live-1xfk.vercel.app' },
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        listeners[type] = handler;
      },
      skipWaiting: vi.fn(),
      clients: {
        claim: vi.fn(),
        matchAll: vi.fn().mockResolvedValue([]),
        openWindow,
      },
      registration: { showNotification },
    };

    const runSw = new Function('self', swSource);
    runSw(mockSelf);

    // 1. Push with //evil.com should be sanitized to /
    let pushWaitPromise: Promise<unknown> | undefined;
    listeners.push({
      data: {
        json: () => ({
          title: 'WICKET!',
          body: 'Test',
          tag: 't1',
          url: '//evil.com',
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        pushWaitPromise = p;
      },
    });
    await pushWaitPromise;
    expect(showNotification).toHaveBeenLastCalledWith(
      'WICKET!',
      expect.objectContaining({ data: { url: '/' } }),
    );

    // 2. Push with safe same-origin path should preserve path
    listeners.push({
      data: {
        json: () => ({
          title: 'WICKET!',
          body: 'Test',
          tag: 't2',
          url: '/matches/demo?tab=live',
        }),
      },
      waitUntil: (p: Promise<unknown>) => {
        pushWaitPromise = p;
      },
    });
    await pushWaitPromise;
    expect(showNotification).toHaveBeenLastCalledWith(
      'WICKET!',
      expect.objectContaining({ data: { url: '/matches/demo?tab=live' } }),
    );

    // 3. notificationclick with //evil.com must open / instead
    let clickWaitPromise: Promise<unknown> | undefined;
    listeners.notificationclick({
      notification: { close: vi.fn(), data: { url: '//evil.com' } },
      waitUntil: (p: Promise<unknown>) => {
        clickWaitPromise = p;
      },
    });
    await clickWaitPromise;
    expect(openWindow).toHaveBeenLastCalledWith('/');

    // 4. notificationclick with safe same-origin path opens that path
    listeners.notificationclick({
      notification: { close: vi.fn(), data: { url: '/matches/demo?tab=live' } },
      waitUntil: (p: Promise<unknown>) => {
        clickWaitPromise = p;
      },
    });
    await clickWaitPromise;
    expect(openWindow).toHaveBeenLastCalledWith('/matches/demo?tab=live');
  });
});
