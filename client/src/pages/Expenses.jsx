import React, { useState, useEffect, useCallback } from 'react';
import QRCode from 'qrcode';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Badge from '../components/Badge';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../services/apiClient';

const CATEGORIES = [
  'Rent', 'Groceries', 'Electricity', 'Water', 'Gas',
  'Wi-Fi', 'Cleaning', 'Maintenance', 'Emergency', 'Other'
];

function formatRupees(paise) {
  return `₹${(Number(paise || 0) / 100).toFixed(2)}`;
}

export default function Expenses() {
  const { user } = useAuth();
  const [expenses, setExpenses] = useState([]);
  const [settlements, setSettlements] = useState([]);
  const [members, setMembers] = useState([]);
  const [upiAccounts, setUpiAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Add Expense form
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Groceries');
  const [amountRupees, setAmountRupees] = useState('');
  const [paidByUserId, setPaidByUserId] = useState('');
  const [splitType, setSplitType] = useState('EQUAL');
  const [selectedParticipants, setSelectedParticipants] = useState([]);
  const [customRupees, setCustomRupees] = useState({});
  const [submitting, setSubmitting] = useState(false);

  // UPI Account form
  const [myUpiId, setMyUpiId] = useState('');
  const [myPayeeName, setMyPayeeName] = useState('');

  // Active UPI payment modal/panel
  const [payingShare, setPayingShare] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [upiDeepLink, setUpiDeepLink] = useState('');
  const [paymentRef, setPaymentRef] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [expRes, setRes, hhRes, upiRes] = await Promise.all([
        apiFetch('/api/v1/expenses'),
        apiFetch('/api/v1/expenses/settlements'),
        apiFetch('/api/v1/household'),
        apiFetch('/api/v1/expenses/upi-accounts')
      ]);

      const [expData, setData, hhData, upiData] = await Promise.all([
        expRes.json(),
        setRes.json(),
        hhRes.json(),
        upiRes.json()
      ]);

      setExpenses(expData.expenses || []);
      setSettlements(setData.settlements || []);
      const mems = hhData.members || [];
      setMembers(mems);
      setUpiAccounts(upiData.accounts || []);

      if (mems.length > 0) {
        setPaidByUserId(prev => prev || user?.id || mems[0].id);
        setSelectedParticipants(prev => (prev.length > 0 ? prev : mems.map(m => m.id)));
      }
      const mine = (upiData.accounts || []).find(a => a.userId === user?.id);
      if (mine) {
        setMyUpiId(mine.upiId);
        setMyPayeeName(mine.payeeName);
      } else if (user?.name) {
        setMyPayeeName(user.name);
      }
    } catch (err) {
      setError(err.message || 'Failed to load expenses');
    } finally {
      setLoading(false);
    }
  }, [user?.id, user?.name]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateExpense = async (e) => {
    e.preventDefault();
    setError('');
    setStatusMsg('');
    const totalPaise = Math.round(parseFloat(amountRupees) * 100);
    if (!title.trim() || isNaN(totalPaise) || totalPaise <= 0) {
      setError('Enter a valid title and positive rupee amount.');
      return;
    }

    const body = {
      title: title.trim(),
      category,
      totalAmountPaise: totalPaise,
      paidByUserId,
      splitType,
      participantUserIds: selectedParticipants,
      idempotencyKey: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    };

    if (splitType === 'CUSTOM') {
      body.customShares = selectedParticipants.map(uid => ({
        userId: uid,
        shareAmountPaise: Math.round(parseFloat(customRupees[uid] || '0') * 100)
      }));
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/v1/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to create expense');

      setTitle('');
      setAmountRupees('');
      setStatusMsg('Shared expense recorded and participants notified.');
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveUpi = async (e) => {
    e.preventDefault();
    setError('');
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/v1/expenses/upi-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ upiId: myUpiId, payeeName: myPayeeName || user?.name })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to save UPI ID');
      setStatusMsg('Personal UPI ID saved.');
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  };

  const openUpiPayment = async (expense, share) => {
    const receiverUpi = upiAccounts.find(a => a.userId === expense.paidByUserId);
    const pa = receiverUpi?.upiId || 'configure-upi@bank';
    const pn = encodeURIComponent(receiverUpi?.payeeName || expense.paidByName || 'Housemate');
    const am = ((share.shareAmountPaise - share.paidAmountPaise) / 100).toFixed(2);
    const tn = encodeURIComponent(`SharedHouse: ${expense.title}`);
    const link = `upi://pay?pa=${encodeURIComponent(pa)}&pn=${pn}&am=${am}&cu=INR&tn=${tn}`;

    setPayingShare({ expense, share, receiverUpi, amountRupees: am });
    setUpiDeepLink(link);
    setPaymentRef('');
    try {
      const dataUrl = await QRCode.toDataURL(link, { width: 220, margin: 1 });
      setQrDataUrl(dataUrl);
    } catch {
      setQrDataUrl('');
    }
  };

  const handleSubmitPaymentRef = async (e) => {
    e.preventDefault();
    if (!payingShare) return;
    setError('');
    try {
      const res = await apiFetch(`/api/v1/expenses/shares/${payingShare.share.id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentReference: paymentRef })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to submit payment reference');
      setPayingShare(null);
      setStatusMsg('Payment reference submitted. Waiting for receiver confirmation.');
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleVerifyShare = async (shareId, action) => {
    setError('');
    try {
      const res = await apiFetch(`/api/v1/expenses/shares/${shareId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          rejectionReason: action === 'REJECT' ? 'Payment not received in bank/UPI' : ''
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Verification failed');
      setStatusMsg(action === 'CONFIRM' ? 'Payment confirmed.' : 'Payment rejected.');
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleReverseExpense = async (expenseId) => {
    setError('');
    try {
      const res = await apiFetch(`/api/v1/expenses/${expenseId}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Reversed by user' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to reverse expense');
      setStatusMsg('Expense reversed.');
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="expenses-page" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader
        title="Shared Expenses & UPI"
        description="Split household bills accurately in rupees and paise, pay via dynamic UPI QR, and track settlements."
      />

      {statusMsg && <div style={{ padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(16,185,129,0.12)', color: '#10b981' }}>{statusMsg}</div>}
      {error && <div style={{ padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>{error}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.25rem' }}>
        <Card>
          <h3 style={{ marginTop: 0 }}>Add Shared Expense</h3>
          <form onSubmit={handleCreateExpense} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <input
              type="text"
              placeholder="Title (e.g. Monthly Wi-Fi Bill)"
              value={title}
              onChange={e => setTitle(e.target.value)}
              required
              style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <select value={category} onChange={e => setCategory(e.target.value)} style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <input
                type="number"
                step="0.01"
                min="0.01"
                placeholder="Amount (₹)"
                value={amountRupees}
                onChange={e => setAmountRupees(e.target.value)}
                required
                style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <select value={paidByUserId} onChange={e => setPaidByUserId(e.target.value)} style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                {members.map(m => <option key={m.id} value={m.id}>Paid by: {m.name}</option>)}
              </select>
              <select value={splitType} onChange={e => setSplitType(e.target.value)} style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
                <option value="EQUAL">Equal Split</option>
                <option value="SELECTED">Selected Participants</option>
                <option value="CUSTOM">Custom Amounts</option>
              </select>
            </div>

            <div style={{ fontSize: '0.85rem' }}>
              <div style={{ fontWeight: 600, marginBottom: '0.35rem' }}>Participants ({selectedParticipants.length})</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem' }}>
                {members.map(m => (
                  <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <input
                      type="checkbox"
                      checked={selectedParticipants.includes(m.id)}
                      onChange={() => {
                        setSelectedParticipants(prev =>
                          prev.includes(m.id) ? prev.filter(id => id !== m.id) : [...prev, m.id]
                        );
                      }}
                    />
                    <span>{m.name}</span>
                    {splitType === 'CUSTOM' && selectedParticipants.includes(m.id) && (
                      <input
                        type="number"
                        step="0.01"
                        placeholder="₹"
                        value={customRupees[m.id] || ''}
                        onChange={e => setCustomRupees(prev => ({ ...prev, [m.id]: e.target.value }))}
                        style={{ width: '70px', padding: '0.2rem 0.4rem', borderRadius: '4px', border: '1px solid var(--color-border)' }}
                      />
                    )}
                  </label>
                ))}
              </div>
            </div>

            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Saving...' : 'Add Expense'}
            </Button>
          </form>
        </Card>

        <Card>
          <h3 style={{ marginTop: 0 }}>My UPI Payment ID</h3>
          <form onSubmit={handleSaveUpi} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <input
              type="text"
              placeholder="UPI ID (e.g. soundar@okicici)"
              value={myUpiId}
              onChange={e => setMyUpiId(e.target.value)}
              required
              style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
            />
            <input
              type="text"
              placeholder="Payee Display Name"
              value={myPayeeName}
              onChange={e => setMyPayeeName(e.target.value)}
              required
              style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
            />
            <Button type="submit" variant="secondary">Save UPI Account</Button>
          </form>

          <h4 style={{ marginTop: '1.25rem', marginBottom: '0.5rem' }}>Pending Settlements</h4>
          {settlements.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>All household expenses are settled.</p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.9rem' }}>
              {settlements.map((s, idx) => (
                <li key={idx} style={{ marginBottom: '0.3rem' }}>
                  <strong>{s.debtorName}</strong> owes <strong>{s.creditorName}</strong>: {formatRupees(s.owedPaise)}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {payingShare && (
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0 }}>Pay {payingShare.expense.title} — ₹{payingShare.amountRupees}</h3>
            <Button variant="secondary" size="sm" onClick={() => setPayingShare(null)}>Close</Button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1.5rem', alignItems: 'center', marginTop: '1rem' }}>
            {qrDataUrl && <img src={qrDataUrl} alt="Dynamic UPI QR Code" style={{ borderRadius: '8px', border: '1px solid var(--color-border)' }} />}
            <div style={{ flex: 1, minWidth: '240px', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>Payee: <strong>{payingShare.receiverUpi?.payeeName || payingShare.expense.paidByName}</strong></div>
              <div>UPI ID: <code>{payingShare.receiverUpi?.upiId || 'Not configured yet'}</code></div>
              <a href={upiDeepLink} style={{ color: 'var(--color-primary)', fontWeight: 600 }}>Open Installed UPI App</a>
              <form onSubmit={handleSubmitPaymentRef} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder="Enter UTR / Payment Reference"
                  value={paymentRef}
                  onChange={e => setPaymentRef(e.target.value)}
                  required
                  style={{ flex: 1, minWidth: '180px', padding: '0.55rem 0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
                />
                <Button type="submit" variant="primary">Submit Reference</Button>
              </form>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <h3 style={{ marginTop: 0 }}>Expense History</h3>
        {loading ? (
          <p>Loading expenses...</p>
        ) : expenses.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)' }}>No shared expenses recorded yet.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            {expenses.map(exp => (
              <div key={exp.id} style={{ padding: '0.9rem', borderRadius: '10px', border: '1px solid var(--color-border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div>
                    <strong>{exp.title}</strong> <Badge variant="neutral">{exp.category}</Badge>{' '}
                    {exp.status === 'REVERSED' && <Badge variant="danger">Reversed</Badge>}
                    <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                      {exp.expenseDate} • Paid by {exp.paidByName} • Total {formatRupees(exp.totalAmountPaise)}
                    </div>
                  </div>
                  {exp.status === 'ACTIVE' && (user?.role === 'ADMIN' || exp.createdBy === user?.id) && (
                    <Button variant="secondary" size="sm" onClick={() => handleReverseExpense(exp.id)}>
                      Reverse
                    </Button>
                  )}
                </div>

                <div style={{ marginTop: '0.65rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.88rem' }}>
                  {exp.shares.map(share => (
                    <div key={share.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <span>
                        {share.userName}: <strong>{formatRupees(share.shareAmountPaise)}</strong>
                        {share.paymentReference ? ` (Ref: ${share.paymentReference})` : ''}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <Badge variant={share.paymentStatus === 'PAID' ? 'success' : share.paymentStatus === 'PENDING_VERIFICATION' ? 'warning' : share.paymentStatus === 'REJECTED' ? 'danger' : 'neutral'}>
                          {share.paymentStatus}
                        </Badge>
                        {exp.status === 'ACTIVE' && share.userId === user?.id && (share.paymentStatus === 'PENDING' || share.paymentStatus === 'REJECTED') && (
                          <Button size="sm" variant="primary" onClick={() => openUpiPayment(exp, share)}>
                            Pay via UPI
                          </Button>
                        )}
                        {exp.status === 'ACTIVE' && share.paymentStatus === 'PENDING_VERIFICATION' && (exp.paidByUserId === user?.id || user?.role === 'ADMIN') && (
                          <>
                            <Button size="sm" variant="primary" onClick={() => handleVerifyShare(share.id, 'CONFIRM')}>Confirm</Button>
                            <Button size="sm" variant="danger" onClick={() => handleVerifyShare(share.id, 'REJECT')}>Reject</Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
