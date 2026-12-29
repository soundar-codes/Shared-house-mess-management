import React, { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import Button from './Button';
import Badge from './Badge';
import { apiFetch } from '../services/apiClient';
import {
  RECIPIENT_MODE_OPTIONS,
  STATUS_LABELS,
  STATUS_VARIANTS,
  extractUnresolvedPlaceholders,
  copyTextToClipboard,
  getTypeLabel,
  buildClientClickToChatUrl,
  buildWhatsAppShareUrl,
  buildSmsDraftUrl
} from '../utils/whatsappClientUtils';
import './WhatsAppNotificationModal.css';

export default function WhatsAppNotificationModal({
  notification,
  notificationsList = null,
  onClose,
  onUpdated
}) {
  const initialQueue = useMemo(() => {
    if (Array.isArray(notificationsList) && notificationsList.length > 0) {
      return notificationsList;
    }
    return notification ? [notification] : [];
  }, [notification, notificationsList]);

  const [queue, setQueue] = useState(initialQueue);
  const [activeIndex, setActiveIndex] = useState(0);
  const current = queue[activeIndex] || queue[0] || null;

  const [members, setMembers] = useState([]);
  const [title, setTitle] = useState(current?.title || '');
  const [messageContent, setMessageContent] = useState(current?.messageContent || '');
  const [recipientMode, setRecipientMode] = useState(current?.recipientMode || 'INDIVIDUAL');
  const [includeGroup, setIncludeGroup] = useState(Boolean(current?.includeGroup));
  const [selectedUserIds, setSelectedUserIds] = useState(
    (current?.selectedRecipients || []).map(r => r.userId)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setQueue(initialQueue);
    setActiveIndex(0);
  }, [initialQueue]);

  useEffect(() => {
    if (!current) return;
    setTitle(current.title || '');
    setMessageContent(current.messageContent || '');
    setRecipientMode(current.recipientMode || 'INDIVIDUAL');
    setIncludeGroup(Boolean(current.includeGroup));
    setSelectedUserIds((current.selectedRecipients || []).map(r => r.userId));
    setError(null);
    setFeedback(null);
  }, [current]);

  useEffect(() => {
    let active = true;
    apiFetch('/api/v1/whatsapp/members')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (active && data?.members) {
          setMembers(data.members);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!current) return null;

  const isCancelled = current.status === 'CANCELLED';
  const unresolved = extractUnresolvedPlaceholders(messageContent);

  const savedUserIdsSorted = [...(current.selectedRecipients || []).map(r => r.userId)].sort().join(',');
  const currentUserIdsSorted = [...selectedUserIds].sort().join(',');
  const hasUnsavedChanges = !isCancelled && (
    title !== (current.title || '') ||
    messageContent !== (current.messageContent || '') ||
    recipientMode !== (current.recipientMode || 'INDIVIDUAL') ||
    includeGroup !== Boolean(current.includeGroup) ||
    currentUserIdsSorted !== savedUserIdsSorted
  );

  // Build live actions from the latest unsaved messageContent & selectedUserIds so stale URLs are never opened
  const memberInfoMap = new Map();
  (current.actions?.individualActions || []).forEach(a => {
    memberInfoMap.set(a.userId, { userId: a.userId, name: a.name, hasPhone: a.hasPhone, whatsappPhone: a.phone });
  });
  members.forEach(m => {
    memberInfoMap.set(m.userId, m);
  });

  const liveIndividualActions = (recipientMode === 'GROUP' ? [] : selectedUserIds).map(uId => {
    const info = memberInfoMap.get(uId) || { userId: uId, name: uId, hasPhone: false, whatsappPhone: null };
    const personalized = messageContent.includes('{member_name}')
      ? messageContent.replace(/\{member_name\}/g, info.name)
      : messageContent;
    const actionUnresolved = extractUnresolvedPlaceholders(personalized);
    const phone = info.whatsappPhone || null;
    if (!phone) {
      return {
        userId: uId,
        name: info.name,
        hasPhone: false,
        waUrl: null,
        warning: `WhatsApp number not configured for ${info.name}.`,
        unresolvedPlaceholders: actionUnresolved
      };
    }
    return {
      userId: uId,
      name: info.name,
      hasPhone: true,
      phone,
      waUrl: buildClientClickToChatUrl(phone, personalized),
      smsUrl: buildSmsDraftUrl(phone, personalized),
      unresolvedPlaceholders: actionUnresolved
    };
  });

  const serverGroupAction = current.actions?.groupAction || null;
  const liveGroupAction = includeGroup
    ? {
        enabled: true,
        configured: Boolean(serverGroupAction?.configured),
        groupName: serverGroupAction?.groupName || 'Common WhatsApp Group',
        groupLink: serverGroupAction?.groupLink || null,
        copyText: messageContent
      }
    : null;

  const replaceCurrentInQueue = (updatedNotif) => {
    setQueue(prev => prev.map((item, idx) => (idx === activeIndex ? updatedNotif : item)));
    if (onUpdated) onUpdated(updatedNotif);
  };

  const handleModeChange = (mode) => {
    setRecipientMode(mode);
    if (mode === 'GROUP') {
      setIncludeGroup(true);
      setSelectedUserIds([]);
    } else if (mode === 'ALL') {
      setIncludeGroup(false);
      setSelectedUserIds(members.filter(m => m.isActive).map(m => m.userId));
    } else if (mode === 'GROUP_AND_INDIVIDUALS') {
      setIncludeGroup(true);
    } else {
      setIncludeGroup(false);
    }
  };

  const toggleUserSelection = (userId) => {
    if (recipientMode === 'INDIVIDUAL') {
      setSelectedUserIds([userId]);
      return;
    }
    setSelectedUserIds(prev =>
      prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]
    );
  };

  const persistEdits = async () => {
    if (!messageContent.trim()) {
      throw new Error('Notification message content cannot be empty');
    }
    if (!includeGroup && selectedUserIds.length === 0) {
      throw new Error('Please select at least one recipient (member or common WhatsApp group).');
    }

    const res = await apiFetch(`/api/v1/whatsapp/notifications/${current.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        messageContent,
        recipientMode,
        recipientUserIds: selectedUserIds,
        includeGroup
      })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error?.message || 'Failed to update WhatsApp notification');
    }
    replaceCurrentInQueue(data.notification);
    return data.notification;
  };

  const handleSaveEdits = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await persistEdits();
      setFeedback('Notification message and recipients saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenIndividual = async (action) => {
    if (!action.waUrl) return;
    setError(null);

    if (!includeGroup && selectedUserIds.length === 0) {
      setError('Please select at least one recipient before opening WhatsApp.');
      return;
    }

    // Open synchronously with the freshly regenerated URL reflecting the latest edits
    window.open(action.waUrl, '_blank', 'noopener,noreferrer');

    try {
      let targetNotif = current;
      if (hasUnsavedChanges) {
        targetNotif = await persistEdits();
      }
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${targetNotif.id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'INDIVIDUAL', targetUserId: action.userId })
      });
      if (res.ok) {
        const data = await res.json();
        replaceCurrentInQueue(data.notification);
        setFeedback(`Opened WhatsApp chat for ${action.name} with latest message. Press Send manually inside WhatsApp.`);
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const handleCopyGroupMessage = async (text) => {
    setError(null);
    try {
      await copyTextToClipboard(text);
      setFeedback('Latest message copied to clipboard. Paste it into the WhatsApp group and send manually.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleOpenGroup = async (groupAction) => {
    setError(null);
    const shareUrl = buildWhatsAppShareUrl(messageContent);
    try {
      await copyTextToClipboard(messageContent);
    } catch {
      // Clipboard optional; shareUrl already carries full prefilled message
    }
    window.open(shareUrl, '_blank', 'noopener,noreferrer');
    try {
      let targetNotif = current;
      if (hasUnsavedChanges) {
        targetNotif = await persistEdits();
      }
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${targetNotif.id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'GROUP' })
      });
      if (res.ok) {
        const data = await res.json();
        replaceCurrentInQueue(data.notification);
        setFeedback('Opened WhatsApp share with prefilled message. Select your household group in WhatsApp to send.');
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const handleConfirmManual = async () => {
    setSaving(true);
    setError(null);
    try {
      let targetNotif = current;
      if (hasUnsavedChanges) {
        targetNotif = await persistEdits();
      }
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${targetNotif.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Manually sent by admin via WhatsApp Click-to-Chat' })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to confirm notification');
      }
      replaceCurrentInQueue(data.notification);
      setFeedback('Marked as Manually Confirmed.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${current.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Cancelled from notification modal' })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to cancel notification');
      }
      replaceCurrentInQueue(data.notification);
      setFeedback('Notification cancelled.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wa-modal-backdrop" role="dialog" aria-modal="true" aria-label="WhatsApp Notification">
      <div className="wa-modal-panel">
        <div className="wa-modal-header">
          <div>
            <h3 style={{ margin: 0 }}>{getTypeLabel(current.notificationType)}</h3>
            <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
              Notification #{current.id} &bull;{' '}
              <Badge variant={STATUS_VARIANTS[current.status] || 'default'}>
                {STATUS_LABELS[current.status] || current.status}
              </Badge>
              {current.whatsappOpenCount > 0 && ` • Opened ${current.whatsappOpenCount}×`}
            </div>
          </div>
          <Button variant="secondary" type="button" onClick={onClose}>
            Close
          </Button>
        </div>

        {queue.length > 1 && (
          <div className="wa-warning-box" data-testid="bulk-notification-switcher">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <strong>
                📋 Multiple Prepared Notifications ({activeIndex + 1} of {queue.length})
              </strong>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={activeIndex === 0}
                  onClick={() => setActiveIndex(i => Math.max(0, i - 1))}
                >
                  &larr; Prev
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={activeIndex === queue.length - 1}
                  onClick={() => setActiveIndex(i => Math.min(queue.length - 1, i + 1))}
                >
                  Next &rarr;
                </Button>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
              {queue.map((item, idx) => {
                const label = item.selectedRecipients?.[0]?.name || `#${item.id}`;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`btn ${idx === activeIndex ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ padding: '0.2rem 0.55rem', fontSize: '0.78rem' }}
                    onClick={() => setActiveIndex(idx)}
                  >
                    {label} ({STATUS_LABELS[item.status] || item.status})
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="wa-disclaimer">
          ℹ️ Uses free WhatsApp Click-to-Chat. Clicking Open opens WhatsApp with a prefilled message—you must review and press <strong>Send</strong> manually. Delivery and read receipts are not tracked automatically.
        </div>

        {hasUnsavedChanges && (
          <div className="wa-warning-box" data-testid="unsaved-changes-banner">
            ⚠️ <strong>Unsaved Changes:</strong> Your WhatsApp links below have been regenerated with your latest edits. Click <strong>Save Message &amp; Recipient Changes</strong> (or opening WhatsApp will auto-save them) before closing.
          </div>
        )}

        {error && <div className="wa-error-box">⚠️ {error}</div>}
        {feedback && <div className="wa-success-box">✓ {feedback}</div>}
        {unresolved.length > 0 && (
          <div className="wa-warning-box">
            ⚠️ Unresolved placeholders detected: <strong>{unresolved.join(', ')}</strong>. Please replace or edit them before opening WhatsApp.
          </div>
        )}

        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-modal-title">Title</label>
          <input
            id="wa-modal-title"
            type="text"
            className="form-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={isCancelled || saving}
          />
        </div>

        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-modal-message">Message Content (Editable before sending)</label>
          <textarea
            id="wa-modal-message"
            rows={5}
            className="form-input"
            value={messageContent}
            onChange={(e) => setMessageContent(e.target.value)}
            disabled={isCancelled || saving}
          />
        </div>

        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-modal-recipient-mode">Recipients Mode</label>
          <select
            id="wa-modal-recipient-mode"
            className="form-input"
            value={recipientMode}
            onChange={(e) => handleModeChange(e.target.value)}
            disabled={isCancelled || saving}
          >
            {RECIPIENT_MODE_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </div>

        {members.length > 0 && recipientMode !== 'GROUP' && (
          <div className="wa-recipient-chips">
            {members.map(m => {
              const checked = selectedUserIds.includes(m.userId);
              return (
                <label key={m.userId} className="wa-recipient-item">
                  <input
                    type={recipientMode === 'INDIVIDUAL' ? 'radio' : 'checkbox'}
                    name="wa-modal-recipient"
                    checked={checked}
                    disabled={isCancelled || saving}
                    onChange={() => toggleUserSelection(m.userId)}
                  />
                  <span>{m.name}</span>
                  {!m.hasPhone && <Badge variant="danger">No Phone</Badge>}
                </label>
              );
            })}
          </div>
        )}

        {!isCancelled && (
          <div style={{ marginBottom: '1rem' }}>
            <Button type="button" variant={hasUnsavedChanges ? 'primary' : 'secondary'} onClick={handleSaveEdits} disabled={saving}>
              {saving ? 'Saving...' : 'Save Message & Recipient Changes'}
            </Button>
          </div>
        )}

        <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.85rem' }}>
          <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.95rem' }}>WhatsApp Actions</h4>
          {!liveGroupAction && liveIndividualActions.length === 0 && (
            <div className="wa-warning-box">
              ⚠️ No recipient selected. Select at least one member or switch to Common WhatsApp Group.
            </div>
          )}
          <div className="wa-action-list">
            {liveGroupAction?.enabled && (
              <div className="wa-action-row">
                <div>
                  <strong>👥 {liveGroupAction.groupName}</strong>
                  <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    {liveGroupAction.configured
                      ? 'Copy message, open the group, and paste manually.'
                      : 'Group link not configured yet.'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isCancelled || !messageContent.trim()}
                    onClick={() => handleCopyGroupMessage(messageContent)}
                  >
                    Copy Message
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={isCancelled || !messageContent.trim()}
                    onClick={() => handleOpenGroup(liveGroupAction)}
                  >
                    Share Message in WhatsApp
                  </Button>
                </div>
              </div>
            )}

            {recipientMode === 'GROUP' && members.filter(m => m.isActive && m.whatsappPhone).length > 0 && (
              <div style={{ marginTop: '0.65rem', paddingTop: '0.65rem', borderTop: '1px dashed var(--color-border)' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.4rem' }}>
                  📱 Separate SMS Drafts (Eligible Household Members)
                </div>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {members
                    .filter(m => m.isActive && m.whatsappPhone)
                    .map(m => {
                      const personalized = messageContent.includes('{member_name}')
                        ? messageContent.replace(/\{member_name\}/g, m.name)
                        : messageContent;
                      return (
                        <a
                          key={`sms-${m.userId}`}
                          href={buildSmsDraftUrl(m.whatsappPhone, personalized)}
                          className="btn btn-secondary btn-sm"
                          style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
                        >
                          📱 SMS: {m.name}
                        </a>
                      );
                    })}
                </div>
              </div>
            )}

            {liveIndividualActions.map(act => (
              <div key={act.userId} className="wa-action-row">
                <div>
                  <strong>👤 {act.name}</strong>
                  <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                    {act.hasPhone ? act.phone : act.warning}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {act.hasPhone ? (
                    <>
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isCancelled || !messageContent.trim()}
                        onClick={() => handleOpenIndividual(act)}
                      >
                        Open WhatsApp Chat
                      </Button>
                      {act.smsUrl && (
                        <a
                          href={act.smsUrl}
                          className="btn btn-secondary btn-sm"
                          style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
                          aria-disabled={isCancelled || !messageContent.trim()}
                        >
                          📱 Open SMS Draft
                        </a>
                      )}
                    </>
                  ) : (
                    <Link to="/whatsapp" onClick={onClose}>
                      <Button type="button" variant="secondary">Add Phone Number</Button>
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="wa-modal-footer">
          <Link to="/whatsapp" onClick={onClose} style={{ fontSize: '0.85rem' }}>
            Open Full WhatsApp Center &rarr;
          </Link>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {!isCancelled && current.status !== 'MANUALLY_CONFIRMED' && (
              <Button type="button" variant="primary" onClick={handleConfirmManual} disabled={saving}>
                Mark Manually Confirmed
              </Button>
            )}
            {!isCancelled && current.status !== 'MANUALLY_CONFIRMED' && (
              <Button type="button" variant="danger" onClick={handleCancel} disabled={saving}>
                Cancel Notification
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
