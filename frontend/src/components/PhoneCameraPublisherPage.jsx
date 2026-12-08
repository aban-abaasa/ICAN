import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, FlipHorizontal, Radio, ShieldCheck, Wifi, WifiOff } from 'lucide-react';
import useCommunityLive from '../hooks/useCommunityLive';
import { phoneCameraScopeFromToken } from '../services/phoneCameraService';

const makePublisherId = () => `phone-camera-${Math.random().toString(36).slice(2, 12)}`;

const PhoneCameraPublisherPage = ({ publisherToken }) => {
  const videoRef = useRef(null);
  const publisherIdRef = useRef(makePublisherId());
  const [scope, setScope] = useState('');
  const [pairingError, setPairingError] = useState('');
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible');
  const live = useCommunityLive({
    selfId: publisherIdRef.current,
    selfName: 'Phone camera',
    canBroadcast: Boolean(scope),
    scope,
    initialFacingMode: 'environment',
    captureAudio: false,
  });

  useEffect(() => {
    let cancelled = false;
    if (!publisherToken) {
      setPairingError('This pairing link is missing its secure camera key. Scan the camera QR again.');
      return undefined;
    }
    phoneCameraScopeFromToken(publisherToken)
      .then((nextScope) => {
        if (!cancelled && nextScope) setScope(nextScope);
        else if (!cancelled) setPairingError('This camera pairing link is invalid. Generate a fresh QR code.');
        // The one-time publisher key is carried in the URL fragment so it is
        // not sent to the web server. Remove it from the address bar on load.
        if (!cancelled) window.history.replaceState(null, '', window.location.pathname);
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

  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  useEffect(() => {
    if (live.role !== 'broadcasting' || !navigator.wakeLock?.request) return undefined;
    let lock;
    navigator.wakeLock.request('screen').then((wakeLock) => { lock = wakeLock; }).catch(() => {});
    return () => { lock?.release?.().catch?.(() => {}); };
  }, [live.role]);

  const formatDuration = (seconds) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const isLive = live.role === 'broadcasting';

  return (
    <main className="min-h-[100dvh] bg-[#080b14] px-4 py-5 text-white sm:px-6 sm:py-8">
      <div className="mx-auto max-w-xl">
        <header className="mb-5 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-cyan-300/20 bg-cyan-300/10 text-cyan-200"><Camera className="h-5 w-5" /></span>
          <div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cyan-300">IcanEra camera pairing</p><h1 className="text-lg font-bold">Use this phone as a camera</h1></div>
        </header>

        <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] shadow-2xl">
          <div className="relative aspect-video bg-black">
            <video ref={videoRef} autoPlay muted playsInline className={`absolute inset-0 h-full w-full object-cover ${live.localStream ? '' : 'hidden'}`} aria-label="Phone camera preview" />
            {!live.localStream && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 px-6 text-center">
              {isLive ? <Radio className="h-8 w-8 animate-pulse text-rose-300" /> : <CameraOff className="h-8 w-8 text-slate-400" />}
              <p className="text-sm font-semibold">{isLive ? 'Starting phone camera…' : 'Camera preview will appear here'}</p>
              <p className="max-w-sm text-xs text-slate-400">Allow camera access when your browser asks. This page sends video only; microphone audio is off.</p>
            </div>}
            <span className={`absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wide ${isLive ? 'bg-red-600/90 text-white' : 'bg-black/60 text-slate-300'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'animate-pulse bg-white' : 'bg-slate-400'}`} />{isLive ? `LIVE · ${formatDuration(live.elapsed)}` : 'Camera offline'}
            </span>
            {isLive && <span className="absolute right-3 top-3 rounded-full bg-black/60 px-2.5 py-1.5 text-[10px] text-white">{live.viewerCount} watching</span>}
          </div>

          <div className="space-y-4 p-4 sm:p-5">
            {pairingError && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-500/10 p-3 text-xs text-rose-200">{pairingError}</p>}
            {live.error && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-500/10 p-3 text-xs text-rose-200">{live.error}</p>}

            {!isLive ? (
              <button type="button" onClick={live.goLive} disabled={!scope || Boolean(pairingError)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-wait disabled:opacity-50"><Radio className="h-4 w-4" />{scope ? 'Start phone camera' : 'Preparing secure pairing…'}</button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {live.canSwitchCamera && <button type="button" onClick={live.switchCamera} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-3 text-xs font-semibold text-white"><FlipHorizontal className="h-4 w-4" /> Flip camera</button>}
                <button type="button" onClick={live.stopLive} className="col-span-2 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-500"><CameraOff className="h-4 w-4" /> Stop live camera</button>
              </div>
            )}

            <div className={`flex items-start gap-2 rounded-xl border p-3 text-[11px] leading-relaxed ${pageVisible ? 'border-amber-300/20 bg-amber-300/[0.06] text-amber-100/80' : 'border-rose-300/25 bg-rose-500/10 text-rose-100'}`}>
              {pageVisible ? <ShieldCheck className="mt-0.5 h-4 w-4 flex-shrink-0" /> : <WifiOff className="mt-0.5 h-4 w-4 flex-shrink-0" />}
              <span><strong className="text-white">Temporary phone camera.</strong> Keep this page open and the phone powered, awake, and connected. Mobile browsers may stop camera access in the background or when the OS sleeps the phone, so use a powered CCTV/NVR gateway for dependable 24/7 coverage.</span>
            </div>

            <p className="flex items-center gap-2 text-[10px] text-slate-500"><Wifi className="h-3.5 w-3.5" /> Video streams to connected viewers over WebRTC. IcanEra does not record or store this stream.</p>
          </div>
        </section>
      </div>
    </main>
  );
};

export default PhoneCameraPublisherPage;
