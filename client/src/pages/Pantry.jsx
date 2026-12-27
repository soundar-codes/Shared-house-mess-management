import React, { useState, useEffect, useCallback } from 'react';
import PageHeader from '../components/PageHeader';
import Card from '../components/Card';
import Button from '../components/Button';
import Badge from '../components/Badge';
import { apiFetch } from '../services/apiClient';

export default function Pantry() {
  const [items, setItems] = useState([]);
  const [history, setHistory] = useState([]);
  const [itemName, setItemName] = useState('');
  const [unit, setUnit] = useState('kg');
  const [quantity, setQuantity] = useState('1');
  const [minThreshold, setMinThreshold] = useState('1');
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const loadPantry = useCallback(async () => {
    try {
      const [itemsRes, histRes] = await Promise.all([
        apiFetch('/api/v1/pantry'),
        apiFetch('/api/v1/pantry/history')
      ]);
      const [itemsData, histData] = await Promise.all([itemsRes.json(), histRes.json()]);
      setItems(itemsData.items || []);
      setHistory(histData.history || []);
    } catch (err) {
      setError(err.message || 'Failed to load grocery inventory');
    }
  }, []);

  useEffect(() => {
    loadPantry();
  }, [loadPantry]);

  const handleAddItem = async (e) => {
    e.preventDefault();
    setError('');
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/v1/pantry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName,
          unit,
          quantity: Number(quantity),
          minThreshold: Number(minThreshold)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to save item');
      setItemName('');
      setStatusMsg('Grocery item saved.');
      await loadPantry();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleQuickTx = async (pantryId, transactionType, delta) => {
    setError('');
    setStatusMsg('');
    try {
      const res = await apiFetch(`/api/v1/pantry/${pantryId}/transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transactionType, quantityDelta: delta })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || 'Failed to update stock');
      setStatusMsg(`Stock updated (${transactionType}).`);
      await loadPantry();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <PageHeader
        title="Grocery Inventory"
        description="Track pantry stock, minimum thresholds, low-stock alerts, and restock history."
      />

      {statusMsg && <div style={{ padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(16,185,129,0.12)', color: '#10b981' }}>{statusMsg}</div>}
      {error && <div style={{ padding: '0.75rem 1rem', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>{error}</div>}

      <Card>
        <h3 style={{ marginTop: 0 }}>Add / Update Grocery Item</h3>
        <form onSubmit={handleAddItem} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem' }}>
          <input type="text" placeholder="Item (e.g. Rice)" value={itemName} onChange={e => setItemName(e.target.value)} required style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="text" placeholder="Unit (kg, L, pcs)" value={unit} onChange={e => setUnit(e.target.value)} required style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="number" step="0.1" min="0" placeholder="Quantity" value={quantity} onChange={e => setQuantity(e.target.value)} required style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="number" step="0.1" min="0" placeholder="Min Threshold" value={minThreshold} onChange={e => setMinThreshold(e.target.value)} required style={{ padding: '0.55rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <Button type="submit" variant="primary">Save Item</Button>
        </form>
      </Card>

      <Card>
        <h3 style={{ marginTop: 0 }}>Current Stock ({items.length})</h3>
        {items.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)' }}>No grocery items added yet.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            {items.map(item => (
              <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
                <div>
                  <strong>{item.itemName}</strong>{' '}
                  <Badge variant={item.isLowStock ? 'danger' : 'success'}>
                    {item.quantity} {item.unit} {item.isLowStock ? '(Low Stock)' : ''}
                  </Badge>
                  <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                    Min threshold: {item.minThreshold} {item.unit}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <Button size="sm" variant="primary" onClick={() => handleQuickTx(item.id, 'PURCHASE', 1)}>+1 Purchased</Button>
                  <Button size="sm" variant="secondary" onClick={() => handleQuickTx(item.id, 'CONSUME', 1)}>-1 Consumed</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h3 style={{ marginTop: 0 }}>Restock & Consumption History</h3>
        {history.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)' }}>No stock movements recorded yet.</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.9rem' }}>
            {history.slice(0, 20).map(h => (
              <li key={h.id} style={{ marginBottom: '0.3rem' }}>
                <strong>{h.item_name}</strong>: {h.transaction_type} ({h.quantity_delta > 0 ? `+${h.quantity_delta}` : h.quantity_delta} {h.unit}) by {h.actor_name || 'Member'}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
