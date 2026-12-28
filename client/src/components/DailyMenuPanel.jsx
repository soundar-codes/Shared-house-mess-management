import React, { useState, useEffect, useCallback } from 'react';
import Card from './Card';
import Button from './Button';
import Badge from './Badge';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../services/apiClient';

export default function DailyMenuPanel() {
  const { user } = useAuth();
  const [menus, setMenus] = useState([]);
  const [menuDate, setMenuDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [breakfast, setBreakfast] = useState('');
  const [lunch, setLunch] = useState('');
  const [dinner, setDinner] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const loadMenus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/menus');
      if (res.ok) {
        const data = await res.json();
        setMenus(data.menus || []);
      }
    } catch {
      // Ignore menu fetch errors
    }
  }, []);

  useEffect(() => {
    loadMenus();
  }, [loadMenus]);

  const handlePublishMenu = async (e) => {
    e.preventDefault();
    setStatusMsg('');
    try {
      const res = await apiFetch(`/api/v1/menus/${menuDate}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ breakfast, lunch, dinner, publish: true })
      });
      if (res.ok) {
        setStatusMsg(`Menu published for ${menuDate} and household notified.`);
        await loadMenus();
      }
    } catch {
      // Ignore
    }
  };

  return (
    <Card style={{ marginBottom: '1.25rem' }}>
      <h3 style={{ marginTop: 0 }}>Daily Mess Menu</h3>
      {menus.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>No daily menus published yet.</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
          {menus.slice(0, 3).map(m => (
            <div key={m.id} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--color-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                <strong>{String(m.menu_date).slice(0, 10)}</strong>
                <Badge variant={m.is_published ? 'success' : 'neutral'}>{m.is_published ? 'Published' : 'Draft'}</Badge>
              </div>
              <div style={{ fontSize: '0.85rem' }}>Breakfast: {m.breakfast || '—'}</div>
              <div style={{ fontSize: '0.85rem' }}>Lunch: {m.lunch || '—'}</div>
              <div style={{ fontSize: '0.85rem' }}>Dinner: {m.dinner || '—'}</div>
            </div>
          ))}
        </div>
      )}

      {user?.role === 'ADMIN' && (
        <form onSubmit={handlePublishMenu} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.6rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
          <input type="date" value={menuDate} onChange={e => setMenuDate(e.target.value)} required style={{ padding: '0.5rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="text" placeholder="Breakfast" value={breakfast} onChange={e => setBreakfast(e.target.value)} style={{ padding: '0.5rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="text" placeholder="Lunch" value={lunch} onChange={e => setLunch(e.target.value)} style={{ padding: '0.5rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <input type="text" placeholder="Dinner" value={dinner} onChange={e => setDinner(e.target.value)} style={{ padding: '0.5rem', borderRadius: '8px', border: '1px solid var(--color-border)' }} />
          <Button type="submit" variant="primary">Publish Menu</Button>
          {statusMsg && <div style={{ gridColumn: '1 / -1', color: '#10b981', fontSize: '0.85rem' }}>{statusMsg}</div>}
        </form>
      )}
    </Card>
  );
}
