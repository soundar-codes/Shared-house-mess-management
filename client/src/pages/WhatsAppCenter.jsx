import React, { useState, useEffect, useCallback } from 'react';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Badge from '../components/Badge';
import WhatsAppNotificationModal from '../components/WhatsAppNotificationModal';
import AutomationCenterPanel from '../components/AutomationCenterPanel';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../services/apiClient';
import {
  NOTIFICATION_TYPE_OPTIONS,
  RECIPIENT_MODE_OPTIONS,
  STATUS_LABELS,
  STATUS_VARIANTS,
  TEMPLATE_PLACEHOLDERS,
  extractUnresolvedPlaceholders,
  formatKolkataTimestamp,
  copyTextToClipboard,
  getTypeLabel,
  buildWhatsAppShareUrl,
  buildSmsDraftUrl,
  deduplicateSmsMembers
} from '../utils/whatsappClientUtils';
import './WhatsAppCenter.css';

const TABS = [
  { id: 'compose', label: 'Create & Send', icon: '💬' },
  { id: 'history', label: 'Notification History', icon: '📜' },
  { id: 'contacts', label: 'Phone Numbers & Group', icon: '📱' },
  { id: 'templates', label: 'Message Templates', icon: '🧩' }
];

export default function WhatsAppCenter() {
  const { user, checkAuth } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [activeTab, setActiveTab] = useState('compose');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  // Dashboard data
  const [stats, setStats] = useState(null);
  const [members, setMembers] = useState([]);
  const [groupSettings, setGroupSettings] = useState({ groupName: '', groupLink: '', isConfigured: false });
  const [templates, setTemplates] = useState([]);
  const [sources, setSources] = useState({ payments: [], messUnavailability: [], leaves: [] });

  // Composer state
  const [notificationType, setNotificationType] = useState('PAYMENT_RECEIVED');
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [title, setTitle] = useState('Mess Payment Received');
  const [messageContent, setMessageContent] = useState('');
  const [recipientMode, setRecipientMode] = useState('INDIVIDUAL');
  const [includeGroup, setIncludeGroup] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [relatedEntityType, setRelatedEntityType] = useState(null);
  const [relatedEntityId, setRelatedEntityId] = useState(null);
  const [activePreparedNotification, setActivePreparedNotification] = useState(null);

  // History & Filters state
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [filters, setFilters] = useState({
    search: '',
    type: '',
    status: '',
    recipientUserId: '',
    dateFrom: '',
    dateTo: ''
  });
  const [modalNotification, setModalNotification] = useState(null);

  // Contacts & Group settings form state
  const [phoneInputs, setPhoneInputs] = useState({});
  const [groupForm, setGroupForm] = useState({ groupName: '', groupLink: '' });

  // Template editing state
  const [templateEdits, setTemplateEdits] = useState({});

  const applyTemplateDefaults = useCallback((type, tplList) => {
    const found = (tplList || []).find(t => t.notificationType === type);
    if (found) {
      setTitle(found.titleTemplate || found.name);
      setMessageContent(found.bodyTemplate);
      const mode = found.defaultRecipientMode || 'INDIVIDUAL';
      setRecipientMode(mode);
      setIncludeGroup(mode === 'GROUP' || mode === 'GROUP_AND_INDIVIDUALS');
      if (mode === 'GROUP') {
        setSelectedUserIds([]);
      }
    }
  }, []);

  const hasActiveFilters = Boolean(
    filters.search.trim() ||
    filters.type ||
    filters.status ||
    filters.recipientUserId ||
    filters.dateFrom ||
    filters.dateTo
  );

  const loadDashboard = useCallback(async ({ preserveFilteredHistory = false } = {}) => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/v1/whatsapp/dashboard');
      if (res.status === 401) {
        if (checkAuth) checkAuth();
        return;
      }
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error?.message || 'Failed to load WhatsApp Notification Center');
      }
      const data = await res.json();
      setStats(data.stats);
      setMembers(data.members || []);
      setGroupSettings(data.groupSettings || { groupName: '', groupLink: '', isConfigured: false });
      setGroupForm({
        groupName: data.groupSettings?.groupName || '',
        groupLink: data.groupSettings?.groupLink || ''
      });
      setTemplates(data.templates || []);
      setSources(data.sources || { payments: [], messUnavailability: [], leaves: [] });
      if (!preserveFilteredHistory) {
        setHistory(data.recentNotifications || []);
      }

      const phones = {};
      (data.members || []).forEach(m => {
        phones[m.userId] = m.whatsappPhone || '';
      });
      setPhoneInputs(phones);

      const tplMap = {};
      (data.templates || []).forEach(t => {
        tplMap[t.notificationType] = {
          name: t.name,
          titleTemplate: t.titleTemplate || '',
          bodyTemplate: t.bodyTemplate || '',
          defaultRecipientMode: t.defaultRecipientMode || 'INDIVIDUAL'
        };
      });
      setTemplateEdits(tplMap);

      setMessageContent(prev => {
        if (prev) return prev;
        const firstTpl = (data.templates || []).find(t => t.notificationType === 'PAYMENT_RECEIVED');
        return firstTpl?.bodyTemplate || '';
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [isAdmin, checkAuth]);

  const fetchFilteredHistory = useCallback(async () => {
    if (!isAdmin) return;
    setHistoryLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filters.search.trim()) qs.set('search', filters.search.trim());
      if (filters.type) qs.set('type', filters.type);
      if (filters.status) qs.set('status', filters.status);
      if (filters.recipientUserId) qs.set('recipientUserId', filters.recipientUserId);
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      const res = await apiFetch(`/api/v1/whatsapp/notifications?${qs.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setHistory(data.notifications || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setHistoryLoading(false);
    }
  }, [isAdmin, filters]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleCategoryChange = (nextType) => {
    setNotificationType(nextType);
    setSelectedSourceId('');
    setRelatedEntityType(null);
    setRelatedEntityId(null);
    setActivePreparedNotification(null);
    setError(null);
    setSuccess(null);
    applyTemplateDefaults(nextType, templates);
  };

  const handleComposeFromSource = async (entityId) => {
    setSelectedSourceId(entityId);
    setActivePreparedNotification(null);
    setError(null);
    setSuccess(null);

    if (!entityId) {
      applyTemplateDefaults(notificationType, templates);
      setRelatedEntityType(null);
      setRelatedEntityId(null);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/v1/whatsapp/compose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notificationType,
          relatedEntityId: entityId
        })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to load database record into message');
      }
      const draft = data.draft;
      setTitle(draft.title || '');
      setMessageContent(draft.messageContent || '');
      setRelatedEntityType(draft.relatedEntityType);
      setRelatedEntityId(draft.relatedEntityId);
      setRecipientMode(draft.defaultRecipientMode || 'INDIVIDUAL');
      setIncludeGroup(Boolean(draft.defaultIncludeGroup));
      setSelectedUserIds(draft.defaultRecipientUserIds || []);
      setSuccess('Loaded real database values into the message preview.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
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

  const toggleRecipient = (userId) => {
    if (recipientMode === 'INDIVIDUAL') {
      setSelectedUserIds([userId]);
      return;
    }
    setSelectedUserIds(prev =>
      prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]
    );
  };

  const handleCreateNotification = async (initialStatus = 'PREPARED') => {
    setError(null);
    setSuccess(null);

    if (!messageContent.trim()) {
      setError('Message content cannot be empty.');
      return;
    }

    if (!includeGroup && selectedUserIds.length === 0) {
      setError('Please select at least one recipient (member or common WhatsApp group).');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/v1/whatsapp/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notificationType,
          title,
          messageContent,
          relatedEntityType,
          relatedEntityId,
          recipientMode,
          recipientUserIds: selectedUserIds,
          includeGroup,
          status: initialStatus
        })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to save notification');
      }
      setActivePreparedNotification(data.notification);
      setSuccess(
        initialStatus === 'DRAFT'
          ? `Saved Draft #${data.notification.id} in PostgreSQL.`
          : `Notification #${data.notification.id} prepared. Launch WhatsApp below to send manually.`
      );
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenIndividualChat = async (notif, action) => {
    if (!action.waUrl) return;
    window.open(action.waUrl, '_blank', 'noopener,noreferrer');
    try {
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${notif.id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'INDIVIDUAL', targetUserId: action.userId })
      });
      if (res.ok) {
        const data = await res.json();
        setActivePreparedNotification(data.notification);
        setSuccess(`Opened WhatsApp chat for ${action.name}. Remember to press Send manually inside WhatsApp.`);
        await loadDashboard();
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const handleCopyMessage = async (text) => {
    try {
      await copyTextToClipboard(text);
      setSuccess('Message copied to clipboard! Paste it into your WhatsApp group and press Send manually.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleOpenGroupLink = async (notif, _groupAction) => {
    const shareUrl = buildWhatsAppShareUrl(notif.messageContent);
    window.open(shareUrl, '_blank', 'noopener,noreferrer');
    try {
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${notif.id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'GROUP' })
      });
      if (res.ok) {
        const data = await res.json();
        setActivePreparedNotification(data.notification);
        setSuccess('Opened WhatsApp share with prefilled message. Select your household group in WhatsApp to send.');
        await loadDashboard();
      }
    } catch (err) {
      setError(err.message);
    }
  };

  const handleConfirmManual = async (notifId) => {
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/v1/whatsapp/notifications/${notifId}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Manually confirmed by admin' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to confirm');
      if (activePreparedNotification?.id === notifId) {
        setActivePreparedNotification(data.notification);
      }
      setSuccess(`Notification #${notifId} marked as Manually Confirmed.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSavePhone = async (userId, clear = false) => {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/v1/whatsapp/members/${userId}/phone`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsappPhone: clear ? null : phoneInputs[userId] })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to update WhatsApp phone number');
      }
      setSuccess(
        data.member.whatsappPhone
          ? `Saved ${data.member.name}'s WhatsApp number (${data.member.whatsappPhone}).`
          : `Cleared WhatsApp number for ${data.member.name}.`
      );
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveGroupSettings = async (e) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await apiFetch('/api/v1/whatsapp/group', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(groupForm)
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to save group settings');
      }
      setSuccess('Common WhatsApp group settings updated.');
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveTemplate = async (type) => {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const payload = templateEdits[type];
      const res = await apiFetch(`/api/v1/whatsapp/templates/${type}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Failed to save template');
      }
      setSuccess(`Template '${data.template.name}' saved.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetTemplate = async (type) => {
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await apiFetch(`/api/v1/whatsapp/templates/${type}/reset`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to reset template');
      setSuccess(`Template '${data.template.name}' reset to default.`);
      await loadDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="wa-center">
        <PageHeader title="Access Denied" description="Administrator privileges required." />
        <Card>
          <p>Only household administrators can access the WhatsApp Notification Center and member phone numbers.</p>
        </Card>
      </div>
    );
  }

  const unresolvedPlaceholders = extractUnresolvedPlaceholders(messageContent);
  const missingPhoneCount = stats?.membersMissingPhoneCount || 0;

  const renderSourceSelector = () => {
    if (notificationType === 'PAYMENT_RECEIVED') {
      return (
        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-source-select">Load from Recorded Payment</label>
          <select
            id="wa-source-select"
            className="form-input"
            value={selectedSourceId}
            onChange={(e) => handleComposeFromSource(e.target.value)}
          >
            <option value="">-- Select a valid payment from PostgreSQL --</option>
            {sources.payments.map(p => (
              <option key={p.id} value={p.id}>
                #{p.id} • {p.memberName} • ₹{p.amountRupees} • {p.paymentDate} ({p.billingMonth})
              </option>
            ))}
          </select>
        </div>
      );
    }
    if (notificationType === 'MESS_UNAVAILABLE' || notificationType === 'MESS_UNAVAILABLE_REVOKED') {
      const list = sources.messUnavailability.filter(u =>
        notificationType === 'MESS_UNAVAILABLE' ? u.status === 'ACTIVE' : u.status === 'REVOKED'
      );
      return (
        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-source-select">Load from Mess Unavailability Record</label>
          <select
            id="wa-source-select"
            className="form-input"
            value={selectedSourceId}
            onChange={(e) => handleComposeFromSource(e.target.value)}
          >
            <option value="">-- Select declaration --</option>
            {list.map(u => (
              <option key={u.id} value={u.id}>
                #{u.id} • {u.declarationDate} • {u.affectedMeals} • {u.reason}
              </option>
            ))}
          </select>
        </div>
      );
    }
    if (['LEAVE_CREATED', 'LEAVE_UPDATED', 'LEAVE_CANCELLED'].includes(notificationType)) {
      const list = sources.leaves.filter(l =>
        notificationType === 'LEAVE_CANCELLED' ? l.status === 'CANCELLED' : l.status === 'ACTIVE'
      );
      return (
        <div className="form-group mb-3">
          <label className="form-label" htmlFor="wa-source-select">Load from Member Leave Record</label>
          <select
            id="wa-source-select"
            className="form-input"
            value={selectedSourceId}
            onChange={(e) => handleComposeFromSource(e.target.value)}
          >
            <option value="">-- Select leave record --</option>
            {list.map(l => (
              <option key={l.id} value={l.id}>
                #{l.id} • {l.memberName} • {l.startDate} to {l.endDate} ({l.affectedMeals})
              </option>
            ))}
          </select>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="wa-center">
      <PageHeader
        title="💬 WhatsApp Notification Center"
        description="Automatic multi-channel household notifications (In-App, Browser Web Push, Official WhatsApp Cloud API) plus optional manual Click-to-Chat tools."
      />

      <AutomationCenterPanel />

      <div className="wa-disclaimer">
        ℹ️ <strong>Free Click-to-Chat Mode:</strong> Individual links use <code>https://wa.me/91XXXXXXXXXX?text=...</code> and group messages are copied for manual paste. Admins always review and send manually in WhatsApp—no paid APIs or automated sending are used.
      </div>

      {error && <div className="wa-error-box">⚠️ {error}</div>}
      {success && <div className="wa-success-box">✓ {success}</div>}

      {!loading && missingPhoneCount > 0 && (
        <div className="wa-warning-box">
          ⚠️ <strong>{missingPhoneCount} active member(s)</strong> are missing a WhatsApp phone number.{' '}
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginLeft: '0.5rem', padding: '0.2rem 0.6rem' }}
            onClick={() => setActiveTab('contacts')}
          >
            Manage Phone Numbers
          </button>
        </div>
      )}

      {/* KPI Overview */}
      {stats && (
        <div className="wa-kpi-grid">
          <div className="wa-kpi-card">
            <div className="wa-kpi-label">Prepared / Draft</div>
            <div className="wa-kpi-value">{(stats.PREPARED || 0) + (stats.DRAFT || 0)}</div>
          </div>
          <div className="wa-kpi-card">
            <div className="wa-kpi-label">WhatsApp Opened</div>
            <div className="wa-kpi-value">{stats.WHATSAPP_OPENED || 0}</div>
          </div>
          <div className="wa-kpi-card">
            <div className="wa-kpi-label">Manually Confirmed</div>
            <div className="wa-kpi-value" style={{ color: 'var(--color-success)' }}>{stats.MANUALLY_CONFIRMED || 0}</div>
          </div>
          <div className="wa-kpi-card">
            <div className="wa-kpi-label">Phones Configured</div>
            <div className="wa-kpi-value">{stats.membersWithPhone} / {stats.membersTotal}</div>
          </div>
          <div className="wa-kpi-card">
            <div className="wa-kpi-label">Common Group Link</div>
            <div className="wa-kpi-value" style={{ fontSize: '1rem', marginTop: '0.6rem' }}>
              <Badge variant={groupSettings.isConfigured ? 'success' : 'warning'}>
                {groupSettings.isConfigured ? 'Configured' : 'Not Set'}
              </Badge>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="wa-tabs" role="tablist">
        {TABS.map(tab => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`wa-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <Card><p>Loading WhatsApp Notification Center...</p></Card>
      ) : (
        <>
          {/* TAB 1: CREATE & SEND */}
          {activeTab === 'compose' && (
            <div className="wa-composer-grid">
              <Card>
                <h3 style={{ marginTop: 0 }}>1. Compose Notification</h3>

                <div className="form-group mb-3">
                  <label className="form-label" htmlFor="wa-type-select">Notification Category</label>
                  <select
                    id="wa-type-select"
                    className="form-input"
                    value={notificationType}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                  >
                    {NOTIFICATION_TYPE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.icon} {opt.label}</option>
                    ))}
                  </select>
                </div>

                {renderSourceSelector()}

                <div className="form-group mb-3">
                  <label className="form-label" htmlFor="wa-title-input">Notification Title</label>
                  <input
                    id="wa-title-input"
                    type="text"
                    className="form-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Enter announcement or notification title"
                  />
                </div>

                <div className="form-group mb-3">
                  <label className="form-label" htmlFor="wa-body-textarea">Message Body (Editable)</label>
                  <textarea
                    id="wa-body-textarea"
                    rows={7}
                    className="form-input"
                    value={messageContent}
                    onChange={(e) => setMessageContent(e.target.value)}
                    placeholder="Type or customize your WhatsApp message..."
                  />
                </div>

                {unresolvedPlaceholders.length > 0 && (
                  <div className="wa-warning-box">
                    ⚠️ Unresolved placeholders: <strong>{unresolvedPlaceholders.join(', ')}</strong>. Edit the message or select a database record above before sending.
                  </div>
                )}

                <h4 style={{ margin: '1rem 0 0.5rem 0' }}>2. Customize Recipients</h4>
                <div className="form-group mb-3">
                  <label className="form-label" htmlFor="wa-recipient-mode">Recipient Selection Mode</label>
                  <select
                    id="wa-recipient-mode"
                    className="form-input"
                    value={recipientMode}
                    onChange={(e) => handleModeChange(e.target.value)}
                  >
                    {RECIPIENT_MODE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                {recipientMode !== 'GROUP' && (
                  <div className="wa-recipient-chips">
                    {members.map(m => (
                      <label key={m.userId} className="wa-recipient-item">
                        <input
                          type={recipientMode === 'INDIVIDUAL' ? 'radio' : 'checkbox'}
                          name="wa-composer-recipient"
                          checked={selectedUserIds.includes(m.userId)}
                          onChange={() => toggleRecipient(m.userId)}
                        />
                        <span>{m.name}</span>
                        {!m.hasPhone && <Badge variant="danger">Missing Phone</Badge>}
                      </label>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', marginTop: '1rem' }}>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={submitting}
                    onClick={() => handleCreateNotification('PREPARED')}
                  >
                    {submitting ? 'Saving...' : 'Prepare & Save Notification'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => handleCreateNotification('DRAFT')}
                  >
                    Save as Draft
                  </Button>
                </div>
              </Card>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <Card>
                  <h3 style={{ marginTop: 0 }}>3. Message Preview</h3>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
                    <strong>{title || 'Untitled Notification'}</strong>
                  </div>
                  <div className="wa-preview-box">{messageContent || 'Your message preview will appear here...'}</div>
                  <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!messageContent.trim()}
                      onClick={() => handleCopyMessage(messageContent)}
                    >
                      Copy Message
                    </Button>
                  </div>
                </Card>

                {activePreparedNotification && (
                  <Card>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                      <h3 style={{ margin: 0 }}>4. Launch WhatsApp (#{activePreparedNotification.id})</h3>
                      <Badge variant={STATUS_VARIANTS[activePreparedNotification.status]}>
                        {STATUS_LABELS[activePreparedNotification.status]}
                      </Badge>
                    </div>

                    <div className="wa-action-list">
                      {activePreparedNotification.actions?.groupAction?.enabled && (
                        <div className="wa-action-row">
                          <div>
                            <strong>👥 {activePreparedNotification.actions.groupAction.groupName}</strong>
                            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                              {activePreparedNotification.actions.groupAction.configured
                                ? 'Copy message, open group, paste & send.'
                                : 'Group link not set yet.'}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <Button
                              type="button"
                              variant="secondary"
                              onClick={() => handleCopyMessage(activePreparedNotification.messageContent)}
                            >
                              Copy
                            </Button>
                            <Button
                              type="button"
                              variant="primary"
                              disabled={!activePreparedNotification.messageContent?.trim()}
                              onClick={() => handleOpenGroupLink(activePreparedNotification, activePreparedNotification.actions.groupAction)}
                            >
                              Share Message in WhatsApp
                            </Button>
                          </div>
                        </div>
                      )}

                      {activePreparedNotification.status !== 'CANCELLED' &&
                        activePreparedNotification.actions?.groupAction?.enabled &&
                        deduplicateSmsMembers(members).length > 0 && (
                        <div style={{ marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px dashed var(--color-border)' }}>
                          <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                            📱 Separate SMS Drafts (Eligible Household Members)
                          </div>
                          <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                            {deduplicateSmsMembers(members).map(m => {
                                const msg = activePreparedNotification.messageContent?.includes('{member_name}')
                                  ? activePreparedNotification.messageContent.replace(/\{member_name\}/g, m.name)
                                  : activePreparedNotification.messageContent;
                                return (
                                  <a
                                    key={`center-sms-${m.userId}`}
                                    href={buildSmsDraftUrl(m.whatsappPhone, msg)}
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

                      {(activePreparedNotification.actions?.individualActions || []).map(act => (
                        <div key={act.userId} className="wa-action-row">
                          <div>
                            <strong>👤 {act.name}</strong>
                            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                              {act.hasPhone ? act.phone : act.warning}
                            </div>
                          </div>
                          {act.hasPhone ? (
                            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                              <Button
                                type="button"
                                variant="primary"
                                onClick={() => handleOpenIndividualChat(activePreparedNotification, act)}
                              >
                                Open WhatsApp Chat
                              </Button>
                              {activePreparedNotification.status !== 'CANCELLED' &&
                                !members.find(m => m.userId === act.userId)?.smsOptedOut &&
                                members.find(m => m.userId === act.userId)?.isActive !== false && (
                                <a
                                  href={buildSmsDraftUrl(act.phone, activePreparedNotification.messageContent)}
                                  className="btn btn-secondary btn-sm"
                                  style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
                                >
                                  📱 Open SMS Draft
                                </a>
                              )}
                            </div>
                          ) : (
                            <Button type="button" variant="secondary" onClick={() => setActiveTab('contacts')}>
                              Add Number
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>

                    {activePreparedNotification.status !== 'MANUALLY_CONFIRMED' && activePreparedNotification.status !== 'CANCELLED' && (
                      <div style={{ marginTop: '0.85rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <Button
                          type="button"
                          variant="primary"
                          onClick={() => handleConfirmManual(activePreparedNotification.id)}
                          disabled={submitting}
                        >
                          Mark Manually Confirmed
                        </Button>
                      </div>
                    )}
                  </Card>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: NOTIFICATION HISTORY */}
          {activeTab === 'history' && (
            <Card>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <h3 style={{ margin: 0 }}>Notification History (PostgreSQL)</h3>
                <Button type="button" variant="secondary" onClick={fetchFilteredHistory} disabled={historyLoading}>
                  {historyLoading ? 'Filtering...' : 'Apply Filters'}
                </Button>
              </div>

              <div className="wa-filter-bar">
                <input
                  type="text"
                  className="form-input"
                  placeholder="Search message, recipient, ID..."
                  value={filters.search}
                  onChange={(e) => setFilters(prev => ({ ...prev, search: e.target.value }))}
                />
                <select
                  className="form-input"
                  value={filters.type}
                  onChange={(e) => setFilters(prev => ({ ...prev, type: e.target.value }))}
                >
                  <option value="">All Types</option>
                  {NOTIFICATION_TYPE_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <select
                  className="form-input"
                  value={filters.status}
                  onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value }))}
                >
                  <option value="">All Statuses</option>
                  {Object.entries(STATUS_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
                <select
                  className="form-input"
                  value={filters.recipientUserId}
                  onChange={(e) => setFilters(prev => ({ ...prev, recipientUserId: e.target.value }))}
                >
                  <option value="">All Recipients</option>
                  <option value="GROUP">Common WhatsApp Group</option>
                  {members.map(m => (
                    <option key={m.userId} value={m.userId}>{m.name}</option>
                  ))}
                </select>
                <input
                  type="date"
                  className="form-input"
                  aria-label="Filter from date"
                  value={filters.dateFrom}
                  onChange={(e) => setFilters(prev => ({ ...prev, dateFrom: e.target.value }))}
                />
                <input
                  type="date"
                  className="form-input"
                  aria-label="Filter to date"
                  value={filters.dateTo}
                  onChange={(e) => setFilters(prev => ({ ...prev, dateTo: e.target.value }))}
                />
              </div>

              {history.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)', padding: '1rem 0' }}>No WhatsApp notifications match the selected filters.</p>
              ) : (
                <div className="wa-history-list">
                  {history.map(item => {
                    const recLabels = [
                      ...(item.includeGroup ? ['Common Group'] : []),
                      ...(item.selectedRecipients || []).map(r => r.name)
                    ];
                    return (
                      <div key={item.id} className="wa-history-card">
                        <div className="wa-history-head">
                          <div>
                            <strong>#{item.id} &bull; {getTypeLabel(item.notificationType)}</strong>
                            {item.relatedEntityType && (
                              <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginLeft: '0.5rem' }}>
                                ({item.relatedEntityType} #{item.relatedEntityId})
                              </span>
                            )}
                            <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginTop: '0.2rem' }}>
                              Recipients: <strong>{recLabels.join(', ') || 'None'}</strong> &bull; Created: {formatKolkataTimestamp(item.createdAt)}
                              {item.createdByName ? ` by ${item.createdByName}` : ''}
                            </div>
                          </div>
                          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                            <Badge variant={STATUS_VARIANTS[item.status] || 'default'}>
                              {STATUS_LABELS[item.status] || item.status}
                            </Badge>
                            <Button type="button" variant="secondary" onClick={() => setModalNotification(item)}>
                              View / Open WhatsApp
                            </Button>
                          </div>
                        </div>
                        <div className="wa-history-snippet">{item.messageContent}</div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                          WhatsApp Opens: {item.whatsappOpenCount || 0}
                          {item.lastOpenedAt && ` • Last Opened: ${formatKolkataTimestamp(item.lastOpenedAt)}`}
                          {item.manuallyConfirmedAt && ` • Manually Confirmed: ${formatKolkataTimestamp(item.manuallyConfirmedAt)}`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          )}

          {/* TAB 3: PHONE NUMBERS & GROUP */}
          {activeTab === 'contacts' && (
            <div style={{ display: 'grid', gap: '1.5rem' }}>
              <Card>
                <h3 style={{ marginTop: 0 }}>👥 Common WhatsApp Group Configuration</h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Configure your shared house WhatsApp group invite link (<code>https://chat.whatsapp.com/...</code>). Group messages are copied to clipboard for manual paste.
                </p>
                <form onSubmit={handleSaveGroupSettings} style={{ maxWidth: '560px' }}>
                  <div className="form-group mb-3">
                    <label className="form-label" htmlFor="wa-group-name">Group Display Name</label>
                    <input
                      id="wa-group-name"
                      type="text"
                      className="form-input"
                      value={groupForm.groupName}
                      onChange={(e) => setGroupForm(prev => ({ ...prev, groupName: e.target.value }))}
                      placeholder="e.g. Shared House Mess Group"
                    />
                  </div>
                  <div className="form-group mb-3">
                    <label className="form-label" htmlFor="wa-group-link">WhatsApp Group Invite Link</label>
                    <input
                      id="wa-group-link"
                      type="url"
                      className="form-input"
                      value={groupForm.groupLink}
                      onChange={(e) => setGroupForm(prev => ({ ...prev, groupLink: e.target.value }))}
                      placeholder="https://chat.whatsapp.com/..."
                    />
                  </div>
                  <Button type="submit" variant="primary" disabled={submitting}>
                    Save Group Settings
                  </Button>
                </form>
              </Card>

              <Card>
                <h3 style={{ marginTop: 0 }}>📱 Member WhatsApp Phone Numbers (+91 India)</h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                  Phone numbers are normalized to <code>+91XXXXXXXXXX</code>, restricted to admin access only, and never exposed to regular members.
                </p>
                <div className="wa-table-wrap">
                  <table className="wa-table">
                    <thead>
                      <tr>
                        <th>Member</th>
                        <th>Role / Status</th>
                        <th>WhatsApp Number (+91)</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {members.map(m => (
                        <tr key={m.userId}>
                          <td>
                            <strong>{m.name}</strong>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>{m.userId}</div>
                          </td>
                          <td>
                            <Badge variant={m.role === 'ADMIN' ? 'primary' : 'default'}>{m.role}</Badge>{' '}
                            <Badge variant={m.isActive ? 'success' : 'danger'}>{m.isActive ? 'Active' : 'Inactive'}</Badge>
                          </td>
                          <td>
                            <input
                              type="tel"
                              className="form-input"
                              aria-label={`WhatsApp number for ${m.name}`}
                              placeholder="+91 98765 43210"
                              value={phoneInputs[m.userId] ?? ''}
                              onChange={(e) => setPhoneInputs(prev => ({ ...prev, [m.userId]: e.target.value }))}
                            />
                          </td>
                          <td>
                            <Badge variant={m.hasPhone ? 'success' : 'danger'}>
                              {m.hasPhone ? m.whatsappPhone : 'Missing Number'}
                            </Badge>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '0.45rem' }}>
                              <Button
                                type="button"
                                variant="primary"
                                disabled={submitting}
                                onClick={() => handleSavePhone(m.userId, false)}
                              >
                                Save
                              </Button>
                              {m.hasPhone && (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  disabled={submitting}
                                  onClick={() => handleSavePhone(m.userId, true)}
                                >
                                  Clear
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {/* TAB 4: MESSAGE TEMPLATES */}
          {activeTab === 'templates' && (
            <div style={{ display: 'grid', gap: '1.25rem' }}>
              {templates.map(tpl => {
                const edit = templateEdits[tpl.notificationType] || {};
                const placeholders = TEMPLATE_PLACEHOLDERS[tpl.notificationType] || [];
                return (
                  <Card key={tpl.notificationType}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
                      <h3 style={{ margin: 0 }}>{getTypeLabel(tpl.notificationType)}</h3>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={submitting}
                          onClick={() => handleResetTemplate(tpl.notificationType)}
                        >
                          Reset Default
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          disabled={submitting}
                          onClick={() => handleSaveTemplate(tpl.notificationType)}
                        >
                          Save Template
                        </Button>
                      </div>
                    </div>

                    <div style={{ marginBottom: '0.75rem' }}>
                      <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginRight: '0.4rem' }}>Placeholders:</span>
                      {placeholders.map(ph => (
                        <span key={ph} className="wa-placeholder-chip">{ph}</span>
                      ))}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                      <div>
                        <label className="form-label">Default Title</label>
                        <input
                          type="text"
                          className="form-input"
                          value={edit.titleTemplate || ''}
                          onChange={(e) => setTemplateEdits(prev => ({
                            ...prev,
                            [tpl.notificationType]: { ...prev[tpl.notificationType], titleTemplate: e.target.value }
                          }))}
                        />
                      </div>
                      <div>
                        <label className="form-label">Default Recipient Mode</label>
                        <select
                          className="form-input"
                          value={edit.defaultRecipientMode || 'INDIVIDUAL'}
                          onChange={(e) => setTemplateEdits(prev => ({
                            ...prev,
                            [tpl.notificationType]: { ...prev[tpl.notificationType], defaultRecipientMode: e.target.value }
                          }))}
                        >
                          {RECIPIENT_MODE_OPTIONS.map(opt => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Message Body Template</label>
                      <textarea
                        rows={5}
                        className="form-input"
                        value={edit.bodyTemplate || ''}
                        onChange={(e) => setTemplateEdits(prev => ({
                          ...prev,
                          [tpl.notificationType]: { ...prev[tpl.notificationType], bodyTemplate: e.target.value }
                        }))}
                      />
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {modalNotification && (
        <WhatsAppNotificationModal
          notification={modalNotification}
          onClose={() => setModalNotification(null)}
          onUpdated={async (updatedNotif) => {
            setModalNotification(updatedNotif);
            if (hasActiveFilters) {
              await loadDashboard({ preserveFilteredHistory: true });
              await fetchFilteredHistory();
            } else {
              await loadDashboard();
            }
          }}
        />
      )}
    </div>
  );
}
