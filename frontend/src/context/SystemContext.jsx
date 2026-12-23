import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { useAuth } from './AuthContext';

const SystemContext = createContext();

export const useSystem = () => useContext(SystemContext);

export const SystemProvider = ({ children }) => {
  const { user } = useAuth();
  const [settings, setSettings] = useState({
    mci_mode: false
  });

  const fetchSettings = useCallback(async () => {
    if (!user) return;
    try {
      const res = await axios.get('/api/settings');
      setSettings(prev => {
        const next = res.data || { mci_mode: false };
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });
    } catch (error) {
      console.error('Failed to fetch system settings:', error);
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setSettings({ mci_mode: false });
      return;
    }
    fetchSettings();
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchSettings();
      }
    }, 120000); // Visibility-aware 2-minute fallback poll
    return () => clearInterval(interval);
  }, [user, fetchSettings]);

  const updateSetting = useCallback(async (key, value) => {
    try {
      await axios.post('/api/settings', { setting_key: key, setting_value: value });
      setSettings(prev => ({ ...prev, [key]: value }));
    } catch (error) {
      console.error('Failed to update setting:', error);
      throw error;
    }
  }, []);

  const contextValue = useMemo(() => ({
    settings,
    updateSetting,
    refreshSettings: fetchSettings
  }), [settings, updateSetting, fetchSettings]);

  return (
    <SystemContext.Provider value={contextValue}>
      {children}
    </SystemContext.Provider>
  );
};
