import React, { useState, useEffect, useCallback } from 'react';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import { apiFetch, apiUrl } from '../services/apiClient';

function formatRupees(paise) {
  return `₹${(Number(paise || 0) / 100).toFixed(2)}`;
}

export default function Analytics() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch(`/api/v1/analytics?month=${encodeURIComponent(month)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || 'Failed to load analytics');
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const maxCat = Math.max(1, ...(data?.categoryBreakdown || []).map(c => c.amountPaise));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader
        title="Monthly Analytics & Reports"
        description="Real-time financial, food attendance, and grocery analytics backed by PostgreSQL."
      />

      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <label htmlFor="analytics-month" style={{ fontWeight: 600 }}>Month:</label>
            <input
              id="analytics-month"
              type="month"
              value={month}
              onChange={e => setMonth(e.target.value)}
              style={{ padding: '0.45rem 0.65rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}
            />
          </div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <a href={apiUrl(`/api/v1/analytics/export/pdf?month=${encodeURIComponent(month)}`)} target="_blank" rel="noreferrer">
              <Button variant="primary">Download PDF Report</Button>
            </a>
            <a href={apiUrl(`/api/v1/analytics/export/csv?month=${encodeURIComponent(month)}`)} target="_blank" rel="noreferrer">
              <Button variant="secondary">Download Excel (CSV)</Button>
            </a>
          </div>
        </div>
      </Card>

      {error && <div style={{ padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>{error}</div>}

      {loading || !data ? (
        <Card><p>Loading analytics...</p></Card>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
            <Card>
              <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>My Monthly Expenditure</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, marginTop: '0.25rem' }}>{formatRupees(data.individual.totalExpenditurePaise)}</div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>My Monthly Food Bill</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, marginTop: '0.25rem' }}>{formatRupees(data.individual.foodBillPaise)}</div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>Completed Payments</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, marginTop: '0.25rem', color: '#10b981' }}>{formatRupees(data.individual.totalPaidPaise)}</div>
            </Card>
            <Card>
              <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>Outstanding Balance</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700, marginTop: '0.25rem', color: '#ef4444' }}>{formatRupees(data.individual.outstandingPaise)}</div>
            </Card>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '1.25rem' }}>
            <Card>
              <h3 style={{ marginTop: 0 }}>Category-Wise Spending</h3>
              {data.categoryBreakdown.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)' }}>No shared expenses recorded for {data.month}.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {data.categoryBreakdown.map(c => (
                    <div key={c.category}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem', marginBottom: '0.25rem' }}>
                        <span>{c.category}</span>
                        <strong>{formatRupees(c.amountPaise)}</strong>
                      </div>
                      <div style={{ height: '8px', borderRadius: '4px', background: 'var(--color-border)', overflow: 'hidden' }}>
                        <div style={{ width: `${Math.round((c.amountPaise / maxCat) * 100)}%`, height: '100%', background: 'var(--color-primary)' }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card>
              <h3 style={{ marginTop: 0 }}>Food Attendance ({data.month})</h3>
              <p>Meals Required Days: <strong>{data.individual.foodAttendance.FOOD_REQUIRED || 0}</strong></p>
              <p>Meals Cancelled Days: <strong>{data.individual.foodAttendance.CANCELLED || 0}</strong></p>
              {data.householdSummary && (
                <div style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
                  <h4 style={{ margin: '0 0 0.5rem' }}>Household Expenditure (Admin)</h4>
                  <p style={{ margin: '0.2rem 0' }}>Food Bills Total: <strong>{formatRupees(data.householdSummary.foodTotalPaise)}</strong></p>
                  <p style={{ margin: '0.2rem 0' }}>Shared Expenses Total: <strong>{formatRupees(data.householdSummary.expenseTotalPaise)}</strong></p>
                  <p style={{ margin: '0.2rem 0' }}>Combined Total: <strong>{formatRupees(data.householdSummary.totalExpenditurePaise)}</strong></p>
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
