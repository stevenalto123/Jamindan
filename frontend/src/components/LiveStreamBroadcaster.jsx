import React, { useEffect, useRef, useState } from 'react';
import { useSocket } from '../context/SocketContext';
import { Camera, Mic, MicOff, CameraOff, AlertTriangle, Download, CheckCircle } from 'lucide-react';

const getIceServers = () => {
  const servers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];
  const turnUrl = import.meta.env.VITE_TURN_URL;
  if (turnUrl) {
    const turnConfig = { urls: turnUrl.split(',').map(u => u.trim()).filter(Boolean) };
    if (import.meta.env.VITE_TURN_USERNAME) turnConfig.username = import.meta.env.VITE_TURN_USERNAME;
    if (import.meta.env.VITE_TURN_CREDENTIAL) turnConfig.credential = import.meta.env.VITE_TURN_CREDENTIAL;
    servers.push(turnConfig);
  }
  return servers;
};

const LiveStreamBroadcaster = ({ incidentId }) => {
  const { socket, joinIncidentRoom, leaveIncidentRoom } = useSocket();
  const videoRef = useRef(null);
  const peerConnectionsRef = useRef({}); // viewerId -> RTCPeerConnection
  const pendingCandidatesRef = useRef({}); // viewerId -> RTCIceCandidateInit[]
  const localStreamRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const recorderMimeTypeRef = useRef('video/webm');
  const roomJoinedRef = useRef(false);
  const mediaReadyRef = useRef(false);

  const [streamActive, setStreamActive] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [error, setError] = useState('');

  // Resident phone backup copy
  const [recordedBlob, setRecordedBlob] = useState(null);
  const [downloaded, setDownloaded] = useState(false);

  const getBestMimeType = () => {
    if (typeof MediaRecorder === 'undefined') return '';
    const types = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4;codecs=avc1,mp4a',
      'video/mp4'
    ];
    for (const t of types) {
      if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return '';
  };

  useEffect(() => {
    if (!incidentId || !socket) return;

    if (typeof window === 'undefined' || !('RTCPeerConnection' in window) || !navigator.mediaDevices?.getUserMedia) {
      setError('Live video streaming is not supported on this browser or device.');
      return;
    }

    let cancelled = false;
    roomJoinedRef.current = false;
    mediaReadyRef.current = false;
    let announcedSocketId = null;

    const configuration = { iceServers: getIceServers() };

    const announceBroadcasterReady = () => {
      if (cancelled) return;
      if (roomJoinedRef.current && mediaReadyRef.current && socket.connected && announcedSocketId !== socket.id) {
        announcedSocketId = socket.id;
        socket.emit('broadcaster-ready', { incidentId });
      }
    };

    const closePeerConnection = (viewerId) => {
      const existing = peerConnectionsRef.current[viewerId];
      if (existing) {
        try { existing.close(); } catch (e) {}
        delete peerConnectionsRef.current[viewerId];
      }
      delete pendingCandidatesRef.current[viewerId];
    };

    // Helper to create a fresh P2P connection for a specific viewer (closing any stale one first)
    const createPeerConnection = async (viewerId, stream) => {
      if (cancelled || !stream) return;
      closePeerConnection(viewerId);
      console.log('Creating new RTCPeerConnection for viewer:', viewerId);

      const pc = new RTCPeerConnection(configuration);
      peerConnectionsRef.current[viewerId] = pc;
      pendingCandidatesRef.current[viewerId] = [];

      // Add local tracks to this new connection
      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream);
      });

      // Send ICE candidates targeted to this viewer
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('ice-candidate', {
            incidentId,
            targetId: viewerId,
            candidate: event.candidate
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (peerConnectionsRef.current[viewerId] === pc) {
            closePeerConnection(viewerId);
          }
        }
      };

      // Create and send Offer to this specific Viewer
      try {
        const offer = await pc.createOffer();
        if (cancelled) return;
        await pc.setLocalDescription(offer);
        socket.emit('webrtc-offer', {
          incidentId,
          targetId: viewerId,
          offer
        });
      } catch (err) {
        console.error('Error creating offer for', viewerId, err);
      }
    };

    const handleRoomJoined = (data) => {
      if (data && data.incidentId && String(data.incidentId) !== String(incidentId)) return;
      roomJoinedRef.current = true;
      announceBroadcasterReady();
    };

    const handleViewerJoined = async (viewerId) => {
      if (cancelled || !viewerId || viewerId === socket.id || !localStreamRef.current) return;
      console.log('New viewer joined, initiating connection:', viewerId);
      await createPeerConnection(viewerId, localStreamRef.current);
    };

    const handleWebRtcAnswer = async (data) => {
      if (data.targetId && data.targetId !== socket.id) return;
      if (data.incidentId && String(data.incidentId) !== String(incidentId)) return;

      const pc = peerConnectionsRef.current[data.senderId];
      if (pc && data.answer) {
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
          const buffered = pendingCandidatesRef.current[data.senderId] || [];
          pendingCandidatesRef.current[data.senderId] = [];
          for (const candidate of buffered) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (iceErr) {
              console.warn('Error flushing buffered ICE candidate:', iceErr);
            }
          }
        } catch (err) {
          console.error('Error setting remote description:', err);
        }
      }
    };

    const handleIceCandidate = async (data) => {
      if (data.targetId && data.targetId !== socket.id) return;
      if (data.incidentId && String(data.incidentId) !== String(incidentId)) return;

      const pc = peerConnectionsRef.current[data.senderId];
      if (data.candidate) {
        if (pc && pc.remoteDescription) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
          } catch (err) {
            console.error('Error adding ice candidate:', err);
          }
        } else {
          if (!pendingCandidatesRef.current[data.senderId]) {
            pendingCandidatesRef.current[data.senderId] = [];
          }
          pendingCandidatesRef.current[data.senderId].push(data.candidate);
        }
      }
    };

    const handleSocketDisconnect = () => {
      roomJoinedRef.current = false;
      announcedSocketId = null;
    };

    const handleRoomError = (data) => {
      if (data && data.incidentId && String(data.incidentId) !== String(incidentId)) return;
      roomJoinedRef.current = false;
      if (!cancelled) {
        setError(data?.message || 'Unable to join live incident broadcast room.');
      }
    };

    socket.on('disconnect', handleSocketDisconnect);
    socket.on('room-joined', handleRoomJoined);
    socket.on('room-error', handleRoomError);
    socket.on('viewer-joined', handleViewerJoined);
    socket.on('webrtc-answer', handleWebRtcAnswer);
    socket.on('ice-candidate', handleIceCandidate);

    joinIncidentRoom(incidentId, (ack) => {
      if (cancelled) return;
      if (ack && ack.ok) {
        roomJoinedRef.current = true;
        announceBroadcasterReady();
      } else if (ack && ack.error) {
        roomJoinedRef.current = false;
        setError(ack.error);
      }
    });

    // Capture Local Media (with video-only fallback if mic permission fails) & initialize local backup recording
    const startMedia = async () => {
      try {
        let stream = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: true
          });
          setAudioEnabled(true);
        } catch (avErr) {
          console.warn('Camera+Mic request failed, retrying video-only fallback:', avErr);
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: false
          });
          setAudioEnabled(false);
        }

        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }

        localStreamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }

        setStreamActive(true);

        // Auto-record stream locally so resident can save a copy if desired
        try {
          const mimeType = getBestMimeType();
          const options = mimeType ? { mimeType } : undefined;
          const recorder = new MediaRecorder(stream, options);
          const actualMime = recorder.mimeType || mimeType || 'video/webm';
          recorderMimeTypeRef.current = actualMime;
          recordedChunksRef.current = [];

          const MAX_RECORD_BYTES = 55 * 1024 * 1024; // 55MB cap to prevent OOM & stay under 60MB upload limit
          let recordedBytes = 0;

          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              if (recordedBytes + e.data.size > MAX_RECORD_BYTES) {
                try { if (recorder.state === 'recording') recorder.stop(); } catch (stopErr) {}
                return;
              }
              recordedBytes += e.data.size;
              recordedChunksRef.current.push(e.data);
            }
          };

          recorder.onstop = () => {
            if (recordedChunksRef.current.length > 0) {
              const blob = new Blob(recordedChunksRef.current, { type: recorderMimeTypeRef.current });
              setRecordedBlob(blob);
            }
          };

          recorder.start(1000);
          mediaRecorderRef.current = recorder;
        } catch (recErr) {
          console.warn('Resident local MediaRecorder warning:', recErr);
        }

        mediaReadyRef.current = true;
        announceBroadcasterReady();
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to access camera/mic:', err);
          setError('Camera access denied or unavailable. Live streaming cannot start.');
        }
      }
    };

    startMedia();

    return () => {
      cancelled = true;
      roomJoinedRef.current = false;
      mediaReadyRef.current = false;

      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        try { mediaRecorderRef.current.stop(); } catch (e) {}
      }
      recordedChunksRef.current = [];

      socket.off('disconnect', handleSocketDisconnect);
      socket.off('room-joined', handleRoomJoined);
      socket.off('room-error', handleRoomError);
      socket.off('viewer-joined', handleViewerJoined);
      socket.off('webrtc-answer', handleWebRtcAnswer);
      socket.off('ice-candidate', handleIceCandidate);
      leaveIncidentRoom(incidentId);

      Object.values(peerConnectionsRef.current).forEach(pc => {
        try { pc.close(); } catch (e) {}
      });
      peerConnectionsRef.current = {};
      pendingCandidatesRef.current = {};

      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach(track => track.stop());
        localStreamRef.current = null;
      }
    };
  }, [incidentId, socket, joinIncidentRoom, leaveIncidentRoom]);

  const toggleAudio = () => {
    if (localStreamRef.current) {
      const audioTrack = localStreamRef.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setAudioEnabled(audioTrack.enabled);
      }
    }
  };

  const toggleVideo = () => {
    if (localStreamRef.current) {
      const videoTrack = localStreamRef.current.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        setVideoEnabled(videoTrack.enabled);
      }
    }
  };

  const triggerBlobDownload = (blob) => {
    const mime = blob.type || recorderMimeTypeRef.current || 'video/webm';
    const ext = mime.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Incident_${incidentId}_Camera_Backup.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setDownloaded(true);
  };

  const handleDownloadResidentCopy = async () => {
    const recorder = mediaRecorderRef.current;
    const isActivelyRecording = Boolean(recorder && recorder.state === 'recording');

    if (!isActivelyRecording && recordedBlob) {
      triggerBlobDownload(recordedBlob);
      return;
    }

    if (isActivelyRecording) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          recorder.removeEventListener('dataavailable', onFlush);
          resolve();
        };
        const onFlush = () => finish();
        recorder.addEventListener('dataavailable', onFlush);
        setTimeout(finish, 1500);
        try {
          recorder.requestData();
        } catch (e) {
          finish();
        }
      });
    }

    if (recordedChunksRef.current.length > 0) {
      const mimeType = recorderMimeTypeRef.current || getBestMimeType() || 'video/webm';
      const blob = new Blob(recordedChunksRef.current, { type: mimeType });
      if (!isActivelyRecording) {
        setRecordedBlob(blob);
      }
      triggerBlobDownload(blob);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', marginTop: '12px' }}>
      <div style={{ backgroundColor: '#000', borderRadius: '16px', overflow: 'hidden', position: 'relative', width: '100%', height: '300px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        {error ? (
          <div style={{ color: '#fff', padding: '20px', textAlign: 'center' }}>
            <AlertTriangle size={32} color="var(--danger-color)" style={{ marginBottom: '10px' }} />
            <p>{error}</p>
          </div>
        ) : (
          <>
            <video 
              ref={videoRef} 
              autoPlay 
              playsInline 
              muted // Mute local playback to avoid feedback loop
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
            
            <div style={{ position: 'absolute', top: '10px', left: '10px', backgroundColor: 'rgba(231, 76, 60, 0.9)', color: '#fff', padding: '4px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px', animation: 'pulse 2s infinite' }}>
              <div style={{ width: '8px', height: '8px', backgroundColor: '#fff', borderRadius: '50%' }}></div>
              LIVE BROADCAST
            </div>

            <div style={{ position: 'absolute', bottom: '20px', display: 'flex', gap: '15px' }}>
              <button 
                type="button"
                onClick={toggleAudio}
                style={{ width: '46px', height: '46px', borderRadius: '50%', backgroundColor: audioEnabled ? 'rgba(255,255,255,0.2)' : '#c0392b', color: '#fff', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(5px)', cursor: 'pointer' }}
                title={audioEnabled ? 'Mute Mic' : 'Unmute Mic'}
              >
                {audioEnabled ? <Mic size={20} /> : <MicOff size={20} />}
              </button>
              <button 
                type="button"
                onClick={toggleVideo}
                style={{ width: '46px', height: '46px', borderRadius: '50%', backgroundColor: videoEnabled ? 'rgba(255,255,255,0.2)' : '#c0392b', color: '#fff', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(5px)', cursor: 'pointer' }}
                title={videoEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
              >
                {videoEnabled ? <Camera size={20} /> : <CameraOff size={20} />}
              </button>
            </div>
          </>
        )}
      </div>

      {/* Resident Option to Save a Copy to Phone */}
      {streamActive && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '4px' }}>
          <button
            type="button"
            onClick={handleDownloadResidentCopy}
            className="btn btn-outline"
            style={{ 
              fontSize: '12px', 
              padding: '6px 12px', 
              height: 'auto', 
              display: 'inline-flex', 
              alignItems: 'center', 
              gap: '6px',
              borderRadius: '8px'
            }}
          >
            {downloaded ? <CheckCircle size={14} color="#10b981" /> : <Download size={14} />}
            {downloaded ? 'Downloaded to Phone' : '💾 Save copy to my phone'}
          </button>
        </div>
      )}
    </div>
  );
};

export default LiveStreamBroadcaster;
