import React, { createContext, useContext, useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { createAuthSocket } from '../utils/socket';
import { useAuth } from './AuthContext';

const SocketContext = createContext(null);

export const SocketProvider = ({ children }) => {
  const { token } = useAuth();
  const [socket, setSocket] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const socketRef = useRef(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  // Reference-counted map of incidentId -> active consumer count so unmounting one
  // widget (e.g. LiveStreamViewer) does not kick sibling widgets (IncidentChat/TrackStatus)
  // out of the shared incident room.
  const roomRefCountsRef = useRef(new Map());
  // Pending ack callbacks queued if joinIncidentRoom is called before the socket finishes connecting
  const pendingAcksRef = useRef(new Map());

  useEffect(() => {
    if (!token) {
      roomRefCountsRef.current.clear();
      pendingAcksRef.current.clear();
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setSocket(null);
      setIsConnected(false);
      return;
    }

    const activeSocket = createAuthSocket({
      token,
      transports: ['websocket', 'polling']
    });
    socketRef.current = activeSocket;
    setSocket(activeSocket);

    const handleConnect = () => {
      setIsConnected(true);
      // Anonymous sockets are never permitted inside private incident rooms
      if (!token) return;
      // Automatically join / re-join all active incident rooms on initial connect & reconnect
      for (const [roomId, count] of roomRefCountsRef.current.entries()) {
        if (count > 0) {
          const callbacks = pendingAcksRef.current.get(roomId) || [];
          pendingAcksRef.current.delete(roomId);
          activeSocket.emit('join-incident-room', roomId, (ack) => {
            callbacks.forEach((cb) => {
              try { cb(ack); } catch (e) {}
            });
          });
        }
      }
    };

    const handleDisconnect = () => {
      setIsConnected(false);
    };

    activeSocket.on('connect', handleConnect);
    activeSocket.on('disconnect', handleDisconnect);

    if (activeSocket.connected) {
      handleConnect();
    }

    return () => {
      activeSocket.off('connect', handleConnect);
      activeSocket.off('disconnect', handleDisconnect);
      activeSocket.disconnect();
      if (socketRef.current === activeSocket) {
        socketRef.current = null;
      }
      setIsConnected(false);
    };
  }, [token]);

  const joinIncidentRoom = useCallback((incidentId, ackCallback) => {
    if (incidentId === undefined || incidentId === null || incidentId === '') return;
    const key = String(incidentId);
    const prev = roomRefCountsRef.current.get(key) || 0;
    roomRefCountsRef.current.set(key, prev + 1);

    const s = socketRef.current;
    if (s && s.connected && tokenRef.current) {
      if (typeof ackCallback === 'function') {
        s.emit('join-incident-room', key, ackCallback);
      } else {
        s.emit('join-incident-room', key);
      }
    } else if (typeof ackCallback === 'function') {
      const list = pendingAcksRef.current.get(key) || [];
      list.push(ackCallback);
      pendingAcksRef.current.set(key, list);
    }
  }, []);

  const leaveIncidentRoom = useCallback((incidentId) => {
    if (incidentId === undefined || incidentId === null || incidentId === '') return;
    const key = String(incidentId);
    const prev = roomRefCountsRef.current.get(key) || 0;
    if (prev <= 1) {
      roomRefCountsRef.current.delete(key);
      pendingAcksRef.current.delete(key);
      const s = socketRef.current;
      if (s && s.connected) {
        s.emit('leave-incident-room', key);
      }
    } else {
      roomRefCountsRef.current.set(key, prev - 1);
    }
  }, []);

  const value = useMemo(() => ({
    socket,
    isConnected,
    joinIncidentRoom,
    leaveIncidentRoom
  }), [socket, isConnected, joinIncidentRoom, leaveIncidentRoom]);

  return (
    <SocketContext.Provider value={value}>
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider');
  }
  return context;
};
