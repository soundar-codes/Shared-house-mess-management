import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import Badge from '../components/Badge';
import Card from '../components/Card';
import PushSettings from '../components/PushSettings';
import { useNotifications } from '../contexts/NotificationContext';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../services/apiClient';
import './Notifications.css';

function getNotificationIcon(title = '', category = '') {
  const lower = `${title} ${category}`.toLowerCase();
  if (lower.includes('emergency')) return '🚨';
  if (lower.includes('food') || lower.includes('menu')) return '🍽️';
  if (lower.includes('chore') || lower.includes('duty') || lower.includes('cleaning')) return '🧹';
  if (lower.includes('bill') || lower.includes('payment') || lower.includes('expense')) return '💰';
  if (lower.includes('grocery') || lower.includes('pantry')) return '🛒';
  return '🔔';
}

function formatNotificationTime(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;

  const now = new Date();
  const diffMs = now - date;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  });
}

export default function Notifications() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const {
    notifications,
    unreadCount,
    loading,
    error,
    fetchNotifications,
    markAsRead,
    markAllAsRead
  } = useNotifications();

  const [filter, setFilter] = useState('ALL'); // 'ALL' | 'UNREAD' | 'PERSONAL' | 'GROUP'
  const [actionLoading, setActionLoading] = useState(false);

  // Admin Message Composer state
  const [members, setMembers] = useState([]);
  const [composerMode, setComposerMode] = useState('INDIVIDUAL'); // INDIVIDUAL | SELECTED | EVERYONE | EMERGENCY
  const [selectedIds, setSelectedIds] = useState([]);
  const [composerTitle, setComposerTitle] = useState('');
  const [composerMessage, setComposerMessage] = useState('');
  const [composerStatus, setComposerStatus] = useState('');
  const [composerError, setComposerError] = useState('');
  const [sending, setSending] = useState(false);

  const loadMembers = useCallback(async () => {
    if (user?.role !== 'ADMIN') return;
    try {
      const res = await apiFetch('/api/v1/household');
      if (res.ok) {
        const data = await res.json();
        setMembers(data.members || []);
      }
    } catch {
      // Ignore member list load error
    }
  }, [user?.role]);

  useEffect(() => {
    fetchNotifications({ unreadOnly: filter === 'UNREAD' });
    loadMembers();
  }, [fetchNotifications, filter, loadMembers]);

  const handleMarkAsRead = async (id, e) => {
    e.stopPropagation();
    await markAsRead(id);
  };

  const handleMarkAllAsRead = async () => {
    setActionLoading(true);
    try {
      await markAllAsRead();
    } finally {
      setActionLoading(false);
    }
  };

  const toggleRecipient = (id) => {
    if (composerMode === 'INDIVIDUAL') {
      setSelectedIds([id]);
    } else {
      setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
    }
  };

  const effectiveRecipientCount =
    composerMode === 'EVERYONE' || composerMode === 'EMERGENCY'
      ? members.length
      : selectedIds.length;

  const handleSendAdminMessage = async (e) => {
    e.preventDefault();
    setComposerError('');
    setComposerStatus('');

    if (!composerTitle.trim() || !composerMessage.trim()) {
      setComposerError('Please enter both a title and a message.');
      return;
    }
    if ((composerMode === 'INDIVIDUAL' || composerMode === 'SELECTED') && selectedIds.length === 0) {
      setComposerError('Please select at least one recipient.');
      return;
    }

    setSending(true);
    try {
      const res = await apiFetch('/api/v1/notifications/admin/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: composerMode,
          recipientUserIds: selectedIds,
          title: composerTitle.trim(),
          message: composerMessage.trim()
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || 'Failed to send notification');
      }
      setComposerStatus(`Sent to ${data.recipientCount} recipient(s).`);
      setComposerTitle('');
      setComposerMessage('');
      setSelectedIds([]);
      await fetchNotifications({ unreadOnly: filter === 'UNREAD' });
    } catch (err) {
      setComposerError(err.message || 'Failed to send notification');
    } finally {
      setSending(false);
    }
  };

  const displayedNotifications = notifications.filter(n => {
    if (filter === 'UNREAD') return !n.isRead;
    if (filter === 'PERSONAL') return (n.scope || 'PERSONAL') === 'PERSONAL';
    if (filter === 'GROUP') return n.scope === 'GROUP' || n.scope === 'EMERGENCY';
    return true;
  });

  return (
    <div className="notifications-container">
      <PageHeader 
        title="Notifications" 
        description="Personal inbox, household group announcements, and real-time browser push settings." 
      />

      <PushSettings />

      {user?.role === 'ADMIN' && (
        <Card style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ margin: '0 0 0.75rem' }}>Admin Message Composer</h3>
          <form onSubmit={handleSendAdminMessage} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              {[
                ['INDIVIDUAL', 'Send to Individual'],
                ['SELECTED', 'Send to Selected Members'],
                ['EVERYONE', 'Send to Everyone'],
                ['EMERGENCY', 'Emergency Announcement']
              ].map(([modeVal, label]) => (
                <button
                  key={modeVal}
                  type="button"
                  onClick={() => {
                    setComposerMode(modeVal);
                    setSelectedIds([]);
                  }}
                  className={`filter-tab ${composerMode === modeVal ? 'active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {(composerMode === 'INDIVIDUAL' || composerMode === 'SELECTED') && (
              <div>
                <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.4rem' }}>
                  Select Recipient{composerMode === 'SELECTED' ? 's' : ''}:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                  {members.map(m => (
                    <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', fontSize: '0.9rem' }}>
                      <input
                        type={composerMode === 'INDIVIDUAL' ? 'radio' : 'checkbox'}
                        name="admin-recipient"
                        checked={selectedIds.includes(m.id)}
                        onChange={() => toggleRecipient(m.id)}
                      />
                      <span>{m.name} ({m.role})</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <input
              type="text"
              placeholder="Notification title (e.g. Water Tank Maintenance)"
              value={composerTitle}
              onChange={e => setComposerTitle(e.target.value)}
              style={{ padding: '0.6rem 0.8rem', borderRadius: '8px', border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }}
            />
            <textarea
              rows={3}
              placeholder="Write your message..."
              value={composerMessage}
              onChange={e => setComposerMessage(e.target.value)}
              style={{ padding: '0.6rem 0.8rem', borderRadius: '8px', border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }}
            />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <span data-testid="recipient-count-preview" style={{ fontSize: '0.9rem', fontWeight: 600 }}>
                Recipients selected: {effectiveRecipientCount}
              </span>
              <Button type="submit" variant={composerMode === 'EMERGENCY' ? 'danger' : 'primary'} disabled={sending || effectiveRecipientCount === 0}>
                {sending ? 'Sending...' : composerMode === 'EMERGENCY' ? 'Send Emergency Alert' : 'Send Notification'}
              </Button>
            </div>

            {composerStatus && <div style={{ color: '#10b981', fontSize: '0.9rem' }}>{composerStatus}</div>}
            {composerError && <div style={{ color: '#ef4444', fontSize: '0.9rem' }}>{composerError}</div>}
          </form>
        </Card>
      )}

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <Button variant="secondary" size="sm" onClick={() => fetchNotifications({ unreadOnly: filter === 'UNREAD' })}>
            Retry
          </Button>
        </div>
      )}

      <div className="notifications-controls">
        <div className="notification-filter-tabs" role="tablist">
          {[
            ['ALL', 'All'],
            ['PERSONAL', 'Personal'],
            ['GROUP', 'Group'],
            ['UNREAD', 'Unread']
          ].map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={filter === key}
              className={`filter-tab ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
              {key === 'UNREAD' && unreadCount > 0 && <span className="filter-badge">{unreadCount}</span>}
            </button>
          ))}
        </div>

        <div className="notifications-actions">
          {unreadCount > 0 && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleMarkAllAsRead}
              disabled={actionLoading}
            >
              Mark all as read
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fetchNotifications({ unreadOnly: filter === 'UNREAD' })}
            disabled={loading}
          >
            🔄 Refresh
          </Button>
        </div>
      </div>

      {loading && notifications.length === 0 ? (
        <div className="loading-state">Loading notifications...</div>
      ) : displayedNotifications.length === 0 ? (
        <div className="empty-notifications">
          <div className="empty-icon">🎉</div>
          <h3 className="empty-title">
            {filter === 'UNREAD' ? 'No unread notifications' : 'No notifications yet'}
          </h3>
          <p className="empty-description">
            {filter === 'UNREAD'
              ? "You are all caught up! There are no unread alerts at this time."
              : "When housemates cancel food, chores are rotated, or bills are generated, you will see updates here."}
          </p>
        </div>
      ) : (
        <div className="notifications-list">
          {displayedNotifications.map(notification => (
            <div
              key={notification.id}
              className={`notification-card ${!notification.isRead ? 'unread' : 'read'}`}
              onClick={() => {
                if (!notification.isRead) {
                  markAsRead(notification.id);
                }
                if (notification.linkUrl && notification.linkUrl !== '/notifications') {
                  navigate(notification.linkUrl);
                }
              }}
            >
              <div className="notification-icon-wrapper">
                {getNotificationIcon(notification.title, notification.category)}
              </div>
              <div className="notification-content">
                <div className="notification-header">
                  <div className="notification-title-row">
                    <h4 className="notification-title">{notification.title}</h4>
                    {!notification.isRead ? <Badge variant="primary">New</Badge> : <Badge variant="neutral">Read</Badge>}
                    {notification.scope === 'GROUP' && <Badge variant="secondary">Group</Badge>}
                    {notification.scope === 'EMERGENCY' && <Badge variant="danger">Emergency</Badge>}
                    {notification.category && <Badge variant="neutral">{notification.category}</Badge>}
                  </div>
                  <span className="notification-time">{formatNotificationTime(notification.createdAt)}</span>
                </div>
                <p className="notification-message">{notification.message}</p>
                {notification.deliveryStatus && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: '0.35rem' }}>
                    Status: {notification.isRead ? 'Read' : notification.deliveryStatus}
                  </div>
                )}
              </div>
              {!notification.isRead && (
                <div className="notification-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={(e) => handleMarkAsRead(notification.id, e)}
                  >
                    ✓ Mark as read
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
