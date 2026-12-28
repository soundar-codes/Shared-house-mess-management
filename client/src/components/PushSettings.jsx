import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../services/apiClient';
import Card from './Card';
import Button from './Button';
import Badge from './Badge';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function fetchJson(path, options = {}) {
  const res = await apiFetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Request failed (${res.status})`);
  }
  return data;
}

export default function PushSettings() {
  const isSupported = typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
  const [permission, setPermission] = useState(isSupported ? Notification.permission : 'unsupported');
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [vapidConfigured, setVapidConfigured] = useState(false);
  const [publicKey, setPublicKey] = useState(null);
  const [devices, setDevices] = useState([]);
  const [stats, setStats] = useState(null);
  const [prefs, setPrefs] = useState({
    pushEnabled: true,
    foodReminders: true,
    choreReminders: true,
    paymentReminders: true,
    expenseUpdates: true,
    announcements: true
  });
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadPushState = useCallback(async () => {
    try {
      const [vapidRes, devRes, prefRes, statRes] = await Promise.all([
        fetchJson('/api/v1/notifications/push/vapid-key'),
        fetchJson('/api/v1/notifications/push/devices'),
        fetchJson('/api/v1/notifications/preferences'),
        fetchJson('/api/v1/notifications/push/status')
      ]);

      setVapidConfigured(Boolean(vapidRes.configured));
      setPublicKey(vapidRes.publicKey || null);
      setDevices(devRes.devices || []);
      if (prefRes.preferences) setPrefs(prefRes.preferences);
      setStats(statRes || null);

      if (isSupported) {
        setPermission(Notification.permission);
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        if (reg) {
          const sub = await reg.pushManager.getSubscription();
          setIsSubscribed(Boolean(sub));
        }
      }
    } catch (err) {
      setErrorMsg(err.message || 'Failed to load notification settings');
    }
  }, [isSupported]);

  useEffect(() => {
    loadPushState();
  }, [loadPushState]);

  const handleEnablePush = async () => {
    if (!isSupported) {
      setErrorMsg('Web Push notifications are not supported in this browser.');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setErrorMsg('Browser notification permission was denied. In-app inbox notifications remain active.');
        return;
      }

      if (!vapidConfigured || !publicKey) {
        setErrorMsg('Server VAPID push keys are not configured yet.');
        return;
      }

      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        });
      }

      await fetchJson('/api/v1/notifications/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          deviceLabel: `${navigator.platform || 'Browser'} (${new Date().toLocaleDateString()})`
        })
      });

      setIsSubscribed(true);
      setStatusMsg('Browser push notifications enabled for this device.');
      await loadPushState();
    } catch (err) {
      setErrorMsg(err.message || 'Failed to enable browser push notifications.');
    } finally {
      setLoading(false);
    }
  };

  const handleDisablePush = async () => {
    setLoading(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      let endpoint = null;
      if (isSupported) {
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        if (reg) {
          const sub = await reg.pushManager.getSubscription();
          if (sub) {
            endpoint = sub.endpoint;
            await sub.unsubscribe();
          }
        }
      }

      await fetchJson('/api/v1/notifications/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint })
      });

      setIsSubscribed(false);
      setStatusMsg('Browser push notifications disabled for this device.');
      await loadPushState();
    } catch (err) {
      setErrorMsg(err.message || 'Failed to disable browser push notifications.');
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePref = async (key) => {
    const nextPrefs = { ...prefs, [key]: !prefs[key] };
    setPrefs(nextPrefs);
    try {
      const res = await fetchJson('/api/v1/notifications/preferences', {
        method: 'PUT',
        body: JSON.stringify(nextPrefs)
      });
      if (res.preferences) setPrefs(res.preferences);
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update preferences');
    }
  };

  return (
    <Card className="push-settings-card" style={{ marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h3 style={{ margin: 0 }}>Browser Push Notifications</h3>
          <p style={{ margin: '0.25rem 0 0', color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>
            Receive alerts even when the website tab is closed.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <Badge variant={permission === 'granted' ? 'success' : permission === 'denied' ? 'danger' : 'warning'}>
            Permission: {permission}
          </Badge>
          {isSubscribed ? (
            <Button variant="secondary" onClick={handleDisablePush} disabled={loading}>
              {loading ? 'Updating...' : 'Disable Browser Notifications'}
            </Button>
          ) : (
            <Button variant="primary" onClick={handleEnablePush} disabled={loading || !isSupported}>
              {loading ? 'Enabling...' : 'Enable Browser Notifications'}
            </Button>
          )}
        </div>
      </div>

      {statusMsg && <div className="alert-success" style={{ marginBottom: '0.75rem', padding: '0.6rem 0.9rem', borderRadius: '8px', background: 'rgba(16,185,129,0.12)', color: '#10b981' }}>{statusMsg}</div>}
      {errorMsg && <div className="alert-error" style={{ marginBottom: '0.75rem', padding: '0.6rem 0.9rem', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>{errorMsg}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginTop: '1rem' }}>
        <div>
          <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Notification Preferences</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', fontSize: '0.9rem' }}>
            {[
              ['pushEnabled', 'Master Push Delivery'],
              ['foodReminders', 'Food & Menu Reminders'],
              ['choreReminders', 'Cleaning Duty Reminders'],
              ['paymentReminders', 'Payment Reminders'],
              ['expenseUpdates', 'Shared Expense Updates'],
              ['announcements', 'Household Announcements']
            ].map(([key, label]) => (
              <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(prefs[key])}
                  onChange={() => handleTogglePref(key)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>

        <div>
          <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Authorized Devices ({devices.length})</h4>
          {devices.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>No active push devices registered.</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.85rem' }}>
              {devices.map(d => (
                <li key={d.id} style={{ marginBottom: '0.25rem' }}>
                  <strong>{d.deviceLabel}</strong> — active
                </li>
              ))}
            </ul>
          )}

          {stats?.metrics && (
            <div style={{ marginTop: '0.75rem', fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
              Created {stats.metrics.created} • Queued {stats.metrics.queued} • Provider Accepted {stats.metrics.providerAccepted} • Delivered {stats.metrics.delivered} • Read {stats.metrics.read} • Failed {stats.metrics.failed} • Skipped {stats.metrics.skipped}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
