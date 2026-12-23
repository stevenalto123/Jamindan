import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { useSocket } from '../context/SocketContext';
import { copyTextSafe } from '../utils/clipboard';
import { useReactToPrint } from 'react-to-print';
import { useAuth, BACKEND_URL } from '../context/AuthContext';
import MapDisplay from '../components/MapDisplay';
import LiveStreamBroadcaster from '../components/LiveStreamBroadcaster';
import LiveStreamViewer from '../components/LiveStreamViewer';
import IncidentChat from '../components/IncidentChat';
import { 
  ArrowLeft, 
  MapPin, 
  User, 
  Phone, 
  Calendar,
  Send,
  Printer,
  Navigation,
  Activity,
  AlertTriangle,
  Video,
  Download,
  Copy,
  CheckCircle2,
  Users,
  Shield
} from 'lucide-react';
import { STATUSES } from './IncidentList';

const getSafeVideoUrl = (rawPath) => {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    return `${BACKEND_URL}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch (e) {
    return null;
  }
  return null;
};

const isCloudinaryVideoUrl = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase() === 'res.cloudinary.com' && parsed.pathname.includes('/video/upload/');
  } catch (e) {
    return false;
  }
};

const getPlayableVideoUrl = (rawPath) => {
  const url = getSafeVideoUrl(rawPath);
  if (!url) return null;
  if (isCloudinaryVideoUrl(url) && !url.includes('/video/upload/f_mp4')) {
    return url.replace('/video/upload/', '/video/upload/f_mp4,vc_h264,ac_aac/');
  }
  return url;
};

const getDownloadVideoUrl = (rawPath) => {
  const url = getSafeVideoUrl(rawPath);
  if (!url) return null;
  if (isCloudinaryVideoUrl(url) && !url.includes('/video/upload/fl_attachment')) {
    return url.replace('/video/upload/', '/video/upload/fl_attachment,f_mp4/');
  }
  return url;
};

const TrackStatus = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { socket, joinIncidentRoom, leaveIncidentRoom } = useSocket();
  
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const [incident, setIncident] = useState(null);
  const [history, setHistory] = useState([]);
  const [household, setHousehold] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  
  // Responder tracking state
  const [responderLat, setResponderLat] = useState(null);
  const [responderLng, setResponderLng] = useState(null);
  
  // Status edit states (for Admin / Responder)
  const [newStatus, setNewStatus] = useState('');
  const [comment, setComment] = useState('');
  const [responseNotes, setResponseNotes] = useState('');
  const [resourcesUsed, setResourcesUsed] = useState('');
  const [showActionFields, setShowActionFields] = useState(false);
  const [submittingStatus, setSubmittingStatus] = useState(false);

  // Live Stream State
  const [showLiveStream, setShowLiveStream] = useState(false);

  const isStaff = user?.role === 'Admin' || user?.role === 'Responder';

  const [respondersList, setRespondersList] = useState([]);
  const [selectedResponder, setSelectedResponder] = useState('');
  const [vehiclesList, setVehiclesList] = useState([]);
  const [selectedVehicle, setSelectedVehicle] = useState('');
  const [assigning, setAssigning] = useState(false);

  // Agency Coordination State
  const [leadAgency, setLeadAgency] = useState('MDRRMO');
  const [agencyNotes, setAgencyNotes] = useState('');
  const [savingAgency, setSavingAgency] = useState(false);

  const fetchVehicles = () => {
    if (user?.role === 'Admin') {
      axios.get('/api/vehicles')
        .then(res => setVehiclesList(Array.isArray(res.data) ? res.data : (res.data?.vehicles || [])))
        .catch(err => console.error(err));
    }
  };

  useEffect(() => {
    if (user?.role === 'Admin') {
      axios.get('/api/users?role=Responder&limit=100')
        .then(res => setRespondersList(res.data.users || []))
        .catch(err => console.error(err));
      fetchVehicles();
    }
  }, [user]);

  // Printing State (react-to-print v3 requires contentRef)
  const printRef = useRef(null);
  const reactToPrintFn = useReactToPrint({
    contentRef: printRef,
    documentTitle: `Jamindan_MDRRMO_Incident_Report_${incident?.code || id}`,
    onPrintError: () => window.print(),
  });
  const handlePrint = () => {
    if (printRef.current) {
      reactToPrintFn();
    } else {
      window.print();
    }
  };

  const fetchIncidentDetail = async () => {
    try {
      const res = await axios.get(`/api/incidents/${id}`);
      const inc = res.data.incident;
      setIncident(inc);
      setHistory(res.data.history);
      setHousehold(res.data.reporterHousehold || []);
      setLeadAgency(inc.lead_agency || 'MDRRMO');
      setAgencyNotes(inc.agency_notes || '');
      setResponseNotes(inc.response_notes || '');
      setResourcesUsed(inc.resources_used || '');
      // Wait to ensure the status isn't incorrectly mapped if it's an old one
      const oldStatus = inc.status;
      setNewStatus(STATUSES.includes(oldStatus) ? oldStatus : 'Acknowledged');

      // For Admin / Resident tabs, show the assigned responder's real live location from DB
      if (user?.role !== 'Responder' && inc.responder_lat && inc.responder_lng) {
        setResponderLat(parseFloat(inc.responder_lat));
        setResponderLng(parseFloat(inc.responder_lng));
      }
    } catch (err) {
      console.error(err);
      setError('Could not fetch incident report details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchIncidentDetail();
  }, [id]);

  // Listen for real-time status & video updates via shared authenticated SocketContext
  useEffect(() => {
    if (!id || !socket) return;

    const handleStatusUpdate = (data) => {
      if (String(data?.incidentId) === String(id) || String(data?.id) === String(id)) {
        fetchIncidentDetail();
        fetchVehicles();
      }
    };

    const handleVideoUpdate = (data) => {
      if (String(data?.incidentId) === String(id) || String(data?.id) === String(id)) {
        fetchIncidentDetail();
      }
    };

    joinIncidentRoom(id);
    socket.on('incident-status-updated', handleStatusUpdate);
    socket.on('incident-video-updated', handleVideoUpdate);

    return () => {
      socket.off('incident-status-updated', handleStatusUpdate);
      socket.off('incident-video-updated', handleVideoUpdate);
      leaveIncidentRoom(id);
    };
  }, [id, socket, joinIncidentRoom, leaveIncidentRoom]);

  // Track Responder's real live GPS location (works both inside and outside Jamindan)
  useEffect(() => {
    if (user?.role === 'Responder') {
      const getLoc = () => {
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              const realLat = pos.coords.latitude;
              const realLng = pos.coords.longitude;
              setResponderLat(realLat);
              setResponderLng(realLng);
              axios.put('/api/auth/location', { latitude: realLat, longitude: realLng }).catch(() => {});
            },
            (err) => console.warn("GPS location unavailable", err),
            { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
          );
        }
      };
      
      getLoc();
      const interval = setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) getLoc();
      }, 15000); // Visibility-aware 15s live tracking during active incident view
      return () => clearInterval(interval);
    } else if (user && id && incident?.responder_id && !['Resolved', 'False Alarm'].includes(incident?.status)) {
      // For Admin and Resident tabs: poll the assigned Responder's real location when dispatched
      const pollResponderLoc = () => {
        if (typeof document !== 'undefined' && document.hidden) return;
        axios.get(`/api/incidents/${id}/responder-location`)
          .then(res => {
            if (res.data?.lat && res.data?.lng) {
              setResponderLat(parseFloat(res.data.lat));
              setResponderLng(parseFloat(res.data.lng));
            }
          })
          .catch(() => {});
      };
      pollResponderLoc();
      const interval = setInterval(pollResponderLoc, 15000);
      return () => clearInterval(interval);
    }
  }, [user, id, incident?.responder_id, incident?.status]);

  const handleStatusUpdateSubmit = async (e) => {
    e.preventDefault();
    if (!newStatus) return;

    setSubmittingStatus(true);
    try {
      await axios.put(`/api/incidents/${id}/status`, {
        status: newStatus,
        comment: comment || `Status updated to ${newStatus}.`,
        response_notes: responseNotes,
        resources_used: resourcesUsed
      });
      setComment('');
      await fetchIncidentDetail();
      fetchVehicles();
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || 'Failed to update status.');
    } finally {
      setSubmittingStatus(false);
    }
  };

  const handleQuickStatus = async (targetStatus, autoComment) => {
    setSubmittingStatus(true);
    try {
      await axios.put(`/api/incidents/${id}/status`, {
        status: targetStatus,
        comment: autoComment || `Status updated to ${targetStatus} via Mobile Quick Action.`,
        response_notes: responseNotes,
        resources_used: resourcesUsed
      });
      await fetchIncidentDetail();
      fetchVehicles();
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || 'Failed to update status.');
    } finally {
      setSubmittingStatus(false);
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case 'Pending': return <span className="badge" style={{ backgroundColor: '#f59e0b', color: 'white' }}>Pending</span>;
      case 'Acknowledged': return <span className="badge" style={{ backgroundColor: '#3b82f6', color: 'white' }}>Acknowledged</span>;
      case 'Responding': return <span className="badge" style={{ backgroundColor: '#8b5cf6', color: 'white' }}>Responding</span>;
      case 'On Scene': return <span className="badge" style={{ backgroundColor: '#10b981', color: 'white' }}>On Scene</span>;
      case 'Resolved': return <span className="badge" style={{ backgroundColor: '#059669', color: 'white' }}>Resolved</span>;
      case 'False Alarm': return <span className="badge" style={{ backgroundColor: '#ef4444', color: 'white' }}>False Alarm</span>;
      default: return <span className="badge">{status}</span>;
    }
  };

  if (loading) {
    return <div className="content-body"><p>Loading details...</p></div>;
  }

  if (error || !incident) {
    return (
      <div className="content-body">
        <div className="alert alert-danger">{error || 'Incident report not found.'}</div>
        <Link to="/incidents" className="btn btn-secondary">
          <ArrowLeft size={16} /> Back
        </Link>
      </div>
    );
  }

  const handleAssignResponder = async (e) => {
    e.preventDefault();
    if (!selectedResponder) return;
    setAssigning(true);
    try {
      await axios.put(`/api/incidents/${id}/assign`, {
        responder_id: selectedResponder,
        vehicle_id: selectedVehicle || null
      });
      setSelectedResponder('');
      setSelectedVehicle('');
      alert('Responder successfully dispatched!');
      await fetchIncidentDetail();
      fetchVehicles();
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || 'Failed to assign responder.');
    } finally {
      setAssigning(false);
    }
  };

  const handleUpdateAgency = async (e) => {
    e.preventDefault();
    setSavingAgency(true);
    try {
      await axios.put(`/api/incidents/${id}/agency`, {
        lead_agency: leadAgency,
        agency_notes: agencyNotes
      });
      alert('Agency coordination updated successfully!');
      await fetchIncidentDetail();
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || 'Failed to update agency coordination.');
    } finally {
      setSavingAgency(false);
    }
  };

  // Parse structured details
  let parsedDetails = null;
  if (incident?.details) {
    try {
      parsedDetails = typeof incident.details === 'string' ? JSON.parse(incident.details) : incident.details;
    } catch (e) {
      console.warn("Failed to parse incident details");
    }
  }

  const getRecommendedResources = () => {
    if (!incident) return [];
    const resources = [];
    
    if (incident.type === 'Medical' || incident.type === 'Accident') {
      resources.push('Ambulance / Emergency Medical Vehicle');
      if (parsedDetails?.victims > 1) {
        resources.push(`${parsedDetails.victims}x Stretchers/Backboards`);
        resources.push('Mass Casualty Protocol (Additional Personnel)');
      } else {
        resources.push('1x Stretcher');
        resources.push('Standard Trauma/First-Aid Kit');
      }
      
      if (incident.type === 'Accident') {
        resources.push('Traffic Cones & High-Visibility Vests');
        if (parsedDetails?.road_obstruction === 'Yes') {
          resources.push('Traffic Enforcers for routing');
        }
      }
    }
    
    if (incident.type === 'Fire') {
      resources.push('Fire Truck(s)');
      resources.push('SCBA (Self-Contained Breathing Apparatus)');
      if (parsedDetails?.trapped_persons === 'Yes') {
        resources.push('Search and Rescue Equipment (Breaching tools)');
        resources.push('Ambulance on standby for casualties');
      }
    }
    
    if (incident.type === 'Flood') {
      resources.push('Rescue Boat / Rubber Boat');
      resources.push('Life Vests & Throw Bags');
      if (parsedDetails?.people_needing_rescue > 0) {
        resources.push('Evacuation Transport Vehicle (6x6 Truck)');
      }
    }
    
    if (resources.length === 0) {
      resources.push('Standard Patrol/Response Vehicle');
      resources.push('Radio / Communication Equipment');
    }
    return resources;
  };

  const copyLink = async () => {
    const ok = await copyTextSafe(window.location.href);
    alert(ok ? 'Link copied to clipboard!' : 'Unable to copy link automatically on this browser.');
  };

  // Status index for the stepper
  const statusFlow = ['Pending', 'Acknowledged', 'Responding', 'On Scene', 'Resolved'];
  const currentIndex = statusFlow.indexOf(incident.status);

  const formattedIncidentCode = incident?.code
    ? (String(incident.code).startsWith('#') ? incident.code : `#${incident.code}`)
    : '';

  // Check if we should show live stream to resident
  const canResidentSeeStream = incident.status !== 'Pending' && incident.status !== 'Resolved' && incident.status !== 'False Alarm';

  // Check if resolved or false alarm to show appropriate closure summary
  const isResolved = incident.status === 'Resolved';
  const isFalseAlarm = incident.status === 'False Alarm';
  const closureComment = isResolved
    ? [...(history || [])].reverse().find(h => h.status === 'Resolved')?.comment
    : (isFalseAlarm ? [...(history || [])].reverse().find(h => h.status === 'False Alarm')?.comment : null);

  const renderTopBar = () => (
    <div style={{ marginBottom: isMobile ? '12px' : '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }} className="no-print">
      <Link to="/incidents" className="btn btn-secondary" style={{ padding: isMobile ? '6px 12px' : '8px 16px', fontSize: isMobile ? '12px' : '13px', height: isMobile ? '32px' : '36px' }}>
        <ArrowLeft size={isMobile ? 14 : 16} /> {isMobile ? 'Back' : 'Back to list'}
      </Link>
      <div style={{ display: 'flex', gap: isMobile ? '6px' : '10px' }}>
        {user?.role !== 'Responder' && (
          <button onClick={copyLink} className="btn btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '4px' : '8px', padding: isMobile ? '6px 12px' : '8px 16px', fontSize: isMobile ? '12px' : '13px', height: isMobile ? '32px' : '36px' }}>
            <Copy size={isMobile ? 14 : 16} /> {isMobile ? 'Share' : 'Copy Link'}
          </button>
        )}
        {user?.role === 'Admin' && (
          <button type="button" onClick={handlePrint} className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '4px' : '8px', padding: isMobile ? '6px 12px' : '8px 16px', fontSize: isMobile ? '12px' : '13px', height: isMobile ? '32px' : '36px', cursor: 'pointer' }}>
            <Printer size={isMobile ? 14 : 16} /> {isMobile ? 'PDF' : 'Download Official PDF'}
          </button>
        )}
      </div>
    </div>
  );

  const renderStepper = () => {
    if (currentIndex < 0 || incident.status === 'False Alarm') return null;
    return (
      <div className="card no-print" style={{ marginBottom: isMobile ? '14px' : '20px', padding: isMobile ? '12px 6px' : '18px 10px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', position: 'relative' }}>
          <div style={{ 
            position: 'absolute', 
            top: isMobile ? '13px' : '16px', 
            left: isMobile ? '8%' : '10%', 
            right: isMobile ? '8%' : '10%', 
            height: isMobile ? '3px' : '4px', 
            backgroundColor: 'var(--border-color)', 
            zIndex: 1, 
            transform: 'translateY(-50%)' 
          }}>
            <div style={{ width: `${(currentIndex / (statusFlow.length - 1)) * 100}%`, height: '100%', backgroundColor: 'var(--primary-color)', transition: 'width 0.5s ease' }}></div>
          </div>
          {statusFlow.map((step, idx) => (
            <div key={step} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: isMobile ? '4px' : '8px', zIndex: 2, position: 'relative', width: '20%', minWidth: 0 }}>
              <div style={{ 
                width: isMobile ? '26px' : '32px', 
                height: isMobile ? '26px' : '32px', 
                borderRadius: '50%', 
                backgroundColor: idx <= currentIndex ? 'var(--primary-color)' : 'var(--card-bg)',
                border: `${isMobile ? '2px' : '3px'} solid ${idx <= currentIndex ? 'var(--primary-color)' : 'var(--border-color)'}`,
                color: idx <= currentIndex ? '#fff' : 'var(--text-muted)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 'bold', fontSize: isMobile ? '11px' : '14px', transition: 'all 0.3s'
              }}>
                {idx < currentIndex ? <CheckCircle2 size={isMobile ? 14 : 18} /> : (idx + 1)}
              </div>
              <div style={{ 
                fontSize: isMobile ? '9.5px' : '11px', 
                lineHeight: '1.15', 
                fontWeight: idx === currentIndex ? 'bold' : '500', 
                color: idx <= currentIndex ? 'var(--text-main)' : 'var(--text-muted)', 
                textAlign: 'center', 
                wordBreak: 'normal',
                letterSpacing: isMobile ? '-0.2px' : 'normal'
              }}>
                {step}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderClosureSummaries = () => (
    <>
      {/* Official Incident Closure Notice for False Alarm */}
      {isFalseAlarm && (
        <div className="card" style={{ marginBottom: isMobile ? '14px' : '20px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', padding: isMobile ? '14px' : '20px' }}>
          <h3 className="card-title" style={{ color: '#dc2626', display: 'flex', alignItems: 'center', gap: '8px', margin: '0 0 6px 0', fontSize: isMobile ? '14px' : '16px' }}>
            <AlertTriangle size={18} /> Official Incident Closure — False Alarm
          </h3>
          <p style={{ margin: '0 0 6px 0', fontSize: '13px', color: '#991b1b', lineHeight: 1.5 }}>
            This incident was investigated and officially closed as a <strong>False Alarm</strong>. No active emergency, fire, or safety hazard was present on the scene.
          </p>
          {closureComment && (
            <p style={{ margin: 0, fontSize: '12px', color: '#7f1d1d', lineHeight: 1.4 }}>
              <strong>Verification Details:</strong> {closureComment}
            </p>
          )}
        </div>
      )}

      {/* Closure Summary & Post-Incident Action Report (For genuine incidents only) */}
      {!isFalseAlarm && (isResolved || incident.response_notes || incident.resources_used) && (
        <div className="card" style={{ marginBottom: isMobile ? '14px' : '20px', backgroundColor: 'var(--primary-light)', border: '1px solid var(--border-color)', padding: isMobile ? '14px' : '20px' }}>
          <h3 className="card-title" style={{ color: 'var(--primary-color)', display: 'flex', alignItems: 'center', gap: '8px', fontSize: isMobile ? '14px' : '16px' }}>
            <CheckCircle2 size={18} /> {isResolved ? 'Official Closure & Post-Incident Action Report' : 'On-Scene Responder Action Log'}
          </h3>
          {closureComment && (
            <p style={{ margin: '0 0 6px 0', fontSize: '13px', color: 'var(--text-main)' }}>
              <strong>Closure Note:</strong> {closureComment}
            </p>
          )}
          {incident.response_notes && (
            <p style={{ margin: '0 0 6px 0', fontSize: '13px', color: 'var(--text-main)', lineHeight: 1.5 }}>
              <strong>Action Taken on Scene:</strong> {incident.response_notes}
            </p>
          )}
          {incident.resources_used && (
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-main)', lineHeight: 1.5 }}>
              <strong>Equipment & Resources Deployed:</strong> {incident.resources_used}
            </p>
          )}
        </div>
      )}
    </>
  );

  const renderIncidentHeaderAndDesc = () => (
    <div className="card" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
      {/* Header: Report ID */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid var(--border-color)', paddingBottom: '14px', marginBottom: '16px', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 200px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 'bold' }}>Report ID: {incident.code}</span>
            <span style={{ 
              padding: '2px 8px', 
              borderRadius: '6px', 
              fontSize: '11px', 
              fontWeight: '700', 
              backgroundColor: 'var(--primary-light)', 
              color: 'var(--primary-color)'
            }}>
              Lead: {incident.lead_agency || 'MDRRMO'}
            </span>
          </div>
          <h2 style={{ margin: '6px 0 4px 0', fontSize: isMobile ? '16px' : '18px', fontWeight: '700', wordBreak: 'break-word' }}>
            {incident.type} {incident.location_address ? `— ${incident.location_address}` : (incident.location_lat ? '— GPS Location' : `in Barangay ${incident.reporter_barangay}`)}
          </h2>
          <span style={{ fontSize: '12px', color: 'var(--text-light)', display: 'block' }}>
            {new Date(incident.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
        {getStatusBadge(incident.status)}
      </div>

      <div style={{ marginBottom: '14px' }}>
        <h4 style={{ fontSize: '12px', textTransform: 'uppercase', color: 'var(--text-light)', marginBottom: '4px', letterSpacing: '0.4px' }}>Incident Description</h4>
        <p style={{ fontSize: '14px', lineHeight: 1.6, color: 'var(--text-main)', margin: 0 }}>
          {incident.description}
        </p>
      </div>

      {parsedDetails && Object.keys(parsedDetails).length > 0 && (
        <div style={{ backgroundColor: 'var(--card-alt)', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--border-color)', marginBottom: '14px' }}>
          <h4 style={{ fontSize: '11px', textTransform: 'uppercase', color: 'var(--text-light)', marginBottom: '8px', letterSpacing: '0.4px' }}>Structured Incident Data</h4>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: '8px' }}>
            {Object.entries(parsedDetails).map(([key, value]) => (
              <div key={key}>
                <div style={{ fontSize: '11px', color: 'var(--text-light)', textTransform: 'capitalize' }}>{key.replace(/_/g, ' ')}</div>
                <div style={{ fontSize: '13px', fontWeight: '700', color: 'var(--text-main)', wordBreak: 'break-word' }}>{value || 'N/A'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {incident.photo_path && (
        <div style={{ marginTop: '14px' }}>
          <img 
            src={incident.photo_path?.startsWith('http') ? incident.photo_path : `https://jamindan-sg.onrender.com${incident.photo_path}`} 
            alt="Evidence" 
            style={{ width: '100%', maxHeight: isMobile ? '240px' : '280px', objectFit: 'cover', borderRadius: '8px', border: '1px solid var(--border-color)' }} 
          />
        </div>
      )}

      {incident.video_path && (() => {
        const playableVideoUrl = getPlayableVideoUrl(incident.video_path);
        const downloadVideoUrl = getDownloadVideoUrl(incident.video_path);
        if (!playableVideoUrl) return null;
        return (
          <div className="no-print" style={{ marginTop: '14px' }}>
            <h4 style={{ fontSize: '12px', textTransform: 'uppercase', color: 'var(--text-light)', marginBottom: '6px', letterSpacing: '0.4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Video size={14} color="var(--primary-color)" /> Official Video Evidence
            </h4>
            <video 
              controls 
              playsInline
              preload="metadata"
              src={playableVideoUrl} 
              style={{ width: '100%', maxHeight: isMobile ? '260px' : '320px', backgroundColor: '#000', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'block' }} 
            />
            <div style={{ marginTop: '6px', display: 'flex', justifyContent: 'flex-end' }}>
              <a 
                href={downloadVideoUrl || playableVideoUrl}
                download={`Incident_${incident.code}_Evidence.mp4`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-outline"
                style={{ fontSize: '11px', padding: '4px 8px', height: 'auto', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <Download size={12} /> Download Video Evidence
              </a>
            </div>
          </div>
        );
      })()}
    </div>
  );

  const renderMapCard = () => (
    <div className="card no-print" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: isMobile ? 'flex-start' : 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ flex: '1 1 200px' }}>
          <h3 className="card-title" style={{ margin: 0, fontSize: isMobile ? '14px' : '15px' }}>Incident Location</h3>
          <p style={{ fontSize: '12px', color: 'var(--text-light)', margin: '2px 0 0 0', wordBreak: 'break-word' }}>
            📍 {incident.location_address ? incident.location_address : (incident.location_lat ? 'Current GPS Location' : `Barangay ${incident.reporter_barangay}`)}
          </p>
        </div>
        {isStaff && incident.location_lat && incident.location_lng && (
          <a 
            href={`https://www.google.com/maps/dir/?api=1${responderLat && responderLng ? `&origin=${responderLat},${responderLng}` : ''}&destination=${incident.location_lat},${incident.location_lng}&travelmode=driving&dir_action=navigate`}
            target="_blank" 
            rel="noopener noreferrer"
            className="btn btn-primary no-print"
            style={{ 
              padding: isMobile ? '8px 12px' : '6px 12px', 
              fontSize: isMobile ? '12px' : '12px', 
              height: isMobile ? '36px' : '32px',
              width: isMobile ? '100%' : 'auto',
              justifyContent: 'center',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxSizing: 'border-box'
            }}
          >
            <Navigation size={14} /> Navigate to Scene (Google Maps)
          </a>
        )}
      </div>
      <MapDisplay 
        lat={incident.location_lat} 
        lng={incident.location_lng} 
        responderLat={responderLat}
        responderLng={responderLng}
        onResponderMove={user?.role === 'Responder' ? (newLat, newLng) => {
          setResponderLat(newLat);
          setResponderLng(newLng);
          axios.put('/api/auth/location', { latitude: newLat, longitude: newLng }).catch(() => {});
        } : null}
      />
    </div>
  );

  const renderResponderQuickActions = () => {
    if (user?.role !== 'Responder' || !['Acknowledged', 'Responding', 'On Scene'].includes(incident.status)) {
      return null;
    }

    return (
      <div className="card no-print" style={{ 
        padding: '12px 14px', 
        backgroundColor: incident.status === 'On Scene' ? '#f0fdf4' : incident.status === 'Responding' ? '#ecfdf5' : '#f5f3ff', 
        border: `1.5px solid ${incident.status === 'On Scene' ? '#059669' : incident.status === 'Responding' ? '#10b981' : '#8b5cf6'}`, 
        borderRadius: '12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        marginBottom: 0
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ 
            fontSize: '12px', 
            fontWeight: '800', 
            color: incident.status === 'On Scene' ? '#065f46' : incident.status === 'Responding' ? '#047857' : '#6d28d9', 
            display: 'flex', 
            alignItems: 'center', 
            gap: '6px' 
          }}>
            <Activity size={16} /> 1-Tap Responder Quick Action
          </span>
          <span style={{ 
            fontSize: '11px', 
            color: incident.status === 'On Scene' ? '#059669' : incident.status === 'Responding' ? '#059669' : '#7c3aed', 
            fontWeight: '700' 
          }}>
            Status: {incident.status}
          </span>
        </div>

        {incident.status === 'Acknowledged' && (
          <button 
            type="button"
            disabled={submittingStatus}
            onClick={() => handleQuickStatus('Responding', 'Responder is en route to scene.')}
            className="btn btn-primary btn-full"
            style={{ height: '40px', fontSize: '13px', fontWeight: '700', backgroundColor: '#8b5cf6', borderColor: '#7c3aed' }}
          >
            {submittingStatus ? 'Updating...' : '🚀 Tap to Start Responding (En Route)'}
          </button>
        )}

        {incident.status === 'Responding' && (
          <button 
            type="button"
            disabled={submittingStatus}
            onClick={() => handleQuickStatus('On Scene', 'Responder arrived at scene.')}
            className="btn btn-primary btn-full"
            style={{ height: '40px', fontSize: '13px', fontWeight: '700', backgroundColor: '#10b981', borderColor: '#059669' }}
          >
            {submittingStatus ? 'Updating...' : '📍 Tap to Mark Arrived On Scene'}
          </button>
        )}

        {incident.status === 'On Scene' && (
          <button 
            type="button"
            disabled={submittingStatus}
            onClick={() => handleQuickStatus('Resolved', 'Emergency operations completed and scene cleared.')}
            className="btn btn-primary btn-full"
            style={{ height: '40px', fontSize: '13px', fontWeight: '700', backgroundColor: '#059669', borderColor: '#047857' }}
          >
            {submittingStatus ? 'Updating...' : '✅ Tap to Mark Incident Resolved'}
          </button>
        )}
      </div>
    );
  };

  const renderLiveStreamCard = () => (
    <>
      {user?.role === 'Resident' && canResidentSeeStream && (
        <div className="card no-print" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
          <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--primary-color)', fontSize: isMobile ? '14px' : '15px' }}>
            <Video size={18} /> Live Incident Broadcast Active
          </h3>
          <p style={{ fontSize: '12px', color: 'var(--text-light)', marginBottom: '12px' }}>
            Your camera is securely streaming live video to the Command Center to assist responders.
          </p>
          <LiveStreamBroadcaster incidentId={id} />
        </div>
      )}

      {isStaff && canResidentSeeStream && (
        <div className="card no-print" style={{ backgroundColor: showLiveStream ? '#000' : 'var(--card-bg)', marginBottom: 0, padding: showLiveStream ? (isMobile ? '12px' : '16px') : '12px' }}>
          {!showLiveStream ? (
            <button 
              onClick={() => setShowLiveStream(true)}
              className="btn btn-primary btn-full"
              style={{ height: '38px', fontSize: '13px' }}
            >
              <Video size={16} /> View Live Scene Feed
            </button>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h3 className="card-title" style={{ color: '#fff', margin: 0, display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px' }}>
                  <Video size={16} /> Resident Live Feed
                </h3>
                <button onClick={() => setShowLiveStream(false)} style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', fontSize: '12px', opacity: 0.7 }}>Close</button>
              </div>
              <LiveStreamViewer incidentId={id} />
            </>
          )}
        </div>
      )}
    </>
  );

  const renderDispatchCard = () => {
    if (user?.role !== 'Admin') return null;
    return (
      <div className="card no-print" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
        <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: isMobile ? '14px' : '15px' }}>
          <Navigation size={16} color="var(--primary-color)" /> Dispatch Responder & Vehicle
        </h3>
        
        {incident.responder_id && (
          <div style={{ padding: '10px 12px', backgroundColor: 'var(--card-alt)', borderRadius: '8px', border: '1px solid var(--border-color)', marginBottom: '12px', fontSize: '12px' }}>
            <div style={{ color: 'var(--text-main)' }}>
              <strong>Primary Assigned:</strong> {incident.responder_name || 'Responder'} ({incident.responder_phone || 'No Phone'})
            </div>
            {incident.vehicle_name && (
              <div style={{ marginTop: '4px', color: 'var(--text-main)' }}>
                <strong>Assigned Vehicle:</strong> {incident.vehicle_name} ({incident.vehicle_type} • {incident.vehicle_agency})
              </div>
            )}
            {incident.agency_notes && incident.agency_notes.includes('[Backup Dispatched:') && (
              <div style={{ marginTop: '4px', color: 'var(--primary-color)', fontWeight: '600' }}>
                {incident.agency_notes.split('|').filter(n => n.includes('[Backup Dispatched:')).join(' • ')}
              </div>
            )}
          </div>
        )}

        {(incident.status === 'Resolved' || incident.status === 'False Alarm') ? (
          !incident.responder_id && (
            <div style={{ padding: '10px 12px', backgroundColor: 'var(--card-alt)', borderRadius: '8px', border: '1px solid var(--border-color)', fontSize: '12px', color: 'var(--text-muted)' }}>
              Dispatch is disabled because this incident is closed ({incident.status}).
            </div>
          )
        ) : (
          <form onSubmit={handleAssignResponder}>
            <div className="form-group" style={{ marginBottom: '10px' }}>
              <label className="form-label" htmlFor="responderSelect" style={{ fontSize: '12px' }}>
                {incident.responder_id ? 'Additional / Backup Responder' : 'Select Responder (By Agency)'}
              </label>
              <select
                id="responderSelect"
                className="form-select"
                style={{ height: '36px', fontSize: '13px', width: '100%' }}
                value={selectedResponder}
                onChange={(e) => setSelectedResponder(e.target.value)}
                required
              >
                <option value="">-- Choose Responder by Agency --</option>
                {respondersList.filter(r => r.agency_type === 'BFP').length > 0 && (
                  <optgroup label="Bureau of Fire Protection (BFP)">
                    {respondersList.filter(r => r.agency_type === 'BFP').map(r => (
                      <option key={r.id} value={r.id} disabled={r.is_active === 0}>
                        {r.full_name} (BFP) — {r.is_active === 0 ? 'Inactive' : (r.is_on_duty === 1 ? 'On Duty' : 'Off Duty')}
                      </option>
                    ))}
                  </optgroup>
                )}
                {respondersList.filter(r => r.agency_type === 'RHU').length > 0 && (
                  <optgroup label="Rural Health Unit / Medical (RHU)">
                    {respondersList.filter(r => r.agency_type === 'RHU').map(r => (
                      <option key={r.id} value={r.id} disabled={r.is_active === 0}>
                        {r.full_name} (RHU) — {r.is_active === 0 ? 'Inactive' : (r.is_on_duty === 1 ? 'On Duty' : 'Off Duty')}
                      </option>
                    ))}
                  </optgroup>
                )}
                {respondersList.filter(r => !['BFP', 'RHU'].includes(r.agency_type)).length > 0 && (
                  <optgroup label="Jamindan Response Unit (MDRRMO)">
                    {respondersList.filter(r => !['BFP', 'RHU'].includes(r.agency_type)).map(r => (
                      <option key={r.id} value={r.id} disabled={r.is_active === 0}>
                        {r.full_name} ({r.agency_type || 'MDRRMO'}) — {r.is_active === 0 ? 'Inactive' : (r.is_on_duty === 1 ? 'On Duty' : 'Off Duty')}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            <div className="form-group" style={{ marginBottom: '12px' }}>
              <label className="form-label" htmlFor="vehicleSelect" style={{ fontSize: '12px' }}>
                Emergency Vehicle (Optional — Auto-Syncs Fleet)
              </label>
              <select
                id="vehicleSelect"
                className="form-select"
                style={{ height: '36px', fontSize: '13px', width: '100%' }}
                value={selectedVehicle}
                onChange={(e) => setSelectedVehicle(e.target.value)}
              >
                <option value="">-- No Vehicle / Personnel Only --</option>
                {vehiclesList.map(v => (
                  <option key={v.id} value={v.id} disabled={v.status === 'Maintenance' || v.status === 'Dispatched'}>
                    [{v.agency}] {v.name} ({v.type}) — {v.status}
                  </option>
                ))}
              </select>
            </div>

            <button type="submit" className="btn btn-primary btn-full" disabled={assigning || !selectedResponder} style={{ height: '36px', fontSize: '13px' }}>
              {assigning
                ? 'Dispatching...'
                : incident.responder_id
                  ? 'Dispatch Additional / Backup Unit'
                  : 'Dispatch Responder'}
            </button>
          </form>
        )}
      </div>
    );
  };

  const renderAgencyCoordination = () => (
    <div className="card" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
        <h4 style={{ fontSize: isMobile ? '13px' : '14px', textTransform: 'uppercase', color: 'var(--text-main)', margin: 0, fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Shield size={15} color="var(--primary-color)" /> Inter-Agency Operational Coordination
        </h4>
        <span style={{ fontSize: '11px', fontWeight: '700', color: 'var(--primary-color)', backgroundColor: 'var(--primary-light)', padding: '2px 8px', borderRadius: '6px' }}>
          {incident.lead_agency || 'MDRRMO'} Lead
        </span>
      </div>
      {incident.responder_id && (
        <p style={{ fontSize: '12px', color: 'var(--text-main)', margin: '0 0 4px 0', fontWeight: '600' }}>
          Primary Responder: <strong>{incident.responder_name || 'Responder'}</strong> {incident.responder_phone ? `(${incident.responder_phone})` : ''}
        </p>
      )}
      {incident.vehicle_name && (
        <p style={{ fontSize: '12px', color: 'var(--text-main)', margin: '0 0 4px 0', fontWeight: '600' }}>
          Assigned Vehicle: <strong>{incident.vehicle_name}</strong> ({incident.vehicle_type} • {incident.vehicle_agency})
        </p>
      )}
      <p style={{ fontSize: '12px', color: incident.agency_notes ? 'var(--text-main)' : 'var(--text-muted)', margin: '0 0 10px 0', lineHeight: '1.5' }}>
        {incident.agency_notes ? incident.agency_notes : 'No specific inter-agency handoff notes recorded yet.'}
      </p>

      {isStaff && (
        <form onSubmit={handleUpdateAgency} className="no-print" style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 2fr', gap: '8px' }}>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '600', color: 'var(--text-light)', display: 'block', marginBottom: '4px' }}>Lead Agency</label>
              <select 
                value={leadAgency} 
                onChange={e => setLeadAgency(e.target.value)}
                className="form-select"
                style={{ height: '34px', fontSize: '12px', padding: '0 8px', width: '100%' }}
              >
                <option value="MDRRMO">MDRRMO (Rescue)</option>
                <option value="BFP">BFP (Fire)</option>
                <option value="RHU">RHU (Medical)</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '11px', fontWeight: '600', color: 'var(--text-light)', display: 'block', marginBottom: '4px' }}>Agency Handoff Notes</label>
              <input 
                type="text" 
                value={agencyNotes} 
                onChange={e => setAgencyNotes(e.target.value)}
                placeholder="e.g. Requesting RHU ambulance..."
                className="form-input"
                style={{ height: '34px', fontSize: '12px', width: '100%' }}
              />
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '2px' }}>
            {/* Compact PNP Quick Actions */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', width: isMobile ? '100%' : 'auto' }}>
              <a 
                href="tel:09086415589" 
                className="btn btn-secondary" 
                style={{ padding: '4px 10px', height: '28px', fontSize: '11px', textDecoration: 'none', flex: isMobile ? '1 1 auto' : 'initial', justifyContent: 'center' }}
              >
                <Phone size={12} /> Call PNP
              </a>
              <button
                type="button"
                onClick={async () => {
                  const alertMsg = `[MDRRMO EMERGENCY ALERT] Incident ${formattedIncidentCode} (${incident.type}) at ${incident.location_address || (incident.reporter_barangay ? `Brgy. ${incident.reporter_barangay}` : 'Jamindan')}. Details: ${incident.description}. Requesting PNP assistance / scene control.`;
                  const ok = await copyTextSafe(alertMsg);
                  alert(ok ? 'Copied PNP SMS dispatch text to clipboard!' : 'Unable to copy automatically on this browser.');
                }}
                className="btn btn-secondary"
                style={{ padding: '4px 10px', height: '28px', fontSize: '11px', flex: isMobile ? '1 1 auto' : 'initial' }}
              >
                <Copy size={12} /> Copy SMS
              </button>
              <button
                type="button"
                onClick={() => {
                  const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                  const pnpEntry = `[PNP Referral] MDRRMO notified Jamindan PNP Station (0908-641-5589) at ${timeStr}.`;
                  setAgencyNotes(prev => prev ? `${prev} | ${pnpEntry}` : pnpEntry);
                }}
                className="btn btn-secondary"
                style={{ padding: '4px 10px', height: '28px', fontSize: '11px', flex: isMobile ? '1 1 auto' : 'initial' }}
              >
                + Log Referral
              </button>
            </div>

            <button type="submit" disabled={savingAgency} className="btn btn-primary" style={{ height: '30px', fontSize: '12px', padding: '0 14px', fontWeight: '600', width: isMobile ? '100%' : 'auto', justifyContent: 'center' }}>
              {savingAgency ? 'Saving...' : 'Save Coordination'}
            </button>
          </div>
        </form>
      )}
    </div>
  );

  const renderTimeline = () => (
    <div className="card" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
      <h3 className="card-title" style={{ fontSize: isMobile ? '14px' : '15px', marginBottom: '12px' }}>Status Timeline</h3>
      
      <div className="track-timeline">
        {(history || []).map((log, index) => {
          const isActive = log.status === incident.status && index === history.length - 1;
          return (
            <div key={log.id} className={`track-timeline-item ${isActive ? 'active' : ''}`}>
              <div className="track-timeline-node"></div>
              <div className="track-timeline-content">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="track-timeline-title">{log.status}</span>
                  <span className="track-timeline-time" style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '12px', fontWeight: 'bold' }}>
                      {new Date(log.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                      {new Date(log.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  </span>
                </div>
                <p className="track-timeline-desc" style={{ marginTop: '4px' }}>{log.comment}</p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderReporterProfile = () => {
    if (!isStaff) return null;
    return (
      <div className="card" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
        <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: isMobile ? '14px' : '15px' }}>
          <User size={17} color="var(--primary-color)" /> Reporter & Medical Profile
        </h3>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', fontSize: '13px', marginTop: '12px', paddingBottom: '12px', borderBottom: '1px solid var(--border-color)' }}>
          <div>
            <span style={{ fontSize: '11px', color: 'var(--text-light)', display: 'block' }}>Reporter Name</span>
            <strong style={{ color: 'var(--text-main)', wordBreak: 'break-word' }}>{incident.reporter_name}</strong>
          </div>
          <div>
            <span style={{ fontSize: '11px', color: 'var(--text-light)', display: 'block' }}>Contact Number</span>
            <strong style={{ color: 'var(--text-main)' }}>{incident.reporter_phone}</strong>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3, 1fr)' : 'repeat(auto-fit, minmax(130px, 1fr))', gap: isMobile ? '6px' : '10px', marginTop: '12px' }}>
          <div style={{ backgroundColor: 'var(--card-alt)', padding: isMobile ? '8px' : '10px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-light)' }}>Blood Type</div>
            <div style={{ fontSize: isMobile ? '13px' : '15px', fontWeight: '700', color: 'var(--text-main)', marginTop: '2px' }}>{incident.reporter_blood_type || 'Unknown'}</div>
          </div>
          <div style={{ backgroundColor: 'var(--card-alt)', padding: isMobile ? '8px' : '10px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-light)' }}>Allergies</div>
            <div style={{ fontSize: isMobile ? '12px' : '13px', fontWeight: '600', color: 'var(--text-main)', marginTop: '2px', wordBreak: 'break-word' }}>{incident.reporter_allergies || 'None'}</div>
          </div>
          <div style={{ backgroundColor: 'var(--card-alt)', padding: isMobile ? '8px' : '10px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '10px', color: 'var(--text-light)' }}>Conditions</div>
            <div style={{ fontSize: isMobile ? '12px' : '13px', fontWeight: '600', color: 'var(--text-main)', marginTop: '2px', wordBreak: 'break-word' }}>{incident.reporter_medical_conditions || 'None'}</div>
          </div>
        </div>

        {(incident.reporter_emergency_contact_name || incident.reporter_emergency_contact_phone) && (
          <div style={{ marginTop: '10px', fontSize: '12px', color: 'var(--text-light)' }}>
            Emergency Contact: <strong style={{ color: 'var(--text-main)' }}>{incident.reporter_emergency_contact_name} {incident.reporter_emergency_contact_phone ? `(${incident.reporter_emergency_contact_phone})` : ''}</strong>
          </div>
        )}

        {household && household.length > 0 && (
          <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '12px', fontWeight: '700', color: 'var(--text-main)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Users size={14} color="var(--primary-color)" /> Household Members ({household.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {household.map(member => (
                <div key={member.id} style={{ backgroundColor: 'var(--card-alt)', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border-color)', fontSize: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '4px' }}>
                  <strong>{member.full_name}</strong>
                  <span style={{ color: 'var(--text-light)' }}>{member.age} yrs • {member.gender}{member.medical_notes ? ` • ${member.medical_notes}` : ''}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderStatusUpdateForm = () => {
    if (!isStaff) return null;
    return (
      <div className="card no-print" style={{ marginBottom: 0, padding: isMobile ? '14px' : '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h3 className="card-title" style={{ margin: 0, fontSize: isMobile ? '14px' : '15px' }}>Update Status</h3>
          <button
            type="button"
            onClick={() => setShowActionFields(prev => !prev)}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--primary-color)',
              fontSize: '12px',
              fontWeight: '600',
              cursor: 'pointer'
            }}
          >
            {showActionFields || newStatus === 'Resolved' || newStatus === 'On Scene'
              ? 'Hide Action Fields'
              : '+ Add Action / Equipment'}
          </button>
        </div>

        <form onSubmit={handleStatusUpdateSubmit}>
          <div className="form-group" style={{ marginBottom: '10px' }}>
            <label className="form-label" htmlFor="newStatus" style={{ fontSize: '12px' }}>New Status</label>
            <select
              id="newStatus"
              className="form-select"
              style={{ height: '36px', fontSize: '13px', width: '100%' }}
              value={newStatus}
              onChange={(e) => setNewStatus(e.target.value)}
              required
            >
              {STATUSES.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <div className="form-group" style={{ marginBottom: '10px' }}>
            <label className="form-label" htmlFor="comment" style={{ fontSize: '12px' }}>Timeline Comment</label>
            <textarea
              id="comment"
              className="form-textarea"
              style={{ minHeight: '50px', fontSize: '13px', width: '100%' }}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Provide brief status update details..."
            />
          </div>

          {(showActionFields || newStatus === 'Resolved' || newStatus === 'On Scene') && (
            <div style={{ padding: '12px', backgroundColor: 'var(--card-alt)', borderRadius: '8px', border: '1px solid var(--border-color)', marginBottom: '12px' }}>
              <div className="form-group" style={{ marginBottom: '10px' }}>
                <label className="form-label" htmlFor="responseNotes" style={{ fontSize: '12px' }}>
                  Action Taken / Resolution Summary (Included in PDF)
                </label>
                <textarea
                  id="responseNotes"
                  className="form-textarea"
                  style={{ minHeight: '50px', fontSize: '12px', width: '100%' }}
                  value={responseNotes}
                  onChange={(e) => setResponseNotes(e.target.value)}
                  placeholder="e.g. Administered first aid; transported patient to hospital..."
                />
              </div>

              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="resourcesUsed" style={{ fontSize: '12px' }}>
                  Equipment & Resources Deployed
                </label>
                <input
                  id="resourcesUsed"
                  type="text"
                  className="form-input"
                  style={{ height: '34px', fontSize: '12px', width: '100%' }}
                  value={resourcesUsed}
                  onChange={(e) => setResourcesUsed(e.target.value)}
                  placeholder="e.g. Ambulance, 1x Stretcher, Trauma Kit..."
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '6px' }}>
                  {getRecommendedResources().map((resItem, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setResourcesUsed(prev => {
                          if (!prev) return resItem;
                          if (prev.includes(resItem)) return prev;
                          return `${prev}, ${resItem}`;
                        });
                      }}
                      style={{
                        padding: '2px 8px',
                        fontSize: '11px',
                        fontWeight: '600',
                        borderRadius: '10px',
                        border: '1px solid var(--border-color)',
                        backgroundColor: 'var(--card-bg)',
                        color: 'var(--text-light)',
                        cursor: 'pointer'
                      }}
                    >
                      + {resItem}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <button type="submit" className="btn btn-primary btn-full" disabled={submittingStatus} style={{ height: '38px', fontSize: '13px' }}>
            <Send size={14} />
            {submittingStatus ? 'Updating...' : 'Log Status Update'}
          </button>
        </form>

        {/* Subtle Recommended Resources Footer */}
        <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--border-color)' }}>
          <div style={{ fontSize: '11px', fontWeight: '700', color: 'var(--text-light)', textTransform: 'uppercase', marginBottom: '6px' }}>
            Recommended Equipment for {incident.type}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {getRecommendedResources().map((item, idx) => (
              <span
                key={idx}
                style={{
                  fontSize: '11px',
                  padding: '3px 8px',
                  borderRadius: '6px',
                  backgroundColor: 'var(--card-alt)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-main)'
                }}
              >
                {item}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="content-body" ref={printRef} style={{ maxWidth: '1120px', padding: isMobile ? '12px 10px 80px' : '20px' }}>
      <style>{`
        .print-only { display: none !important; }
        @media print {
          .print-only { display: block !important; }
          .no-print { display: none !important; }
          .content-body { padding: 0 !important; margin: 0 !important; max-width: 100% !important; background-color: #fff !important; color: #000 !important; }
        }
      `}</style>

      {/* Official Government Header (Visible on PRINT / PDF) */}
      <div className="print-only" style={{ textAlign: 'center', marginBottom: '20px', borderBottom: '2px solid #dc2626', paddingBottom: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '16px' }}>
          <img src="/logo.png" alt="Jamindan Seal" style={{ width: '64px', height: '64px', objectFit: 'contain' }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ textTransform: 'uppercase', fontSize: '11px', letterSpacing: '1.2px', color: '#475569' }}>
              Republic of the Philippines • Province of Capiz
            </div>
            <h1 style={{ margin: '3px 0', fontSize: '20px', fontWeight: '900', color: '#0f172a', letterSpacing: '0.5px' }}>
              MUNICIPALITY OF JAMINDAN
            </h1>
            <div style={{ fontSize: '13px', fontWeight: '800', color: '#dc2626', textTransform: 'uppercase', letterSpacing: '0.8px' }}>
              Municipal Disaster Risk Reduction & Management Office (MDRRMO)
            </div>
          </div>
        </div>
        <div style={{ fontSize: '12px', fontWeight: '700', color: '#1e293b', marginTop: '10px', textTransform: 'uppercase' }}>
          Official Emergency Incident Report — {formattedIncidentCode} ({incident.status})
        </div>
        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
          Generated on {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} at {new Date().toLocaleTimeString()}
        </div>
      </div>

      {renderTopBar()}
      {renderStepper()}
      {renderClosureSummaries()}

      {/* Dynamic Mobile Emergency Flow vs Desktop 2-Column Grid */}
      {isMobile ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {renderIncidentHeaderAndDesc()}
          {renderMapCard()}
          {renderResponderQuickActions()}
          {renderLiveStreamCard()}
          {renderDispatchCard()}
          {renderAgencyCoordination()}
          {renderReporterProfile()}
          {renderTimeline()}
          {renderStatusUpdateForm()}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: '20px', alignItems: 'start' }} className="responsive-grid-col">
          {/* Left Side: Incident Overview, Coordination & Reporter Profile */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {renderIncidentHeaderAndDesc()}
            {renderAgencyCoordination()}
            {renderTimeline()}
            {renderReporterProfile()}
          </div>

          {/* Right Side: Location Map, Dispatch & Status Controls */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {renderMapCard()}
            {renderResponderQuickActions()}
            {renderLiveStreamCard()}
            {renderDispatchCard()}
            {renderStatusUpdateForm()}
          </div>
        </div>
      )}

      {/* Live Incident Chat Section (Full Width Below) */}
      <div style={{ marginTop: isMobile ? '14px' : '20px' }} className="no-print">
        <IncidentChat incidentId={id} incidentStatus={incident.status} />
      </div>

      {/* Official Signatory Certification Block (Visible on PRINT / PDF) */}
      <div className="print-only" style={{ marginTop: '36px', paddingTop: '20px', borderTop: '1px solid #cbd5e1' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '40px' }}>
          <div>
            <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '28px' }}>Prepared & Verified By:</div>
            <div style={{ borderBottom: '1px solid #0f172a', width: '240px', marginBottom: '4px', fontWeight: '800', fontSize: '13px', color: '#0f172a' }}>
              {user?.full_name || 'MDRRMO Command Center'}
            </div>
            <div style={{ fontSize: '11px', color: '#475569' }}>MDRRMO Operations & Warning Officer</div>
          </div>
          <div>
            <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '28px' }}>Noted & Approved By:</div>
            <div style={{ borderBottom: '1px solid #0f172a', width: '240px', marginBottom: '4px', fontWeight: '800', fontSize: '13px', color: '#0f172a' }}>
              &nbsp;
            </div>
            <div style={{ fontSize: '11px', color: '#475569' }}>Municipal DRRM Officer — Jamindan, Capiz</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default TrackStatus;





