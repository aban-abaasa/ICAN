import React, { useEffect, useRef, useState } from 'react';
import { Camera, Clock3, ExternalLink, LayoutGrid, LockKeyhole, Maximize2, Radio, Save, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { getCameraShareAccess, verifyCameraSharePassword } from '../services/cameraShareService';
import useCommunityLive from '../hooks/useCommunityLive';

const expirationLabel = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
};

const PublicCameraTile = ({ camera, wide = false, onToggleWide }) => {
  const cardRef = useRef(null);
  const videoRef = useRef(null);
  const recorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const viewerIdRef = useRef(`shared-camera-viewer-${Math.random().toString(36).slice(2, 12)}`);
  const attemptedStreamRef = useRef('');
  const [visible, setVisible] = useState(false);
  const [muted, setMuted] = useState(true);
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState('');
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [error, setError] = useState(false);
  const isPhoneCamera = camera.source_type === 'phone-live' || camera.sourceType === 'phone-live';
  const candidateLiveScope = camera.live_scope || camera.liveScope || '';
  const liveScope = /^camera-phone:[a-f0-9]{64}$/.test(candidateLiveScope) ? candidateLiveScope : '';
  const phoneLive = useCommunityLive({
    selfId: viewerIdRef.current,
    selfName: 'Shared camera viewer',
    canBroadcast: false,
    scope: visible && isPhoneCamera ? liveScope : '',
  });

  useEffect(() => {
    const node = cardRef.current;
    if (!node) return undefined;
    if (!('IntersectionObserver' in window)) {
      setVisible(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      setVisible(Boolean(entries[0]?.isIntersecting));
    }, { threshold: 0.15 });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !isPhoneCamera) {
      if (phoneLive.role === 'watching') phoneLive.stopWatching();
      attemptedStreamRef.current = '';
      return;
    }
    const streams = [...phoneLive.liveStreams].sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
    const stream = streams[streams.length - 1];
    if (phoneLive.role === 'watching') {
      if (stream?.streamId && phoneLive.activeStream?.streamId !== stream.streamId) {
        attemptedStreamRef.current = '';
        phoneLive.stopWatching();
      }
      return;
    }
    if (phoneLive.role !== 'idle') return;
    if (stream?.streamId && attemptedStreamRef.current !== stream.streamId) {
      attemptedStreamRef.current = stream.streamId;
      phoneLive.watch(stream.streamId);
    }
  }, [visible, isPhoneCamera, phoneLive.liveStreams, phoneLive.role, phoneLive.activeStream?.streamId, phoneLive.stopWatching, phoneLive.watch]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isPhoneCamera) {
      video.srcObject = phoneLive.remoteStream || null;
      if (visible && phoneLive.remoteStream) {
        video.play()?.catch?.(() => {});
      } else {
        video.pause();
      }
      return;
    }
    if (!visible) {
      video.pause();
      return;
    }
    const playback = video.play();
    playback?.catch?.((playbackError) => {
      if (!muted && playbackError?.name === 'NotAllowedError') {
        setMuted(true);
        setSoundBlocked(true);
      }
    });
  }, [visible, muted, isPhoneCamera, phoneLive.remoteStream]);

  const toggleSound = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    setSoundBlocked(false);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
      if (!nextMuted) {
        videoRef.current.play()?.catch?.((playbackError) => {
          if (playbackError?.name === 'NotAllowedError') {
            setMuted(true);
            setSoundBlocked(true);
          }
        });
      }
    }
  };

  const recordingAllowed = camera.recording_allowed === true || camera.recordingAllowed === true;
  const isEmbed = camera.playback_mode === 'iframe' || camera.playbackMode === 'iframe';
  const toggleLocalRecording = () => {
    setRecordingError('');
    if (recording && recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    const video = videoRef.current;
    const captureStream = video?.captureStream || video?.webkitCaptureStream;
    if (!window.MediaRecorder || (isPhoneCamera ? !phoneLive.remoteStream : !captureStream)) {
      setRecordingError('This browser cannot record the active feed locally.');
      return;
    }
    try {
      const stream = isPhoneCamera ? phoneLive.remoteStream : captureStream.call(video);
      const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const extension = mimeType?.includes('mp4') ? 'mp4' : 'webm';
      recordedChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data?.size) recordedChunksRef.current.push(event.data); };
      recorder.onerror = () => { setRecording(false); setRecordingError('The browser could not record this feed.'); };
      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || mimeType || 'video/webm' });
        recordedChunksRef.current = [];
        if (!blob.size) return;
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = `${(camera.name || 'icanera-camera').replace(/[^a-z0-9_-]+/gi, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(href), 30000);
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
    } catch (error) {
      setRecordingError(error?.message || 'Could not start a local recording.');
    }
  };

  useEffect(() => () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }, []);

  return (
    <article ref={cardRef} tabIndex={0} data-camera-tile="true" className={`relative overflow-hidden rounded-2xl border border-white/10 bg-black shadow-xl outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${wide ? 'h-[calc(100dvh-8rem)] min-h-[320px]' : 'aspect-video'}`}>
      {(camera.playback_mode === 'iframe' || camera.playbackMode === 'iframe') && !error ? (
        <iframe src={visible ? camera.url : undefined} title={`${camera.name} live stream`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full border-0" />
      ) : !error ? (
        <video
          ref={videoRef}
          src={!isPhoneCamera && visible ? camera.url : undefined}
          autoPlay
          muted={muted}
          playsInline
          loop
          preload={visible ? 'metadata' : 'none'}
          onError={() => { if (!isPhoneCamera) setError(true); }}
          className="absolute inset-0 h-full w-full object-cover"
          aria-label={camera.name}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-950 to-slate-800 px-4 text-center text-white">
          <Camera className="h-8 w-8 text-cyan-300" />
          <p className="text-sm font-semibold">This camera stream is unavailable</p>
          {camera.url && <a href={camera.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-cyan-200 underline">Open stream <ExternalLink className="h-3 w-3" /></a>}
        </div>
      )}
      {isPhoneCamera && !phoneLive.remoteStream && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-950/90 via-indigo-950/85 to-slate-900/90 px-5 text-center text-white">
        <Camera className="h-8 w-8 text-cyan-300" />
        <p className="text-sm font-semibold">{phoneLive.role === 'watching' ? 'Connecting to phone camera…' : 'Phone camera is offline'}</p>
        <p className="text-[10px] text-slate-300">The paired phone must have its camera page open and live.</p>
      </div>}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/45 via-transparent to-black/75" />
      <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3">
        <span className="inline-flex min-w-0 items-center gap-2 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur">
          <Camera className="h-3.5 w-3.5 flex-shrink-0 text-cyan-300" />
          <span className="truncate">{camera.name}</span>
        </span>
        <div className="flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wide text-white ${isPhoneCamera && !phoneLive.remoteStream ? 'bg-slate-700/90' : 'bg-red-600/90'}`}><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> {isPhoneCamera && !phoneLive.remoteStream ? 'Waiting' : 'Live'}</span>
          {onToggleWide && <button type="button" onClick={onToggleWide} className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-black/65 px-2.5 text-[10px] font-bold text-white backdrop-blur hover:bg-black/85" aria-label={wide ? 'Return to camera grid' : `Open ${camera.name} wide`} title={wide ? 'Back to grid' : 'Open wide'}>{wide ? <LayoutGrid className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}<span className="hidden min-[380px]:inline">{wide ? 'All cameras' : 'Wide'}</span></button>}
        </div>
      </div>
      {!error && !isEmbed && (
        <button type="button" onClick={toggleSound} className={`absolute bottom-3 right-3 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur ${soundBlocked ? 'ring-2 ring-amber-300 shadow-[0_0_12px_rgba(252,211,77,.6)]' : ''}`} aria-label={soundBlocked ? `Autoplay is muted; turn on sound for ${camera.name}` : muted ? `Turn on sound for ${camera.name}` : `Mute ${camera.name}`} title={soundBlocked ? 'Tap to enable sound after autoplay was blocked' : muted ? 'Turn sound on' : 'Mute'}>
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
      )}
      {recordingAllowed && !isEmbed && <button type="button" onClick={toggleLocalRecording} disabled={!visible || (isPhoneCamera && !phoneLive.remoteStream)} className={`absolute bottom-3 right-14 inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 text-[10px] font-bold text-white backdrop-blur disabled:cursor-not-allowed disabled:opacity-40 ${recording ? 'bg-rose-600/90' : 'bg-black/60 hover:bg-black/80'}`} aria-label={recording ? `Stop and save ${camera.name} locally` : `Record ${camera.name} locally`}>
        <Save className="h-3.5 w-3.5" />{recording ? 'Stop & save' : 'Record locally'}
      </button>}
      {recordingError && <p role="status" className="absolute bottom-14 right-3 max-w-[80%] rounded-lg bg-black/80 px-2.5 py-1.5 text-[9px] text-amber-200">{recordingError}</p>}
    </article>
  );
};

const PublicCameraSharePage = ({ shareToken }) => {
  const [page, setPage] = useState(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [lockedUntil, setLockedUntil] = useState(null);
  const [focusedCameraId, setFocusedCameraId] = useState('');
  const viewRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    getCameraShareAccess(shareToken).then((result) => {
      if (cancelled) return;
      if (!result.success || !result.data) {
        setUnavailable(true);
        return;
      }
      const data = result.data;
      if (data.status === 'ok') setPage(data);
      else if (data.status === 'password_required') {
        setNeedsPassword(true);
        setPage({ title: data.title, layout: data.layout, expires_at: data.expires_at });
      } else if (data.status === 'locked') {
        setNeedsPassword(true);
        setLockedUntil(data.locked_until);
        setPage({ title: data.title, layout: data.layout, expires_at: data.expires_at });
      } else setUnavailable(true);
    }).catch(() => setUnavailable(true)).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [shareToken]);

  useEffect(() => {
    if (page?.camera_sources && !needsPassword && !unavailable) {
      viewRef.current?.focus({ preventScroll: true });
    }
  }, [page, needsPassword, unavailable]);

  const submitPassword = async (event) => {
    event.preventDefault();
    setPasswordError('');
    setVerifying(true);
    const result = await verifyCameraSharePassword(shareToken, password);
    setVerifying(false);
    if (!result.success || !result.data) {
      setPasswordError(result.error || 'Could not verify the password. Try again.');
      return;
    }
    if (result.data.status === 'ok') {
      setPage(result.data);
      setNeedsPassword(false);
      setPassword('');
    } else if (result.data.status === 'locked') {
      setLockedUntil(result.data.locked_until);
      setPasswordError('Too many attempts. Try again after the lock expires.');
    } else if (result.data.status === 'unavailable') {
      setUnavailable(true);
    } else {
      setPasswordError('That password did not match. Try again.');
    }
  };

  const isExpired = lockedUntil && new Date(lockedUntil) > new Date();
  const formattedExpiry = expirationLabel(page?.expires_at);
  const cameras = Array.isArray(page?.camera_sources) ? page.camera_sources : [];
  const focusedCamera = cameras.find((camera) => camera.id === focusedCameraId);

  if (loading) {
    return <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-sm text-slate-300"><span className="animate-pulse">Opening camera view…</span></main>;
  }

  if (unavailable) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-5 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-900 p-7 text-center shadow-2xl">
          <Camera className="mx-auto h-10 w-10 text-slate-500" />
          <h1 className="mt-4 text-xl font-bold">This camera page is unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">The link may have expired, been revoked, or the owner may have removed it.</p>
        </section>
      </main>
    );
  }

  if (needsPassword || !page?.camera_sources) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950 p-5 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-900 p-6 shadow-2xl sm:p-8">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-cyan-400/10 text-cyan-300"><LockKeyhole className="h-7 w-7" /></div>
          <p className="mt-5 text-center text-[11px] font-bold uppercase tracking-[0.2em] text-cyan-300">Private camera view</p>
          <h1 className="mt-2 text-center text-2xl font-bold">{page?.title || 'Camera view'}</h1>
          <p className="mt-2 text-center text-sm text-slate-400">Enter the PIN provided separately by the owner to view these live feeds.</p>
          {formattedExpiry && <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-slate-500"><Clock3 className="h-3.5 w-3.5" /> Link expires {formattedExpiry}</p>}
          <form onSubmit={submitPassword} className="mt-6 space-y-3">
            <label className="sr-only" htmlFor="camera-share-password">Camera PIN</label>
            <input id="camera-share-password" autoComplete="current-password" type="password" inputMode="numeric" required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Camera view PIN" disabled={Boolean(isExpired) || verifying} className="w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400/60 disabled:opacity-50" />
            {passwordError && <p role="alert" className="text-sm text-rose-300">{passwordError}</p>}
            {isExpired && <p role="status" className="text-sm text-amber-200">Try again after {expirationLabel(lockedUntil)}.</p>}
            <button type="submit" disabled={Boolean(isExpired) || verifying || !password} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-wait disabled:opacity-50">{verifying ? 'Checking…' : 'Unlock camera view'}</button>
          </form>
          <p className="mt-5 flex items-center justify-center gap-1.5 text-[10px] text-slate-500"><ShieldCheck className="h-3.5 w-3.5" /> The password is verified securely. Camera video is not stored by IcanEra.</p>
        </section>
      </main>
    );
  }

  const handleRemoteKeys = (event) => {
    const scrollNode = viewRef.current;
    if (!scrollNode) return;
    if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) {
      const tiles = Array.from(scrollNode.querySelectorAll('[data-camera-tile]'));
      if (!tiles.length) return;
      event.preventDefault();
      const currentTile = document.activeElement?.closest?.('[data-camera-tile]');
      const currentIndex = tiles.indexOf(currentTile);
      const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
      const nextIndex = currentIndex < 0 ? 0 : (currentIndex + (forward ? 1 : -1) + tiles.length) % tiles.length;
      tiles[nextIndex].focus();
      tiles[nextIndex].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      return;
    }
    if (event.key === 'Enter' && event.target.matches?.('article[data-camera-tile]')) {
      const video = event.target.querySelector('video');
      if (video?.requestFullscreen) {
        event.preventDefault();
        Promise.resolve(video.requestFullscreen()).catch(() => {});
      }
    }
  };
  return (
    <main className="relative z-[41] isolate min-h-screen bg-[#080b14] text-white">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[#080b14]/90 px-4 py-3 backdrop-blur-xl sm:px-6">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-cyan-300"><Radio className="h-3.5 w-3.5" /> Live camera view</p>
            <h1 className="mt-0.5 truncate text-base font-bold sm:text-xl">{page.title || 'Camera view'}</h1>
            <p className="mt-0.5 text-[9px] text-slate-500 sm:text-[10px]">All selected cameras appear together. Use Wide to focus one camera, or the speaker control for voice.</p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2 text-[10px] text-slate-400 sm:text-xs">
            <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1.5"><Camera className="h-3.5 w-3.5" /> {cameras.length}</span>
            <span title="All cameras in grid"><LayoutGrid className="h-4 w-4" /></span>
          </div>
        </div>
      </header>

      {formattedExpiry && <p className="mx-auto flex max-w-7xl items-center gap-1.5 px-4 pt-3 text-[10px] text-slate-500 sm:px-6"><Clock3 className="h-3 w-3" /> Shared link expires {formattedExpiry}</p>}

      {cameras.length === 0 ? (
        <div className="mx-auto mt-12 max-w-xl px-5 text-center text-sm text-slate-400">The owner did not include any camera feeds in this view.</div>
      ) : focusedCamera ? (
        <section ref={viewRef} tabIndex={0} onKeyDown={handleRemoteKeys} aria-label="Wide camera view" className="mx-auto max-w-[1800px] p-2 outline-none sm:p-6">
          <PublicCameraTile key={`wide:${focusedCamera.id}`} camera={focusedCamera} wide onToggleWide={() => setFocusedCameraId('')} />
        </section>
      ) : (
        <section ref={viewRef} tabIndex={0} onKeyDown={handleRemoteKeys} aria-label="Camera grid. Use arrow keys to move between cameras." className="mx-auto grid max-w-[1800px] grid-cols-2 gap-2 p-2 outline-none sm:gap-4 sm:p-6 xl:grid-cols-3">
          {cameras.map((camera) => <PublicCameraTile key={camera.id} camera={camera} onToggleWide={() => setFocusedCameraId(camera.id)} />)}
        </section>
      )}

      <footer className="border-t border-white/10 px-4 py-4 text-center text-[10px] leading-relaxed text-slate-500">Live streams play in your browser. When the owner allows it, use Record locally on an individual feed to download a clip to this device. IcanEra does not upload or retain those recordings.</footer>
    </main>
  );
};

export default PublicCameraSharePage;
