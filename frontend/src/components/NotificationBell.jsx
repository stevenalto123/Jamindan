import React, { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import { Bell } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';

const NotificationBell = () => {
  const { user } = useAuth();
  const { socket } = useSocket();
  const [notifications, setNotifications] = useState([]);
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const prevUnreadCount = useRef(0);
  const audioCtxRef = useRef(null);
  const ownsAudioCtxRef = useRef(false);
  const navigate = useNavigate();

  const fetchNotifications = useCallback(async () => {
    try {
      const res = await axios.get('/api/notifications');
      setNotifications(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Error fetching notifications', err);
    }
  }, []);

  useEffect(() => {
    fetchNotifications();
    // Socket.IO triggers live refresh; keep 30s visibility-aware fallback poll
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchNotifications();
      }
    }, 30000);
    const handleVisibility = () => {
      if (!document.hidden) fetchNotifications();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (ownsAudioCtxRef.current && audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        try { audioCtxRef.current.close(); } catch (e) {}
      }
    };
  }, [fetchNotifications]);

  useEffect(() => {
    if (!socket) return;
    let timer = null;
    const handleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fetchNotifications();
      }, 400);
    };
    socket.on('new-incident', handleRefresh);
    socket.on('sos-panic-alert', handleRefresh);
    socket.on('incident-status-updated', handleRefresh);
    socket.on('responder-dispatched', handleRefresh);
    socket.on('agency-handoff', handleRefresh);
    socket.on('new-broadcast', handleRefresh);
    socket.on('new-news', handleRefresh);
    return () => {
      if (timer) clearTimeout(timer);
      socket.off('new-incident', handleRefresh);
      socket.off('sos-panic-alert', handleRefresh);
      socket.off('incident-status-updated', handleRefresh);
      socket.off('responder-dispatched', handleRefresh);
      socket.off('agency-handoff', handleRefresh);
      socket.off('new-broadcast', handleRefresh);
      socket.off('new-news', handleRefresh);
    };
  }, [socket, fetchNotifications]);

  // Monitor notifications unread counts and sync Sidebar badge without duplicate polling
  useEffect(() => {
    const unreadNotifications = notifications.filter(n => !n.is_read);
    const unread = unreadNotifications.length;
    window.dispatchEvent(new CustomEvent('notifications-unread-sync', { detail: { unreadCount: unread } }));

    // Normal non-looping chime for regular notification additions
    if (unread > prevUnreadCount.current) {
      const freshNotifs = unreadNotifications.slice(0, unread - prevUnreadCount.current);
      const isEmergencyOrBroadcast = freshNotifs.some(n => 
        (n.reference_type && (n.reference_type.startsWith('broadcast') || n.reference_type === 'evacuation' || n.reference_type === 'news')) ||
        (n.title && (n.title.toLowerCase().includes('emergency') || n.title.toLowerCase().includes('broadcast') || n.title.toLowerCase().includes('evacuation') || n.title.toLowerCase().includes('alert') || n.title.toLowerCase().includes('advisory'))) || 
        (n.message && (n.message.toLowerCase().includes('sos') || n.message.toLowerCase().includes('evacuate') || n.message.toLowerCase().includes('siren')))
      );

      // Do NOT play chime if a mass broadcast siren is active or if this is an emergency/advisory alert
      if (window.isBroadcastActive || isEmergencyOrBroadcast) {
        prevUnreadCount.current = unread;
        return;
      }

      const isResponderOrAdmin = user && (user.role === 'Responder' || user.role === 'Admin');

      if (!isResponderOrAdmin) {
        try {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (AudioContextClass) {
            if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
              if (window.globalAudioCtx && window.globalAudioCtx.state !== 'closed') {
                audioCtxRef.current = window.globalAudioCtx;
                ownsAudioCtxRef.current = false;
              } else {
                audioCtxRef.current = new AudioContextClass();
                ownsAudioCtxRef.current = true;
              }
            }
            const ctx = audioCtxRef.current;
            if (ctx.state === 'suspended') {
              ctx.resume().catch(() => {});
            }
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.onended = () => {
              try { osc.disconnect(); gain.disconnect(); } catch (e) {}
            };
            
            osc.type = 'sine';
            osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
            osc.frequency.setValueAtTime(880.00, ctx.currentTime + 0.12); // A5
            
            gain.gain.setValueAtTime(0.08, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);
            
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.4);
          }
        } catch (e) {
          console.error(e);
        }

        if (navigator.vibrate) {
          navigator.vibrate([120, 80, 120]);
        }
      }
    }

    prevUnreadCount.current = unread;
  }, [notifications]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  const unreadCount = notifications.filter(n => !n.is_read).length;

  const handleMarkAsRead = async (id, refType, refId) => {
    try {
      await axios.put(`/api/notifications/${id}/read`);
      // Update local state
      setNotifications(prev =>
        prev.map(n => (n.id === id ? { ...n, is_read: 1 } : n))
      );
      setIsOpen(false);

      // Navigate based on reference
      if (refType === 'incident' && refId) {
        navigate(`/incidents/${refId}`);
      } else if (refType === 'news') {
        navigate('/news');
      } else if (refType === 'evacuation') {
        navigate('/evacuation');
      }
    } catch (err) {
      console.error('Error marking notification as read', err);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await axios.put('/api/notifications/read-all');
      setNotifications(prev => prev.map(n => ({ ...n, is_read: 1 })));
    } catch (err) {
      console.error('Error marking all as read', err);
    }
  };

  return (
    <div className="notif-bell-container" ref={dropdownRef}>
      <button className="notif-btn" onClick={() => setIsOpen(!isOpen)} title="Notifications">
        <Bell size={22} />
        {unreadCount > 0 && <span className="notif-badge">{unreadCount}</span>}
      </button>

      {isOpen && (
        <div className="notif-dropdown">
          <div className="notif-header">
            <span>Notifications</span>
            {unreadCount > 0 && (
              <button className="notif-clear-btn" onClick={handleMarkAllRead}>
                Mark all read
              </button>
            )}
          </div>
          <div className="notif-list">
            {notifications.length === 0 ? (
              <div className="notif-empty">No notifications yet.</div>
            ) : (
              notifications.map((notif) => (
                <div
                  key={notif.id}
                  className={"notif-item " + (!notif.is_read ? 'unread' : '')}
                  onClick={() => handleMarkAsRead(notif.id, notif.reference_type, notif.reference_id)}
                >
                  <div className="notif-item-title">{notif.title}</div>
                  <div className="notif-item-message">{notif.message}</div>
                  <div className="notif-item-time">
                    {new Date(notif.created_at).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
