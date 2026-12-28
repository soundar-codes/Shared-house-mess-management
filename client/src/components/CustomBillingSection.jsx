import React, { useState, useEffect, useCallback } from 'react';
import Card from './Card';
import Button from './Button';
import Badge from './Badge';
import { apiFetch, apiUrl } from '../services/apiClient';
import { getKolkataDateString, shiftKolkataDate, getMonthStartKolkata } from '../utils/foodRules';

function formatRupees(paise = 0) {
  return `₹${((paise || 0) / 100).toFixed(2)}`;
}

const PRESET_OPTIONS = [
  { id: 'DAYS_7', label: '7 Days', days: 7 },
  { id: 'DAYS_10', label: '10 Days', days: 10 },
  { id: 'DAYS_15', label: '15 Days', days: 15 },
  { id: 'DAYS_30', label: '30 Days', days: 30 },
  { id: 'MONTHLY', label: 'Monthly (IST)', days: null },
  { id: 'CUSTOM', label: 'Custom Dates', days: null }
];

export default function CustomBillingSection({ isAdmin, memberCycles = [] }) {
  const todayIst = getKolkataDateString(new Date());

  const [presetType, setPresetType] = useState('DAYS_7');
  const [targetUserId, setTargetUserId] = useState('ALL');
  const [startDate, setStartDate] = useState(() => shiftKolkataDate(todayIst, -6));
  const [endDate, setEndDate] = useState(() => todayIst);

  const [previews, setPreviews] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const [activeBreakdownInv, setActiveBreakdownInv] = useState(null);
  const [activePayInv, setActivePayInv] = useState(null);
  const [payRupees, setPayRupees] = useState('');
  const [payMethod, setPayMethod] = useState('UPI');
  const [payRef, setPayRef] = useState('');

  const fetchInvoices = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/v1/billing/custom-invoices');
      if (res.ok) {
        const data = await res.json();
        setInvoices(data.invoices || []);
      }
    } catch (err) {
      console.error('Failed to load custom invoices:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  const applyPreset = (preset) => {
    setPresetType(preset.id);
    setPreviews([]);
    setError(null);
    const today = getKolkataDateString(new Date());
    if (preset.days) {
      setStartDate(shiftKolkataDate(today, -(preset.days - 1)));
      setEndDate(today);
    } else if (preset.id === 'MONTHLY') {
      const monthStart = getMonthStartKolkata(today);
      setStartDate(monthStart);
      setEndDate(today);
    }
  };

  const handlePreview = async () => {
    setPreviewLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/v1/billing/custom-invoices/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: targetUserId, startDate, endDate, presetType })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to preview custom invoices');
      setPreviews(data.previews || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCreate = async (finalize = false) => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/v1/billing/custom-invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: targetUserId, startDate, endDate, presetType, finalize })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to create custom invoices');
      setSuccess(`Created ${data.invoices?.length || 0} custom invoice(s) (${finalize ? 'Finalized' : 'Draft'}).`);
      setPreviews([]);
      await fetchInvoices();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleFinalize = async (invoiceId) => {
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/v1/billing/custom-invoices/${invoiceId}/finalize`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to finalize invoice');
      setSuccess(`Invoice ${data.invoice?.invoice_number} finalized.`);
      await fetchInvoices();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!activePayInv) return;
    const amountPaise = Math.round(parseFloat(payRupees) * 100);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      setError('Enter a valid positive amount in ₹');
      return;
    }
    setError(null);
    try {
      const res = await apiFetch(`/api/v1/billing/custom-invoices/${activePayInv.id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amountPaise,
          paymentMethod: payMethod,
          referenceNote: payRef,
          idempotencyKey: `ui_${activePayInv.id}_${Date.now()}`
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error?.message || 'Failed to record payment');
      setSuccess(`Recorded payment of ${formatRupees(amountPaise)} for ${activePayInv.invoice_number}.`);
      setActivePayInv(null);
      setPayRupees('');
      setPayRef('');
      await fetchInvoices();
    } catch (err) {
      setError(err.message);
    }
  };

  const hasOverlapInPreview = previews.some(p => p.hasOverlap);

  return (
    <Card className="mt-6" style={{ marginTop: '1.5rem' }}>
      <div style={{ marginBottom: '1rem', borderBottom: '1px solid var(--color-border, #e5e7eb)', paddingBottom: '0.75rem' }}>
        <h2 className="section-title" style={{ margin: 0 }}>🧾 Custom Automatic Billing & Invoices</h2>
        <p style={{ margin: '0.25rem 0 0 0', fontSize: '0.85rem', color: 'var(--text-muted, #6b7280)' }}>
          Generate 7, 10, 15, 30-day, monthly, or custom date-range invoices. Future days are shown as Projected and never billed as completed attendance.
        </p>
      </div>

      {error && <div className="alert-banner alert-error" style={{ marginBottom: '0.75rem' }}>{error}</div>}
      {success && <div className="alert-banner alert-success" style={{ marginBottom: '0.75rem' }}>{success}</div>}

      {isAdmin && (
        <div style={{ backgroundColor: 'var(--color-background, #f9fafb)', padding: '1rem', borderRadius: '8px', marginBottom: '1.25rem', border: '1px solid var(--color-border, #e5e7eb)' }}>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
            {PRESET_OPTIONS.map(p => (
              <Button
                key={p.id}
                type="button"
                size="sm"
                variant={presetType === p.id ? 'primary' : 'secondary'}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </Button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>Member</label>
              <select
                className="form-input"
                aria-label="Custom Billing Member"
                value={targetUserId}
                onChange={(e) => { setTargetUserId(e.target.value); setPreviews([]); }}
              >
                <option value="ALL">All Household Members</option>
                {memberCycles.map(m => (
                  <option key={m.userId} value={m.userId}>{m.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>Start Date (IST)</label>
              <input
                type="date"
                className="form-input"
                aria-label="Custom Billing Start Date"
                value={startDate}
                onChange={(e) => { setPresetType('CUSTOM'); setStartDate(e.target.value); setPreviews([]); }}
              />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>End Date (IST)</label>
              <input
                type="date"
                className="form-input"
                aria-label="Custom Billing End Date"
                value={endDate}
                onChange={(e) => { setPresetType('CUSTOM'); setEndDate(e.target.value); setPreviews([]); }}
              />
            </div>
            <Button type="button" variant="secondary" onClick={handlePreview} disabled={previewLoading}>
              {previewLoading ? 'Calculating...' : 'Preview Invoices'}
            </Button>
          </div>

          {previews.length > 0 && (
            <div style={{ marginTop: '1rem' }}>
              <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '0.9rem' }}>Preview ({startDate} → {endDate})</h4>
              <div style={{ overflowX: 'auto' }}>
                <table className="bills-table" style={{ width: '100%', fontSize: '0.85rem' }}>
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Actual Days</th>
                      <th>Projected Days</th>
                      <th>Actual Billed</th>
                      <th>Projected (Future)</th>
                      <th>Overlap Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previews.map(p => (
                      <tr key={p.userId}>
                        <td>{p.userName}</td>
                        <td>{p.actualChargeableDays}</td>
                        <td>{p.projectedDays}</td>
                        <td><strong>{formatRupees(p.actualAmountPaise)}</strong></td>
                        <td>{formatRupees(p.projectedAmountPaise)}</td>
                        <td>
                          {p.hasOverlap ? (
                            <Badge variant="danger">{p.overlapReason}</Badge>
                          ) : (
                            <Badge variant="success">Clear</Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
                <Button type="button" variant="secondary" disabled={saving || hasOverlapInPreview} onClick={() => handleCreate(false)}>
                  Save as Draft
                </Button>
                <Button type="button" variant="primary" disabled={saving || hasOverlapInPreview} onClick={() => handleCreate(true)}>
                  Save & Finalize Invoices
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted, #6b7280)' }}>Loading custom invoices...</p>
      ) : invoices.length === 0 ? (
        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted, #6b7280)' }}>No custom invoices generated yet.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="bills-table" style={{ width: '100%', fontSize: '0.85rem' }}>
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Member</th>
                <th>Period</th>
                <th>Actual Billed</th>
                <th>Projected</th>
                <th>Paid</th>
                <th>Balance</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map(inv => (
                <tr key={inv.id}>
                  <td><strong>{inv.invoice_number}</strong></td>
                  <td>{inv.user_name}</td>
                  <td>{inv.start_date} → {inv.end_date}</td>
                  <td>{formatRupees(inv.actual_amount_paise)}</td>
                  <td>{formatRupees(inv.projected_amount_paise)}</td>
                  <td>{formatRupees(inv.paid_amount_paise)}</td>
                  <td><strong>{formatRupees(inv.balancePaise)}</strong></td>
                  <td>
                    <Badge variant={inv.status === 'FINALIZED' ? 'success' : 'warning'}>{inv.status}</Badge>{' '}
                    <Badge variant={inv.paymentStatus === 'PAID' ? 'success' : inv.paymentStatus === 'PARTIAL' ? 'warning' : 'danger'}>
                      {inv.paymentStatus}
                    </Badge>
                  </td>
                  <td style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    <Button size="sm" variant="secondary" onClick={() => setActiveBreakdownInv(inv)}>Breakdown</Button>
                    <a
                      href={apiUrl(`/api/v1/billing/custom-invoices/${inv.id}/receipt?format=html`)}
                      target="_blank"
                      rel="noreferrer"
                      style={{ fontSize: '0.78rem', padding: '0.3rem 0.55rem', border: '1px solid #d1d5db', borderRadius: '6px', textDecoration: 'none', color: 'inherit' }}
                    >
                      Receipt
                    </a>
                    {isAdmin && inv.status === 'DRAFT' && (
                      <Button size="sm" variant="primary" onClick={() => handleFinalize(inv.id)}>Finalize</Button>
                    )}
                    {isAdmin && inv.balancePaise > 0 && inv.status !== 'VOIDED' && (
                      <Button size="sm" variant="primary" onClick={() => { setActivePayInv(inv); setPayRupees((inv.balancePaise / 100).toFixed(2)); }}>
                        Pay
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {activeBreakdownInv && (
        <div style={{ marginTop: '1rem', padding: '1rem', border: '1px solid var(--color-border, #e5e7eb)', borderRadius: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <h4 style={{ margin: 0 }}>Itemized Breakdown: {activeBreakdownInv.invoice_number} ({activeBreakdownInv.user_name})</h4>
            <Button size="sm" variant="secondary" onClick={() => setActiveBreakdownInv(null)}>Close</Button>
          </div>
          <div style={{ maxHeight: '260px', overflowY: 'auto' }}>
            <table className="bills-table" style={{ width: '100%', fontSize: '0.8rem' }}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Phase</th>
                  <th>Status</th>
                  <th>Actual</th>
                  <th>Projected</th>
                </tr>
              </thead>
              <tbody>
                {(activeBreakdownInv.snapshot_data?.dailyBreakdown || []).map(d => (
                  <tr key={d.date}>
                    <td>{d.date}</td>
                    <td>
                      <Badge variant={d.dayPhase === 'PROJECTED' ? 'warning' : 'success'}>
                        {d.dayPhase || 'ACTUAL'}
                      </Badge>
                    </td>
                    <td>{d.status}</td>
                    <td>{formatRupees(d.actualPaise)}</td>
                    <td>{formatRupees(d.projectedPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activePayInv && (
        <form onSubmit={handleRecordPayment} style={{ marginTop: '1rem', padding: '1rem', border: '1px solid var(--color-border, #e5e7eb)', borderRadius: '8px' }}>
          <h4 style={{ margin: '0 0 0.5rem 0' }}>Record Payment for {activePayInv.invoice_number}</h4>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>Amount (₹)</label>
              <input type="number" step="0.01" className="form-input" value={payRupees} onChange={(e) => setPayRupees(e.target.value)} required />
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>Method</label>
              <select className="form-input" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label className="form-label" style={{ fontSize: '0.8rem' }}>Reference Note</label>
              <input type="text" className="form-input" value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="UTR / Note" />
            </div>
            <Button type="submit" size="sm" variant="primary">Save Payment</Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setActivePayInv(null)}>Cancel</Button>
          </div>
        </form>
      )}
    </Card>
  );
}
