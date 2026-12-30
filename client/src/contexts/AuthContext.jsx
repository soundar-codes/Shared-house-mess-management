import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { apiFetch } from '../services/apiClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const authEpochRef = useRef(0);

  const checkAuth = useCallback(async () => {
    const myEpoch = ++authEpochRef.current;
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/v1/auth/me', {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache'
        }
      });

      if (myEpoch !== authEpochRef.current) {
        return null;
      }

      if (response.ok) {
        const data = await response.json();
        if (myEpoch !== authEpochRef.current) {
          return null;
        }
        const safeUser = {
          id: data.user.id,
          name: data.user.name,
          role: data.user.role,
          householdId: data.user.householdId
        };
        setUser(safeUser);
        setError(null);
        return safeUser;
      } else if (response.status === 401) {
        setUser(null);
        setError(null);
        return null;
      } else {
        setUser(null);
        setError('Authentication service error. Please try again.');
        return null;
      }
    } catch (err) {
      console.error('Network error during auth check:', err);
      if (myEpoch !== authEpochRef.current) {
        return null;
      }
      setUser(null);
      setError('Network error. Please check your connection and try again.');
      return null;
    } finally {
      if (myEpoch === authEpochRef.current) {
        setLoading(false);
      }
    }
  }, []);

  // eslint-disable-next-line react/set-state-in-effect
  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const loginUser = useCallback((userData) => {
    authEpochRef.current += 1;
    setLoading(false);
    setError(null);
    setUser({
      id: userData.id,
      name: userData.name,
      role: userData.role,
      householdId: userData.householdId
    });
  }, []);

  const logoutUser = useCallback(async () => {
    authEpochRef.current += 1;
    try {
      let pushEndpoint = null;
      if (typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window) {
        try {
          const reg = await navigator.serviceWorker.getRegistration('/sw.js');
          if (reg) {
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
              pushEndpoint = sub.endpoint;
            }
          }
        } catch {
          // Ignore service worker lookup errors during logout
        }
      }

      await apiFetch('/api/v1/auth/logout', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ pushEndpoint })
      });
    } catch (err) {
      console.error('Logout error:', err);
    } finally {
      setUser(null);
      setLoading(false);
    }
  }, []);

  const value = {
    user,
    loading,
    error,
    isAuthenticated: !!user,
    loginUser,
    logoutUser,
    checkAuth
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === null) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
