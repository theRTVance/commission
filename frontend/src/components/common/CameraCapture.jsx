import React, { useRef, useEffect, useState, useCallback } from 'react';

// ── Sharpness / brightness helpers ───────────────────────────────────────────

function sharpnessScore(canvas) {
  const W = 128, H = 96;
  const tmp = document.createElement('canvas');
  tmp.width = W; tmp.height = H;
  const ctx = tmp.getContext('2d');
  ctx.drawImage(canvas, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  const gray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) gray[i] = 0.299 * data[i*4] + 0.587 * data[i*4+1] + 0.114 * data[i*4+2];
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const v = -gray[(y-1)*W+(x-1)] - gray[(y-1)*W+x]   - gray[(y-1)*W+(x+1)]
               - gray[    y*W+(x-1)] + 8*gray[y*W+x]     - gray[    y*W+(x+1)]
               - gray[(y+1)*W+(x-1)] - gray[(y+1)*W+x]   - gray[(y+1)*W+(x+1)];
      sum += v; sum2 += v * v; n++;
    }
  }
  const mean = sum / n;
  return (sum2 / n) - mean * mean;
}

function avgBrightness(canvas) {
  const W = 64, H = 48;
  const tmp = document.createElement('canvas');
  tmp.width = W; tmp.height = H;
  const ctx = tmp.getContext('2d');
  ctx.drawImage(canvas, 0, 0, W, H);
  const { data } = ctx.getImageData(0, 0, W, H);
  let sum = 0;
  for (let i = 0; i < W * H; i++) sum += 0.299 * data[i*4] + 0.587 * data[i*4+1] + 0.114 * data[i*4+2];
  return sum / (W * H);
}

const MAX_CAPTURE_W = 1920;
const MAX_CAPTURE_H = 1440;

function grabFrame(video, canvas, idx) {
  return new Promise(resolve => {
    // Cap resolution — backend targets 1280×960, no benefit encoding at 4K+
    const vw = video.videoWidth, vh = video.videoHeight;
    const scale = Math.min(1, MAX_CAPTURE_W / vw, MAX_CAPTURE_H / vh);
    canvas.width  = Math.round(vw * scale);
    canvas.height = Math.round(vh * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const score = sharpnessScore(canvas);
    canvas.toBlob(blob => {
      resolve({
        file: new File([blob], `photo-${Date.now()}-${idx}.jpg`, { type: 'image/jpeg' }),
        score,
      });
    }, 'image/jpeg', 0.92);
  });
}

const BURST_COUNT   = 3;
const BURST_GAP_MS  = 280;
const COOLDOWN_MS   = 2000;
const LOW_LIGHT_LUX = 60;

// Classify enumerated video devices into rear/front buckets by label keywords.
// Falls back gracefully when labels are empty (permission not yet granted).
function classifyDevices(devs) {
  const rear = [], front = [];
  for (const d of devs) {
    const lbl = d.label.toLowerCase();
    if (/front|user|selfie|face/.test(lbl)) front.push(d);
    else rear.push(d); // back|rear|wide|ultra|tele|main all go here; unknowns too
  }
  return { rear, front };
}

export default function CameraCapture({ onCapture, onClose, userRole }) {
  const videoRef  = useRef();
  const canvasRef = useRef();
  const trackRef  = useRef(null);
  const lastBurstRef = useRef(0);
  const streamRef    = useRef(null); // live MediaStream (so we can stop on flip)

  const [ready, setReady]         = useState(false);
  const [error, setError]         = useState(null);
  const [zoomCaps, setZoomCaps]   = useState(null);
  const [zoom, setZoom]           = useState(1);
  const [captured, setCaptured]   = useState([]); // [{ file, url }]
  const [landscape, setLandscape] = useState(() => window.innerWidth > window.innerHeight);
  const [bursting, setBursting]   = useState(false);
  const [cooldown, setCooldown]   = useState(false);
  const [countdown, setCountdown] = useState(null); // null | 2 | 1
  const countdownRef = useRef(null);

  // ── Camera selection state ───────────────────────────────────────────────
  const [facingMode,  setFacingMode]  = useState('environment'); // 'environment' | 'user'
  const [rearCams,    setRearCams]    = useState([]); // classified rear devices
  const [, setFrontCams]              = useState([]); // classified front devices (reserved for future front-lens picker)
  const [rearIdx,     setRearIdx]     = useState(0);  // index into rearCams
  const [deviceId,    setDeviceId]    = useState(null); // null = use facingMode constraint

  // Enumerate cameras once (requires permission — re-enumerate after first stream starts)
  const enumerateCams = useCallback(() => {
    navigator.mediaDevices.enumerateDevices().then(devs => {
      const cams = devs.filter(d => d.kind === 'videoinput');
      if (cams.length === 0) return;
      const { rear, front } = classifyDevices(cams);
      setRearCams(rear);
      setFrontCams(front);
    }).catch(() => {});
  }, []);

  // Camera startup — restarts whenever facingMode or deviceId changes
  useEffect(() => {
    let cancelled = false;

    // Stop previous stream before opening a new one
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setReady(false);
    setZoomCaps(null);

    const constraints = {
      audio: false,
      video: deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode },
    };

    navigator.mediaDevices.getUserMedia(constraints)
      .then(stream => {
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadedmetadata = () => {
            if (cancelled) return;
            setReady(true);
            const track = stream.getVideoTracks()[0];
            trackRef.current = track;
            const caps     = track.getCapabilities?.();
            const settings = track.getSettings?.();
            if (caps?.zoom) {
              // Use getSettings().zoom to reflect the camera's ACTUAL current zoom
              // (may differ from min — e.g. Pixel opens wide lens but reports current
              // zoom as 1.9 internally). Falling back to min only if settings unavailable.
              const currentZoom = settings?.zoom ?? caps.zoom.min ?? 1;
              setZoomCaps({ min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1 });
              setZoom(currentZoom);
            }
            // Re-enumerate now that we have permission — labels become available
            enumerateCams();
          };
        }
      })
      .catch(err => { if (!cancelled) setError(err.message || 'Camera unavailable'); });

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, [facingMode, deviceId, enumerateCams]);

  // Orientation listener
  useEffect(() => {
    const update = () => setLandscape(window.innerWidth > window.innerHeight);
    window.addEventListener('resize', update);
    screen.orientation?.addEventListener('change', update);
    return () => {
      window.removeEventListener('resize', update);
      screen.orientation?.removeEventListener('change', update);
    };
  }, []);

  // Cleanup blob URLs on unmount
  useEffect(() => {
    return () => captured.forEach(c => URL.revokeObjectURL(c.url));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleZoom = useCallback(async (val) => {
    setZoom(val);
    try { await trackRef.current?.applyConstraints({ advanced: [{ zoom: val }] }); } catch (_) {}
  }, []);

  async function applyLowLightConstraints() {
    const track = trackRef.current;
    if (!track) return;
    try {
      const caps = track.getCapabilities?.() || {};
      const adv = {};
      if (caps.exposureMode?.includes('manual')) adv.exposureMode = 'manual';
      if (caps.exposureTime) adv.exposureTime = Math.max(caps.exposureTime.min, caps.exposureTime.max * 0.05);
      if (caps.iso) adv.iso = Math.min(caps.iso.max, caps.iso.max * 0.7);
      if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
    } catch (_) {}
  }

  function startCountdown() {
    if (!ready || bursting || cooldown || countdown !== null) return;
    // ⚠️ REGRESSION TRAP (regressed 3x): countdown is child-only COOLDOWN.
    // ALL callers MUST pass userRole prop — undefined fails this check silently.
    // Callers: ChoreDetail (user.role), ChoreCreator (currentUser?.role), ExpenseForm ("parent"), PunishmentForm ("parent")
    // NOTE: capture fires immediately for everyone; countdown ticks AFTER the shot (cooldown display).
    capture();
  }

  async function capture() {
    if (!ready || bursting || cooldown) return;
    const now = Date.now();
    if (now - lastBurstRef.current < COOLDOWN_MS) return;
    lastBurstRef.current = now;

    setBursting(true);

    const video  = videoRef.current;
    const canvas = canvasRef.current;

    // Probe brightness at reduced size (64×48 is plenty for lux estimate)
    canvas.width = 64; canvas.height = 48;
    canvas.getContext('2d').drawImage(video, 0, 0, 64, 48);
    if (avgBrightness(canvas) < LOW_LIGHT_LUX) await applyLowLightConstraints();

    // Burst 3 frames, pick sharpest
    const frames = [];
    for (let i = 0; i < BURST_COUNT; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, BURST_GAP_MS));
      frames.push(await grabFrame(video, canvas, i));
    }
    try { await trackRef.current?.applyConstraints({ advanced: [{ exposureMode: 'continuous' }] }); } catch (_) {}

    const best = frames.reduce((a, b) => b.score > a.score ? b : a);
    const url  = URL.createObjectURL(best.file);
    setCaptured(prev => [...prev, { file: best.file, url }]);

    setBursting(false);

    // Kids get cooldown between shots; parents/admins don't.
    // Countdown ticks AFTER the shot so kids see when the next shot is available.
    if (userRole !== 'parent' && userRole !== 'admin') {
      setCooldown(true);
      setCountdown(2);
      let count = 2;
      countdownRef.current = setInterval(() => {
        count--;
        if (count <= 0) {
          clearInterval(countdownRef.current);
          countdownRef.current = null;
          setCountdown(null);
          setCooldown(false);
        } else {
          setCountdown(count);
        }
      }, 1000);
    }
  }

  // ── Camera switching ─────────────────────────────────────────────────────

  function flipCamera() {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    setDeviceId(null); // let browser pick default for new facing mode
    setRearIdx(0);
  }

  function cycleRearCamera() {
    if (rearCams.length < 2) return;
    const nextIdx = (rearIdx + 1) % rearCams.length;
    setRearIdx(nextIdx);
    setDeviceId(rearCams[nextIdx].deviceId);
  }

  // Label for the wide-cycle button: try to derive a short name from the device label
  function rearCamLabel(idx) {
    const lbl = (rearCams[idx]?.label || '').toLowerCase();
    if (/ultra|ultrawide/.test(lbl)) return 'Ultra';
    if (/wide/.test(lbl))           return 'Wide';
    if (/tele|zoom/.test(lbl))      return 'Tele';
    if (/main|back|rear/.test(lbl)) return 'Main';
    return `Cam ${idx + 1}`;
  }

  function removeCaptured(idx) {
    setCaptured(prev => {
      URL.revokeObjectURL(prev[idx].url);
      return prev.filter((_, i) => i !== idx);
    });
  }

  function proceed() {
    onCapture(captured.map(c => c.file));
    onClose();
  }

  // ── Shared control elements ──────────────────────────────────────────────

  const zoomSlider = (zoomCaps && ready) ? (
    <div style={{ display:'flex', alignItems:'center', gap:6, width:'100%' }}>
      <span style={{ color:'#fff', fontSize:'.85rem' }}>🔍</span>
      <input
        type="range"
        min={zoomCaps.min}
        max={zoomCaps.max}
        step={zoomCaps.step}
        value={zoom}
        onChange={e => handleZoom(parseFloat(e.target.value))}
        style={{ flex:1, cursor:'pointer', accentColor:'#7c3aed' }}
      />
      <span style={{ color:'#fff', fontSize:'.75rem', minWidth:28, textAlign:'right' }}>
        {zoom.toFixed(1)}×
      </span>
    </div>
  ) : null;

  const shutterLocked = !ready || bursting || cooldown;

  const shutterBtn = (
    <button
      onClick={startCountdown}
      disabled={shutterLocked}
      style={{
        width:64, height:64, borderRadius:'50%',
        background: shutterLocked ? 'rgba(255,255,255,.3)' : '#fff',
        border:'none', fontSize:'1.6rem', cursor: shutterLocked ? 'default' : 'pointer',
        flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center',
        opacity: shutterLocked ? 0.5 : 1,
      }}
    >
      {bursting ? '⏳' : '📷'}
    </button>
  );

  const proceedBtn = (
    <button
      onClick={proceed}
      disabled={captured.length === 0}
      style={{
        height:64, borderRadius:10, border:'none',
        background: captured.length > 0 ? '#7c3aed' : 'rgba(124,58,237,.3)',
        color:'#fff', fontWeight:700, fontSize:'.9rem',
        padding:'0 12px', cursor: captured.length > 0 ? 'pointer' : 'default',
        flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center',
        minWidth:72, opacity: captured.length > 0 ? 1 : 0.5,
      }}
    >
      ✓ Use ({captured.length})
    </button>
  );

  const thumbsArea = (
    <div style={{
      flex:1,
      display:'flex',
      flexDirection: landscape ? 'column' : 'row',
      gap:6,
      overflowX: landscape ? 'hidden' : 'auto',
      overflowY: landscape ? 'auto'   : 'hidden',
      alignItems: 'center',
    }}>
      {captured.length === 0 ? (
        <span style={{ color:'rgba(255,255,255,.4)', fontSize:'.8rem', whiteSpace:'nowrap' }}>
          No photos yet
        </span>
      ) : captured.map((c, idx) => (
        <div key={c.url} style={{ position:'relative', flexShrink:0 }}>
          <img
            src={c.url}
            alt={`Photo ${idx+1}`}
            style={{ width:64, height:64, objectFit:'cover', borderRadius:6, display:'block' }}
          />
          <button
            onClick={() => removeCaptured(idx)}
            style={{
              position:'absolute', top:-6, right:-6,
              width:20, height:20, borderRadius:'50%',
              background:'rgba(239,68,68,.9)', border:'none',
              color:'#fff', fontSize:'.65rem', cursor:'pointer',
              display:'flex', alignItems:'center', justifyContent:'center',
              lineHeight:1,
            }}
          >✕</button>
        </div>
      ))}
    </div>
  );

  // ── Error screen ─────────────────────────────────────────────────────────
  if (error) {
    return (
      <div style={{ position:'fixed', inset:0, background:'#000', zIndex:2000, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', color:'#fff', padding:'2rem', gap:'1rem', textAlign:'center' }}>
        <div style={{ fontSize:'2.5rem' }}>📷</div>
        <p style={{ fontSize:'1rem' }}>Camera not available</p>
        <p style={{ fontSize:'.85rem', color:'rgba(255,255,255,.6)' }}>{error}</p>
        <button className="btn btn-secondary" onClick={onClose}>Go Back</button>
      </div>
    );
  }

  // ── Main layout ──────────────────────────────────────────────────────────
  const controlsPanel = (
    <div style={{
      flex:'0 0 auto',              // fixed-content, don't squeeze
      minHeight: landscape ? 'auto' : 110,  // guarantees shutter row stays on-screen
      background:'rgba(0,0,0,.88)',
      padding:'10px 12px',
      display:'flex',
      flexDirection:'column',
      justifyContent:'space-evenly',
      gap:10,
    }}>
      <div style={{ width:'100%' }}>{zoomSlider}</div>
      <div style={{ display:'flex', alignItems:'center', gap:8, minHeight:64 }}>
        {thumbsArea}
        {shutterBtn}
        {proceedBtn}
      </div>
    </div>
  );

  return (
    <div style={{
      // ⚠️ REGRESSION TRAP (fixed 2026-04-08): use 100dvh NOT 100vh and add
      // env(safe-area-inset-bottom) padding — on Android Chrome, 100vh
      // includes the space under the 3-button nav bar, so the shutter + proceed
      // buttons end up untappable below the visible area. Do NOT change back.
      position:'fixed', top:0, left:0, right:0, bottom:0,
      width:'100vw', height:'100dvh',
      paddingBottom: 'env(safe-area-inset-bottom)',
      background:'#000', zIndex:2000,
      display:'flex',
      flexDirection: landscape ? 'row' : 'column',
    }}>
      {/* Viewfinder */}
      <div style={{ flex:2, position:'relative', minHeight:0 }}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{ width:'100%', height:'100%', objectFit:'cover', display:'block', background:'#111' }}
        />
        <canvas ref={canvasRef} hidden />

        <button
          onClick={onClose}
          style={{
            position:'absolute', top:12, left:12,
            background:'rgba(0,0,0,.55)', border:'none', borderRadius:8,
            color:'#fff', fontSize:'.85rem', padding:'6px 12px',
            cursor:'pointer',
          }}
        >
          ✕ Cancel
        </button>

        {/* Selfie flip button */}
        <button
          onClick={flipCamera}
          title={facingMode === 'environment' ? 'Switch to selfie' : 'Switch to rear camera'}
          style={{
            position:'absolute', top:12, right:12,
            background:'rgba(0,0,0,.55)', border:'none', borderRadius:8,
            color:'#fff', fontSize:'1.2rem', padding:'6px 10px',
            cursor:'pointer', lineHeight:1,
          }}
        >
          🔄
        </button>

        {/* Multi-lens cycle — for iOS/desktop where browsers expose separate deviceIds per lens */}
        {facingMode === 'environment' && rearCams.length > 1 && (
          <button
            onClick={cycleRearCamera}
            title="Switch camera lens"
            style={{
              position:'absolute', top:52, right:12,
              background:'rgba(0,0,0,.55)', border:'none', borderRadius:8,
              color:'#fff', fontSize:'.72rem', fontWeight:700,
              padding:'5px 9px', cursor:'pointer', lineHeight:1.2,
              fontFamily:'monospace',
            }}
          >
            {rearCamLabel(rearIdx)}
          </button>
        )}

        {!ready && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center' }}>
            <div className="spinner" style={{ borderTopColor:'#fff' }} />
          </div>
        )}

        {countdown !== null && (
          <div style={{
            position:'absolute', inset:0,
            display:'flex', alignItems:'center', justifyContent:'center',
            background:'rgba(0,0,0,.35)',
          }}>
            <div style={{
              fontSize:'6rem', fontWeight:900, color:'#fff',
              textShadow:'0 2px 12px rgba(0,0,0,.8)',
              lineHeight:1,
            }}>
              {countdown}
            </div>
          </div>
        )}
      </div>

      {controlsPanel}
    </div>
  );
}
