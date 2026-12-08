import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, FlipHorizontal, Maximize, Mic, MicOff, Minimize2, Radio, ShieldCheck, Sun, Wifi, WifiOff, Zap, ZoomIn, ZoomOut } from 'lucide-react';
import useCommunityLive from '../hooks/useCommunityLive';
import { phoneCameraScopeFromToken } from '../services/phoneCameraService';

const makePublisherId = () => `phone-camera-${Math.random().toString(36).slice(2, 12)}`;
const PUBLISHER_SCOPE_STORAGE_KEY = 'icanera:phone-camera-publisher-scope';
const readCachedPublisherScope = () => {
  try {
    const cached = window.sessionStorage.getItem(PUBLISHER_SCOPE_STORAGE_KEY) || '';
    return /^camera-phone:[a-f0-9]{64}$/.test(cached) ? cached : '';
  } catch (_) {
    return '';
  }
};
const readRange = (value) => value && Number.isFinite(value.min) && Number.isFinite(value.max)
  ? { min: value.min, max: value.max, step: Number.isFinite(value.step) && value.step > 0 ? value.step : Math.max((value.max - value.min) / 100, 0.01) }
  : null;

const PhoneCameraPublisherPage = ({ publisherToken }) => {
  const videoRef = useRef(null);
  const cameraConstraintQueueRef = useRef(Promise.resolve());
  const cameraConstraintVersionRef = useRef({});
  const publisherIdRef = useRef(makePublisherId());
  const [scope, setScope] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  const [cameraControls, setCameraControls] = useState(null);
  const [cameraControlError, setCameraControlError] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(() => Boolean(document.fullscreenElement));
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const live = useCommunityLive({
    selfId: publisherIdRef.current,
    selfName: 'Phone camera',
    canBroadcast: Boolean(scope),
    scope,
    initialFacingMode: 'environment',
    captureAudio: voiceEnabled,
  });

  useEffect(() => {
    let cancelled = false;
    if (!publisherToken) {
      const cachedScope = readCachedPublisherScope();
      if (cachedScope) setScope(cachedScope);
      else setPairingError('This pairing link has expired. Open the camera QR again to reconnect.');
      return undefined;
    }
    phoneCameraScopeFromToken(publisherToken)
      .then((nextScope) => {
        if (!cancelled && nextScope) {
          setScope(nextScope);
          let canResumeAfterRefresh = false;
          try {
            window.sessionStorage.setItem(PUBLISHER_SCOPE_STORAGE_KEY, nextScope);
            canResumeAfterRefresh = true;
          } catch (_) { /* the fragment remains available as a refresh fallback */ }
          // Keep the secret in the URL fragment if this browser blocks session storage;
          // fragments are not sent to the web server and still let a reload recover.
          if (canResumeAfterRefresh) window.history.replaceState(null, '', window.location.pathname);
        } else if (!cancelled) setPairingError('This camera pairing link is invalid. Generate a fresh QR code.');
      })
      .catch((error) => { if (!cancelled) setPairingError(error?.message || 'Could not prepare secure camera pairing.'); });
    return () => { cancelled = true; };
  }, [publisherToken]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = live.localStream || null;
    if (live.localStream) video.play()?.catch?.(() => {});
    return () => { video.srcObject = null; };
  }, [live.localStream]);

  const cameraTrack = live.localStream?.getVideoTracks?.()[0] || null;
  useEffect(() => {
    if (!cameraTrack) {
      setCameraControls(null);
      setCameraControlError('');
      return;
    }
    try {
      const capabilities = cameraTrack.getCapabilities?.() || {};
      const settings = cameraTrack.getSettings?.() || {};
      const zoomRange = readRange(capabilities.zoom);
      const focusDistanceRange = readRange(capabilities.focusDistance);
      const exposureRange = readRange(capabilities.exposureCompensation);
      const focusModes = Array.isArray(capabilities.focusMode) ? capabilities.focusMode : [];
      setCameraControls({
        zoomRange: zoomRange && zoomRange.max > zoomRange.min ? zoomRange : null,
        zoom: Number.isFinite(settings.zoom) ? settings.zoom : zoomRange?.min || 1,
        torchSupported: capabilities.torch === true,
        torch: Boolean(settings.torch),
        focusModes,
        focusMode: settings.focusMode || (focusModes.includes('continuous') ? 'continuous' : focusModes[0] || ''),
        focusDistanceRange: focusDistanceRange && focusDistanceRange.max > focusDistanceRange.min ? focusDistanceRange : null,
        focusDistance: Number.isFinite(settings.focusDistance) ? settings.focusDistance : focusDistanceRange?.min || 0,
        exposureRange: exposureRange && exposureRange.max > exposureRange.min ? exposureRange : null,
        exposure: Number.isFinite(settings.exposureCompensation) ? settings.exposureCompensation : 0,
      });
      setCameraControlError('');
    } catch (_) {
      setCameraControls({
        zoomRange: null,
        zoom: 1,
        torchSupported: false,
        torch: false,
        focusModes: [],
        focusMode: '',
        focusDistanceRange: null,
        focusDistance: 0,
        exposureRange: null,
        exposure: 0,
      });
      setCameraControlError('This browser could not read the phone camera controls.');
    }
  }, [cameraTrack, live.facingMode]);

  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  useEffect(() => {
    const updateFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  useEffect(() => {
    if (live.role !== 'broadcasting' || !navigator.wakeLock?.request) return undefined;
    let lock;
    navigator.wakeLock.request('screen').then((wakeLock) => { lock = wakeLock; }).catch(() => {});
    return () => { lock?.release?.().catch?.(() => {}); };
  }, [live.role]);

  const formatDuration = (seconds) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const isLive = live.role === 'broadcasting';

  const applyCameraConstraint = async (name, value) => {
    if (!cameraTrack?.applyConstraints) return;
    setCameraControlError('');
    const version = (cameraConstraintVersionRef.current[name] || 0) + 1;
    cameraConstraintVersionRef.current[name] = version;
    const updateControl = (current, nextValue) => current ? ({
        ...current,
        ...(name === 'zoom' ? { zoom: nextValue } : {}),
        ...(name === 'torch' ? { torch: nextValue } : {}),
        ...(name === 'focusMode' ? { focusMode: nextValue } : {}),
        ...(name === 'focusDistance' ? { focusDistance: nextValue } : {}),
        ...(name === 'exposureCompensation' ? { exposure: nextValue } : {}),
      }) : current;
    setCameraControls((current) => updateControl(current, value));

    const apply = async () => {
      if (cameraConstraintVersionRef.current[name] !== version) return;
      try {
        try {
          await cameraTrack.applyConstraints({ advanced: [{ [name]: value }] });
        } catch (_) {
          // Some browsers accept these camera settings as basic constraints only.
          await cameraTrack.applyConstraints({ [name]: value });
        }
      } catch (_) {
        if (cameraConstraintVersionRef.current[name] === version) {
          setCameraControlError(`${name === 'zoom' ? 'Zoom' : name === 'torch' ? 'Flashlight' : name === 'focusMode' || name === 'focusDistance' ? 'Focus' : 'Exposure'} is not available for this camera in the current browser.`);
        }
      }
    };

    const pending = cameraConstraintQueueRef.current.then(apply, apply);
    cameraConstraintQueueRef.current = pending.catch(() => {});
    await pending;
  };

  const changeZoom = (amount) => {
    if (!cameraControls?.zoomRange) return;
    const { min, max, step } = cameraControls.zoomRange;
    const next = Math.min(max, Math.max(min, cameraControls.zoom + amount * step));
    void applyCameraConstraint('zoom', Number(next.toPrecision(7)));
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch?.(() => {});
    else document.documentElement.requestFullscreen?.().catch?.(() => {});
  };

  return (
    <main className="relative h-[100dvh] min-h-[100svh] w-full overflow-hidden bg-black text-white">
      <header className="absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 to-transparent px-4 pb-7 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl border border-cyan-300/25 bg-black/45 text-cyan-200"><Camera className="h-4 w-4" /></span>
          <div className="min-w-0"><p className="text-[9px] font-bold uppercase tracking-[0.16em] text-cyan-300">IcanEra camera</p><h1 className="truncate text-sm font-bold">Use this phone as a camera</h1></div>
        </div>
        {typeof document.documentElement.requestFullscreen === 'function' && <button type="button" onClick={toggleFullscreen} className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur" aria-label={isFullscreen ? 'Exit full screen' : 'View full screen'}>
          {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
        </button>}
      </header>

      <section className="absolute inset-0 overflow-hidden bg-black">
        <div className="absolute inset-0 bg-black">
          <video ref={videoRef} autoPlay muted playsInline className={`absolute inset-0 h-full w-full object-cover ${live.localStream ? '' : 'hidden'}`} aria-label="Full-screen phone camera preview" />
          {!live.localStream && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 px-6 text-center">
            {isLive ? <Radio className="h-8 w-8 animate-pulse text-rose-300" /> : <CameraOff className="h-8 w-8 text-slate-400" />}
            <p className="text-sm font-semibold">{isLive ? 'Starting phone camera…' : 'Your full-screen camera preview will appear here'}</p>
            <p className="max-w-sm text-xs text-slate-400">Allow camera{voiceEnabled ? ' and microphone' : ''} access when your browser asks. {voiceEnabled ? 'Voice will be sent with the live camera feed.' : 'This feed will be video only.'}</p>
          </div>}
        </div>

        <span className={`absolute left-4 top-[calc(env(safe-area-inset-top)+4.25rem)] inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wide ${isLive ? 'bg-red-600/90 text-white' : 'bg-black/60 text-slate-300'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'animate-pulse bg-white' : 'bg-slate-400'}`} />{isLive ? `LIVE · ${formatDuration(live.elapsed)}` : 'Camera offline'}
        </span>
        {isLive && <span className="absolute right-4 top-[calc(env(safe-area-inset-top)+4.25rem)] rounded-full bg-black/60 px-2.5 py-1.5 text-[10px] text-white">{live.viewerCount} watching</span>}

        <div className="absolute inset-x-0 bottom-0 z-20 max-h-[68dvh] overflow-y-auto bg-gradient-to-t from-black/95 via-black/75 to-transparent px-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-12">
          <div className="mx-auto w-full max-w-xl space-y-3">
            {pairingError && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-950/80 p-3 text-xs text-rose-200">{pairingError}</p>}
            {live.error && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-950/80 p-3 text-xs text-rose-200">{live.error}</p>}
            {live.mediaNotice && <p role="status" className="rounded-xl border border-amber-300/20 bg-amber-950/70 p-3 text-xs text-amber-100">{live.mediaNotice}</p>}

            {!isLive ? (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => { if (!document.fullscreenElement) toggleFullscreen(); void live.goLive(); }} disabled={!scope || !live.scopeReady || Boolean(pairingError)} className="col-span-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-cyan-400 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-cyan-950/40 transition hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-50"><Radio className="h-4 w-4" />{!scope ? 'Preparing secure pairing' : !live.scopeReady ? 'Connecting to Community' : voiceEnabled ? 'Start camera with voice' : 'Start video-only camera'}</button>
                <button type="button" onClick={() => setVoiceEnabled((enabled) => !enabled)} disabled={!scope || !live.scopeReady || Boolean(pairingError)} className={`col-span-2 inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold disabled:opacity-50 ${voiceEnabled ? 'border-cyan-300/25 bg-cyan-300/10 text-cyan-100' : 'border-white/10 bg-black/45 text-slate-300'}`} aria-pressed={voiceEnabled}>
                  {voiceEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}{voiceEnabled ? 'Voice is on · tap to use video only' : 'Voice is off · tap to include microphone'}
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {live.localStream?.getAudioTracks?.().length > 0 && <button type="button" onClick={live.toggleMic} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold backdrop-blur ${live.micOn ? 'border-white/10 bg-black/55 text-white' : 'border-amber-300/30 bg-amber-300/10 text-amber-100'}`} aria-label={live.micOn ? 'Mute voice feed' : 'Unmute voice feed'}>{live.micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}{live.micOn ? 'Mute voice' : 'Voice muted'}</button>}
                  {live.canSwitchCamera && <button type="button" onClick={live.switchCamera} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-white/10 bg-black/55 px-3 text-xs font-semibold text-white backdrop-blur"><FlipHorizontal className="h-4 w-4" /> Flip camera</button>}
                  {cameraControls?.torchSupported && <button type="button" onClick={() => applyCameraConstraint('torch', !cameraControls.torch)} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold backdrop-blur ${cameraControls.torch ? 'border-amber-300/40 bg-amber-300/20 text-amber-100' : 'border-white/10 bg-black/55 text-white'}`}><Zap className="h-4 w-4" /> {cameraControls.torch ? 'Flashlight on' : 'Flashlight'}</button>}
                  <button type="button" onClick={live.stopLive} className="col-span-2 inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-rose-600/95 px-3 text-xs font-bold text-white"><CameraOff className="h-4 w-4" /> Stop live camera</button>
                </div>

                {cameraControls && <section aria-label="Phone camera controls" className="space-y-3 rounded-xl border border-white/10 bg-black/60 p-3 backdrop-blur-md">
                  <div className="flex items-center gap-2 text-xs font-bold text-cyan-100"><Camera className="h-4 w-4" /> Phone camera controls</div>
                  {cameraControls.zoomRange && <div>
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <label htmlFor="phone-camera-zoom" className="text-[11px] font-semibold text-slate-200">Zoom</label>
                      <span className="text-[10px] tabular-nums text-cyan-200">{cameraControls.zoom.toFixed(1)}×</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => changeZoom(-10)} disabled={cameraControls.zoom <= cameraControls.zoomRange.min} className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.08] text-white disabled:opacity-40" aria-label="Zoom out"><ZoomOut className="h-4 w-4" /></button>
                      <input id="phone-camera-zoom" type="range" min={cameraControls.zoomRange.min} max={cameraControls.zoomRange.max} step={cameraControls.zoomRange.step} value={cameraControls.zoom} onChange={(event) => applyCameraConstraint('zoom', Number(event.target.value))} className="min-w-0 flex-1 accent-cyan-400" />
                      <button type="button" onClick={() => changeZoom(10)} disabled={cameraControls.zoom >= cameraControls.zoomRange.max} className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.08] text-white disabled:opacity-40" aria-label="Zoom in"><ZoomIn className="h-4 w-4" /></button>
                    </div>
                  </div>}

                  {cameraControls.focusModes.length > 1 && <label className="block text-[11px] font-semibold text-slate-200">Focus mode
                    <select value={cameraControls.focusMode} onChange={(event) => applyCameraConstraint('focusMode', event.target.value)} className="mt-1.5 w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-cyan-300/50">
                      {cameraControls.focusModes.map((mode) => <option key={mode} value={mode}>{mode.replace('-', ' ')}</option>)}
                    </select>
                  </label>}

                  {cameraControls.focusDistanceRange && cameraControls.focusMode === 'manual' && <label htmlFor="phone-camera-focus" className="block text-[11px] font-semibold text-slate-200">Manual focus <span className="float-right tabular-nums text-cyan-200">{cameraControls.focusDistance.toFixed(2)}</span>
                    <input id="phone-camera-focus" type="range" min={cameraControls.focusDistanceRange.min} max={cameraControls.focusDistanceRange.max} step={cameraControls.focusDistanceRange.step} value={cameraControls.focusDistance} onChange={(event) => applyCameraConstraint('focusDistance', Number(event.target.value))} className="mt-2 block w-full accent-cyan-400" />
                  </label>}

                  {cameraControls.exposureRange && <label htmlFor="phone-camera-exposure" className="block text-[11px] font-semibold text-slate-200"><Sun className="mr-1 inline h-3.5 w-3.5" />Exposure <span className="float-right tabular-nums text-cyan-200">{cameraControls.exposure.toFixed(1)}</span>
                    <input id="phone-camera-exposure" type="range" min={cameraControls.exposureRange.min} max={cameraControls.exposureRange.max} step={cameraControls.exposureRange.step} value={cameraControls.exposure} onChange={(event) => applyCameraConstraint('exposureCompensation', Number(event.target.value))} className="mt-2 block w-full accent-cyan-400" />
                  </label>}

                  {!cameraControls.zoomRange && !cameraControls.torchSupported && cameraControls.focusModes.length <= 1 && !cameraControls.exposureRange && <p className="text-[10px] leading-relaxed text-slate-300/70">This browser only exposes camera switching. Hardware zoom and other controls depend on the phone and browser.</p>}
                  {cameraControlError && <p role="status" className="text-[10px] leading-relaxed text-amber-200">{cameraControlError}</p>}
                  <p className="text-[9px] leading-relaxed text-slate-400">Controls affect the live phone camera. The phone maker's separate Camera app cannot be operated from a browser page.</p>
                </section>}
              </>
            )}

            <div className={`flex items-start gap-2 rounded-xl border p-2.5 text-[10px] leading-relaxed backdrop-blur ${pageVisible ? 'border-amber-300/20 bg-black/50 text-amber-100/80' : 'border-rose-300/25 bg-rose-950/80 text-rose-100'}`}>
              {pageVisible ? <ShieldCheck className="mt-0.5 h-4 w-4 flex-shrink-0" /> : <WifiOff className="mt-0.5 h-4 w-4 flex-shrink-0" />}
              <span><strong className="text-white">Keep the camera page open.</strong> Mobile browsers may stop camera access when the phone sleeps or this page goes into the background. Use a powered CCTV/NVR gateway for dependable 24/7 coverage.</span>
            </div>
            <p className="flex items-center gap-2 px-1 text-[9px] text-white/55"><Wifi className="h-3.5 w-3.5" /> Video streams directly to viewers over WebRTC and is not stored by IcanEra.</p>
          </div>
        </div>
      </section>
    </main>
  );
};

export default PhoneCameraPublisherPage;
