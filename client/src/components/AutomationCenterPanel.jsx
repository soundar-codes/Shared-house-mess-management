import React, { useState, useEffect, useCallback } from 'react';
import Card from './Card';
import Button from './Button';
import Badge from './Badge';
import { apiFetch } from '../services/apiClient';

export default function AutomationCenterPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const loadAutomation = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/v1/whatsapp/automation');
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch {
      // Non-fatal: keep existing manual tabs usable even if automation endpoint is mocked in unit tests
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAutomation();
  }, [loadAutomation]);

  const handleToggle = async (payload) => {
    setSaving(true);
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/v1/whatsapp/automation', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const json = await res.json();
        setData(prev => (prev ? { ...prev, settings: json.settings } : prev));
        setStatusMsg('Automation settings updated.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRetryFailed = async () => {
    setRetrying(true);
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/v1/whatsapp/automation/retry', { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        setStatusMsg(`Retried ${json.retried || 0} failed delivery item(s).`);
        await loadAutomation();
      }
    } finally {
      setRetrying(false);
    }
  };

  if (loading && !data) {
    return null;
  }
  if (!data || !data.settings) {
    return null;
  }

  const { cloudApi, householdGroup, settings, scheduleInfo, waCounts, pushCounts, deliveryMetrics, members, recentDeliveries } = data;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '1.5rem' }}>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
          <div>
            <h3 style={{ margin: 0 }}>Automatic Notification Engine</h3>
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
              Events automatically trigger In-App, Browser Web Push, and Official WhatsApp Cloud API (when configured & consented).
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Badge variant={settings.autoEnabled ? 'success' : 'warning'}>
              Auto Engine: {settings.autoEnabled ? 'Enabled' : 'Paused'}
            </Badge>
            <Badge variant={cloudApi.configured ? 'success' : 'neutral'}>
              WhatsApp Cloud API: {cloudApi.configured ? 'Connected' : 'Not Configured'}
            </Badge>
          </div>
        </div>

        <div style={{ padding: '0.65rem 0.85rem', borderRadius: '8px', background: 'rgba(59,130,246,0.1)', fontSize: '0.85rem', marginBottom: '1rem' }}>
          <strong>Existing Group Compatibility:</strong> {cloudApi.groupApiNotice}
          <div style={{ marginTop: '0.25rem' }}>
            Household Group: <strong>{householdGroup.groupName}</strong> ({householdGroup.hasInviteLink ? 'Invite link stored securely' : 'No invite link'})
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
          <div>
            <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.92rem' }}>Master & Category Switches</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.88rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={Boolean(settings.autoEnabled)}
                  onChange={() => handleToggle({ autoEnabled: !settings.autoEnabled })}
                />
                <strong>Enable Automatic Notifications</strong>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={Boolean(settings.whatsappAutoEnabled)}
                  onChange={() => handleToggle({ whatsappAutoEnabled: !settings.whatsappAutoEnabled })}
                />
                <span>Send via Official WhatsApp Cloud API</span>
              </label>
              {[
                ['food', 'Food & Leaves'],
                ['menus', 'Daily Menu Updates'],
                ['chores', 'Cleaning Duties'],
                ['payments', 'Mess Bills & Payments'],
                ['expenses', 'Shared Expenses'],
                ['announcements', 'Group Announcements']
              ].map(([key, label]) => (
                <label key={key} style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    disabled={saving}
                    checked={Boolean(settings.categories?.[key])}
                    onChange={() => handleToggle({ categories: { [key]: !settings.categories?.[key] } })}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.92rem' }}>Scheduled Reminders (Asia/Kolkata)</h4>
            {scheduleInfo?.next && (
              <div style={{ marginBottom: '0.5rem', fontSize: '0.86rem' }}>
                Next Scheduled: <Badge variant="primary">{scheduleInfo.next.time}</Badge> — {scheduleInfo.next.label}
              </div>
            )}
            <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
              {(scheduleInfo?.schedule || []).map(s => (
                <li key={s.slot}>{s.time}: {s.label}</li>
              ))}
            </ul>
          </div>

          <div>
            <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.92rem' }}>Delivery Status & Retries</h4>
            <div style={{ fontSize: '0.83rem', marginBottom: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
              <div>In-App: Created {deliveryMetrics?.created ?? 0} • Read {deliveryMetrics?.read ?? 0}</div>
              <div>
                Web Push: Queued {deliveryMetrics?.push?.queued ?? (pushCounts.QUEUED || 0)} • Provider Accepted {deliveryMetrics?.push?.providerAccepted ?? (pushCounts.ACCEPTED || 0)} • Delivered {deliveryMetrics?.push?.delivered ?? 0} • Failed {deliveryMetrics?.push?.failed ?? (pushCounts.FAILED || 0)} • Skipped {deliveryMetrics?.push?.skipped ?? 0}
              </div>
              <div>
                WhatsApp API: Queued {deliveryMetrics?.whatsapp?.queued ?? (waCounts.QUEUED || 0)} • Provider Accepted {deliveryMetrics?.whatsapp?.providerAccepted ?? (waCounts.SENT || 0)} • Delivered {deliveryMetrics?.whatsapp?.delivered ?? 0} • Failed {deliveryMetrics?.whatsapp?.failed ?? (waCounts.FAILED || 0)} • Skipped {deliveryMetrics?.whatsapp?.skipped ?? ((waCounts.SKIPPED_NO_CONSENT || 0) + (waCounts.SKIPPED_NOT_CONFIGURED || 0) + (waCounts.SKIPPED_OPTED_OUT || 0))}
              </div>
              {deliveryMetrics?.deliveryEvidenceNote && (
                <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: '0.2rem' }}>
                  {deliveryMetrics.deliveryEvidenceNote}
                </div>
              )}
            </div>
            <Button size="sm" variant="secondary" onClick={handleRetryFailed} disabled={retrying}>
              {retrying ? 'Retrying...' : 'Retry Failed Deliveries'}
            </Button>
            {statusMsg && <div style={{ color: '#10b981', fontSize: '0.84rem', marginTop: '0.4rem' }}>{statusMsg}</div>}
          </div>
        </div>

        <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
          <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.92rem' }}>Member Phone & Consent Status ({members.length})</h4>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', fontSize: '0.84rem' }}>
            {members.map(m => (
              <div key={m.userId} style={{ padding: '0.4rem 0.65rem', borderRadius: '6px', border: '1px solid var(--color-border)' }}>
                <strong>{m.name}</strong> ({m.phone || 'No phone'}){' '}
                <Badge variant={m.optedOut ? 'danger' : m.consent ? 'success' : 'neutral'}>
                  {m.optedOut ? 'Opted Out' : m.consent ? 'Consented' : 'No Consent'}
                </Badge>
              </div>
            ))}
          </div>
        </div>

        {recentDeliveries.length > 0 && (
          <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
            <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.92rem' }}>Recent Automated Delivery Log</h4>
            <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.83rem' }}>
              {recentDeliveries.slice(0, 8).map(d => (
                <li key={d.id}>
                  <strong>{d.user_name}</strong> — {d.title} <Badge variant={d.status === 'SENT' ? 'success' : d.status === 'FAILED' ? 'danger' : 'neutral'}>{d.status}</Badge>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </div>
  );
}
