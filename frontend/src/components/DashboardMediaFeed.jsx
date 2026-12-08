import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera, Check, ChevronDown, ChevronUp, Monitor, PlayCircle, ExternalLink, Eye, Globe, LayoutGrid, Maximize2, Mic, MicOff,
  Plus, Radio, Save, ScrollText, Share2, Smartphone, Trash2, Video, VideoOff, Volume2, VolumeX, X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getPitchFlowFeed } from '../services/pitchingService';
import DashboardUpdatesCard from './DashboardUpdatesCard';
import { createCameraSharePage, listCameraSharePages, revokeCameraSharePage } from '../services/cameraShareService';
import useCommunityLive from '../hooks/useCommunityLive';
import { createPhoneCameraPublisherToken, createPhoneCameraPublisherUrl, phoneCameraScopeFromToken } from '../services/phoneCameraService';
import { QRCodeSVG } from 'qrcode.react';

const CAMERA_STORAGE_KEY = 'ican_dashboard_cameras_v1';
const MEDIA_ITEM_HEIGHT = 'clamp(220px, 70vw, 430px)';

const readCameraSources = (userId) => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`${CAMERA_STORAGE_KEY}:${userId || 'guest'}`);
    const value = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value.filter((item) => item?.id && (item?.url || (item?.sourceType === 'phone-live' && item?.liveScope && item?.publisherToken))) : [];
  } catch (_) {
    return [];
  }
};

const saveCameraSources = (userId, sources) => {
  try {
    window.localStorage.setItem(`${CAMERA_STORAGE_KEY}:${userId || 'guest'}`, JSON.stringify(sources));
  } catch (error) {
    console.warn('[DashboardMediaFeed] Camera list could not be saved on this device:', error);
  }
};

const safeHttpsUrl = (value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch (_) {
    return false;
  }
};

const getScreenMirroringHelp = () => {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  const platform = typeof navigator === 'undefined' ? '' : navigator.userAgentData?.platform || navigator.platform || '';
  const isIPad = typeof navigator !== 'undefined' && /Mac/i.test(platform) && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/i.test(userAgent) || isIPad) {
    return 'iPhone or iPad: open Control Center and tap Screen Mirroring, or choose AirPlay from the video controls. A compatible HDMI adapter also works.';
  }
  if (/Android/i.test(userAgent)) {
    return 'Android: open Quick Settings and choose Cast or Smart View. You can also open the viewing link in the TV browser or connect by HDMI if your phone supports video output.';
  }
  if (/Mac/i.test(platform)) {
    return 'Mac: open Control Center and choose Screen Mirroring for an AirPlay display. For Chromecast, use Chrome’s Cast menu.';
  }
  if (/Win/i.test(platform)) {
    return 'Windows: press Win+K to choose a wireless display, or use Chrome’s Cast menu for a Chromecast or compatible TV.';
  }
  return 'Try AirPlay, Cast, Smart View, or Screen Mirroring from your device’s quick settings. You can also open the viewing link in the TV browser or connect by HDMI.';
};

const FeedEntry = ({ entry, active, muted, soundBlocked, sideBySide, onToggleMute, onAutoplayBlocked, onPlaybackStarted, onNext, onOpenContent, onOpenViewer, liveState, liveStageRef }) => {
  const videoRef = useRef(null);
  const phoneViewerIdRef = useRef(`phone-camera-viewer-${Math.random().toString(36).slice(2, 12)}`);
  const attemptedPhoneStreamRef = useRef('');
  const phoneRetryCountRef = useRef(0);
  const [mediaError, setMediaError] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [portraitVideo, setPortraitVideo] = useState(false);
  const [previewTimedOut, setPreviewTimedOut] = useState(false);
  const [videoRetry, setVideoRetry] = useState(0);
  const isPhoneCamera = entry.type === 'camera' && entry.sourceType === 'phone-live';
  const phoneLive = useCommunityLive({
    selfId: phoneViewerIdRef.current,
    selfName: 'Camera viewer',
    canBroadcast: false,
    scope: active && isPhoneCamera && /^camera-phone:[a-f0-9]{64}$/.test(entry.liveScope || '') ? entry.liveScope : '',
  });
  useEffect(() => {
    if (!active || !isPhoneCamera) {
      if (phoneLive.role === 'watching') phoneLive.stopWatching();
      attemptedPhoneStreamRef.current = '';
      phoneRetryCountRef.current = 0;
      return;
    }
    const streams = [...phoneLive.liveStreams].sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
    const stream = streams[streams.length - 1];
    if (phoneLive.role === 'watching') {
      if (stream?.streamId && phoneLive.activeStream?.streamId !== stream.streamId) {
        attemptedPhoneStreamRef.current = '';
        phoneLive.stopWatching();
      }
      return;
    }
    if (phoneLive.role !== 'idle') return;
    if (!stream?.streamId) return;
    if (attemptedPhoneStreamRef.current !== stream.streamId) {
      attemptedPhoneStreamRef.current = stream.streamId;
      phoneRetryCountRef.current = 0;
      phoneLive.watch(stream.streamId);
      return;
    }
    if ((phoneLive.error || phoneLive.endReason) && phoneRetryCountRef.current < 3) {
      const retryDelay = Math.min(1000 * (2 ** phoneRetryCountRef.current), 8000);
      const retryTimer = window.setTimeout(() => {
        phoneRetryCountRef.current += 1;
        phoneLive.watch(stream.streamId);
      }, retryDelay);
      return () => window.clearTimeout(retryTimer);
    }
  }, [active, isPhoneCamera, phoneLive.liveStreams, phoneLive.role, phoneLive.activeStream?.streamId, phoneLive.error, phoneLive.endReason, phoneLive.stopWatching, phoneLive.watch]);

  const retryPhoneCamera = () => {
    phoneRetryCountRef.current = 0;
    const streams = [...phoneLive.liveStreams].sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
    const stream = streams[streams.length - 1];
    if (!stream?.streamId) return;
    attemptedPhoneStreamRef.current = stream.streamId;
    phoneLive.watch(stream.streamId);
  };
  const effectiveLiveState = isPhoneCamera ? phoneLive : liveState;
  const liveStream = effectiveLiveState?.role === 'broadcasting' ? effectiveLiveState.localStream : effectiveLiveState?.remoteStream;
  const displayName = entry.title || (entry.type === 'camera' ? entry.name : 'Community update');
  const isEmbed = entry.type === 'camera' && entry.playbackMode === 'iframe';
  const isVideo = ['pitch', 'status-video', 'camera', 'community-live'].includes(entry.type) && !isEmbed;
  const preserveVideoFrame = entry.type === 'pitch' || entry.type === 'status-video' || portraitVideo;
  const isLive = entry.type === 'community-live';

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active) liveStageRef.current = video;
    else if (liveStageRef.current === video) liveStageRef.current = null;
    const playVideo = () => {
      try {
        const playback = video.play();
        if (playback?.then) playback.then(() => {
          if (active && !muted) onPlaybackStarted?.();
        }).catch((error) => {
          if (active && !muted && error?.name === 'NotAllowedError') onAutoplayBlocked?.();
        });
      } catch (error) {
        if (active && !muted && error?.name === 'NotAllowedError') onAutoplayBlocked?.();
      }
    };
    if (entry.type === 'community-live') {
      video.srcObject = liveStream || null;
      if (active && liveStream) playVideo();
      else video.pause();
      return;
    }
    if (isPhoneCamera) {
      video.srcObject = phoneLive.remoteStream || null;
      if (active && phoneLive.remoteStream) playVideo();
      else video.pause();
      return;
    }
    if (active) playVideo();
    else video.pause();
  }, [active, entry.type, entry.url, muted, videoRetry, isPhoneCamera, phoneLive.remoteStream, liveState?.localStream, liveState?.remoteStream, liveState?.role, liveStageRef, liveStream, onAutoplayBlocked, onPlaybackStarted]);

  useEffect(() => {
    setMediaError(false);
    setVideoReady(false);
    setPortraitVideo(false);
    setPreviewTimedOut(false);
  }, [entry.id]);

  const markDecodedFrame = (event) => {
    const video = event.currentTarget;
    // Keep the thumbnail visible through black intro frames and reveal the
    // video after playback has actually advanced.
    if (video.videoWidth > 0 && video.videoHeight > 0 && (video.currentTime >= 0.75 || (video.duration > 0 && video.duration <= 0.75))) {
      setVideoReady(true);
    }
  };

  useEffect(() => {
    if (!active || !isVideo || videoReady || mediaError) return undefined;
    const timer = window.setTimeout(() => setPreviewTimedOut(true), 10000);
    return () => window.clearTimeout(timer);
  }, [active, entry.id, isVideo, videoReady, mediaError, videoRetry]);

  useEffect(() => {
    if (!active || entry.type === 'pitch' || entry.type === 'status-video' || entry.type === 'camera' || entry.type === 'community-live') return undefined;
    const timer = window.setTimeout(onNext, 8000);
    return () => window.clearTimeout(timer);
  }, [active, entry.type, entry.id, onNext]);

  return (
    <article
      onClick={(event) => {
        if (!onOpenViewer || event.target.closest('button, a, input, select, iframe, [role="dialog"]')) return;
        onOpenViewer();
      }}
      className={`relative h-full w-full snap-start overflow-hidden bg-black text-white ${onOpenViewer ? 'cursor-pointer' : ''}`}
    >
      {isEmbed && active && !mediaError ? (
        <iframe src={entry.url} title={`${displayName} live stream`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full border-0" />
      ) : isVideo && !mediaError && (!isLive || liveStream) && (!isPhoneCamera || liveStream) ? (
        <>
          {entry.poster && !videoReady && <img src={entry.poster} alt="" className={`absolute inset-0 h-full w-full ${preserveVideoFrame ? 'bg-black object-contain' : 'object-cover'}`} />}
          <video
            key={`${entry.id}:${videoRetry}`}
            ref={(element) => {
              videoRef.current = element;
            }}
            src={isLive || entry.type === 'camera' ? entry.url || undefined : entry.url}
            poster={entry.poster || undefined}
            crossOrigin={entry.type === 'camera' ? 'anonymous' : undefined}
            autoPlay={active}
            muted={isLive && liveState?.role === 'broadcasting' ? true : muted}
            loop={entry.type === 'camera'}
            playsInline
            preload={active ? 'auto' : 'none'}
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              setPortraitVideo(video.videoHeight > video.videoWidth);
            }}
            onLoadedData={markDecodedFrame}
            onPlaying={markDecodedFrame}
            onTimeUpdate={markDecodedFrame}
            onCanPlay={(event) => {
              if (active && event.currentTarget.paused) {
                event.currentTarget.play().catch(() => {});
              }
            }}
            onError={(event) => {
              const mediaError = event.currentTarget.error;
              console.warn('[DashboardMediaFeed] Video playback failed', {
                type: entry.type,
                code: mediaError?.code,
                message: mediaError?.message,
              });
              setMediaError(true);
            }}
            onEnded={entry.type === 'pitch' || entry.type === 'status-video' ? onNext : undefined}
            className={`absolute inset-0 h-full w-full transition-opacity duration-300 ${preserveVideoFrame ? 'bg-black object-contain' : 'object-cover'} ${entry.poster && !videoReady ? 'opacity-0' : 'opacity-100'}`}
            aria-label={displayName}
          />
        </>
      ) : entry.url && !mediaError && !isEmbed ? (
        <img
          src={entry.url}
          alt={displayName}
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setMediaError(true)}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-hidden bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-950 px-2 text-center">
          {mediaError && entry.poster && <img src={entry.poster} alt="" className={`absolute inset-0 h-full w-full ${entry.type === 'pitch' || entry.type === 'status-video' ? 'object-contain' : 'object-cover'}`} />}
          {isLive ? <Radio className={`relative z-10 ${sideBySide ? 'h-6 w-6' : 'h-8 w-8'} text-rose-400`} /> : entry.type === 'camera' ? <Camera className={`relative z-10 ${sideBySide ? 'h-6 w-6' : 'h-8 w-8'} text-cyan-300`} /> : <PlayCircle className={`relative z-10 ${sideBySide ? 'h-6 w-6' : 'h-8 w-8'} text-violet-300`} />}
          <p className={`relative z-10 font-semibold ${sideBySide ? 'text-[9px]' : 'text-sm'}`}>{mediaError ? 'Video could not be loaded · showing preview image' : isLive ? 'Connecting to Community Live…' : isPhoneCamera ? (phoneLive.role === 'watching' ? 'Connecting to phone camera…' : 'Phone camera is offline') : displayName}</p>
          {isPhoneCamera && !mediaError && <p className="relative z-10 max-w-[15rem] text-[10px] text-white/60">{phoneLive.liveStreams.length > 0 ? 'Connecting to the paired phone camera.' : 'Start live on the paired phone and its camera will appear here.'}</p>}
          {isPhoneCamera && phoneLive.error && <p role="status" className="relative z-10 max-w-[16rem] text-[10px] text-amber-200">{phoneLive.error}</p>}
          {isPhoneCamera && active && phoneLive.role === 'idle' && phoneLive.liveStreams.length > 0 && phoneRetryCountRef.current >= 3 && <button type="button" onClick={retryPhoneCamera} className="relative z-10 rounded-full bg-cyan-500/80 px-3 py-1.5 text-[10px] font-semibold text-white">Reconnect camera</button>}
          {mediaError && entry.type === 'camera' && <a className="relative z-10 inline-flex items-center gap-1 text-[9px] text-cyan-200 underline sm:text-xs" href={entry.url} target="_blank" rel="noreferrer">Open stream <ExternalLink className="h-3 w-3" /></a>}
          {mediaError && isVideo && <button type="button" onClick={() => { setMediaError(false); setVideoReady(false); setPreviewTimedOut(false); setVideoRetry((count) => count + 1); }} className="relative z-10 rounded-full bg-black/60 px-2 py-1 text-[9px] font-semibold text-white">Retry video</button>}
          {mediaError && onOpenContent && <button type="button" onClick={onOpenContent} className="relative z-10 rounded-full bg-black/60 px-2 py-1 text-[8px] font-semibold text-white">Open {entry.type === 'pitch' ? 'Pitchin' : 'video options'}</button>}
        </div>
      )}

      {isVideo && (!isLive || liveStream) && (!isPhoneCamera || liveStream) && !videoReady && !mediaError && !previewTimedOut && (
        <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center px-3 text-white">
          <div className="relative flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-2 text-center shadow-lg backdrop-blur">
            <PlayCircle className={`${sideBySide ? 'h-6 w-6' : 'h-8 w-8'} text-white/85`} />
            <span className={`${sideBySide ? 'text-[8px]' : 'text-xs'} font-semibold text-white/90`}>{previewTimedOut ? 'Video preview is taking longer to load' : isLive ? 'Connecting to live video…' : 'Loading video…'}</span>
            {previewTimedOut && onOpenContent && <button type="button" onClick={onOpenContent} className="rounded-full bg-black/60 px-2 py-1 text-[8px] font-semibold text-white">Open {entry.type === 'pitch' ? 'Pitchin' : 'video options'}</button>}
          </div>
        </div>
      )}

      {isVideo && (!isLive || liveStream) && (!isPhoneCamera || liveStream) && !videoReady && !mediaError && previewTimedOut && (
        <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center px-3">
          <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-black/60 px-3 py-2 text-[10px] font-semibold text-white shadow-lg backdrop-blur">
            <span>Waiting for video frames</span>
            <button type="button" onClick={() => { setPreviewTimedOut(false); setVideoRetry((count) => count + 1); }} className="rounded-full bg-white/15 px-2 py-1 text-cyan-100 hover:bg-white/25">Retry</button>
          </div>
        </div>
      )}

      {entry.type !== 'pitch' && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/70 to-transparent" />}
      <div className="absolute inset-x-0 top-0 z-20 flex items-center justify-between p-2 sm:p-3">
        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 font-bold uppercase tracking-wider backdrop-blur-md ${sideBySide ? 'text-[8px]' : 'text-[10px]'} ${isLive ? 'bg-red-600/90 text-white' : entry.type === 'camera' ? 'bg-slate-950/65 text-cyan-100' : 'bg-slate-950/60 text-white'}`}>
          {isLive ? <><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> Live</> : entry.type === 'camera' ? <><Camera className="h-3 w-3" /> Camera</> : entry.type === 'pitch' ? 'Pitchin' : entry.type === 'empty' ? 'For You' : 'Update'}
        </span>
        {isLive && <span className={`inline-flex items-center gap-1 rounded-full bg-black/50 px-2 py-1 text-white ${sideBySide ? 'text-[8px]' : 'text-[10px]'}`}><Eye className="h-3 w-3" /> {liveState?.viewerCount || entry.viewerCount || 0}</span>}
      </div>

      {(entry.type === 'camera' || entry.type === 'community-live') && onOpenViewer && (
        <button type="button" onClick={onOpenViewer} className={`absolute right-2 top-10 z-30 inline-flex min-h-8 items-center gap-1.5 rounded-full px-2.5 text-[10px] font-semibold text-white backdrop-blur hover:bg-black/80 ${isLive ? 'bg-rose-600/80' : 'bg-black/65'}`} aria-label={`Open ${displayName} in the Pitchin feed`}>
          <PlayCircle className="h-3.5 w-3.5 text-cyan-100" /> Watch
        </button>
      )}

      <div className={`absolute inset-x-0 bottom-0 z-20 p-3 sm:p-4 ${sideBySide ? 'pr-10' : ''}`}>
        <div className="min-w-0">
          <p className={`line-clamp-2 break-words font-bold leading-snug drop-shadow ${sideBySide ? 'text-[10px]' : 'text-sm sm:text-base'}`}>{displayName}</p>
          {entry.subtitle && <p className={`mt-0.5 line-clamp-1 text-white/75 drop-shadow ${sideBySide ? 'text-[8px]' : 'text-[11px] sm:text-xs'}`}>{entry.subtitle}</p>}
          {!sideBySide && (entry.type === 'pitch' || entry.type === 'status-video' || entry.type === 'status-image') && onOpenContent && (
            <button type="button" onClick={onOpenContent} className="mt-2 flex h-8 items-center gap-1 rounded-full bg-black/55 px-2.5 text-[10px] font-semibold text-white backdrop-blur" aria-label="Choose whether to watch on phone or TV">Watch</button>
          )}
        </div>
      </div>

      <div className="absolute bottom-3 right-2 z-30 flex flex-col gap-1.5 sm:right-3">
        {(entry.type === 'pitch' || entry.type === 'status-video' || (entry.type === 'camera' && !isPhoneCamera && !isEmbed) || (isLive && liveState?.role === 'watching')) && (
          <button type="button" onClick={onToggleMute} className={`flex h-8 w-8 items-center justify-center rounded-full bg-black/30 text-white/90 backdrop-blur transition-colors hover:bg-black/55 hover:text-white ${soundBlocked ? 'ring-2 ring-amber-300 shadow-[0_0_12px_rgba(252,211,77,.6)]' : ''}`} aria-label={soundBlocked ? 'Autoplay is muted; tap to enable sound' : muted ? 'Turn sound on' : 'Mute'} title={soundBlocked ? 'Tap to enable sound after autoplay was blocked' : muted ? 'Turn sound on' : 'Mute'}>
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        )}
        {isLive && liveState?.role === 'watching' && (
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('ican-open-community-live'))} className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur" aria-label="Open live chat"><Radio className="h-4 w-4" /></button>
        )}
      </div>
    </article>
  );
};

const CameraGridTile = ({ camera, active, wide = false, onOpenWide }) => {
  const cardRef = useRef(null);
  const videoRef = useRef(null);
  const recorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const phoneViewerIdRef = useRef(`camera-grid-viewer-${camera.id}-${Math.random().toString(36).slice(2, 10)}`);
  const attemptedStreamRef = useRef('');
  const retryCountRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const [visible, setVisible] = useState(false);
  const [muted, setMuted] = useState(true);
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState('');
  const isPhoneCamera = camera.sourceType === 'phone-live';
  const phoneLive = useCommunityLive({
    selfId: phoneViewerIdRef.current,
    selfName: `${camera.name || 'Camera'} viewer`,
    canBroadcast: false,
    scope: active && visible && isPhoneCamera && /^camera-phone:[a-f0-9]{64}$/.test(camera.liveScope || '') ? camera.liveScope : '',
  });

  useEffect(() => {
    const node = cardRef.current;
    if (!active) {
      setVisible(false);
      return undefined;
    }
    if (!node) return undefined;
    if (!('IntersectionObserver' in window)) {
      setVisible(true);
      return undefined;
    }
    const root = node.parentElement?.closest('[data-camera-grid-scroll]') || null;
    const observer = new IntersectionObserver((entries) => setVisible(Boolean(entries[0]?.isIntersecting)), { root, threshold: 0.12 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    if (!active || !visible || !isPhoneCamera) {
      if (phoneLive.role === 'watching') phoneLive.stopWatching();
      attemptedStreamRef.current = '';
      retryCountRef.current = 0;
      return undefined;
    }

    const streams = [...phoneLive.liveStreams].sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
    const stream = streams[streams.length - 1];
    if (phoneLive.role === 'watching') {
      if (stream?.streamId && phoneLive.activeStream?.streamId !== stream.streamId) {
        attemptedStreamRef.current = '';
        phoneLive.stopWatching();
      }
      return undefined;
    }
    if (phoneLive.role !== 'idle') return undefined;
    if (!stream?.streamId) {
      attemptedStreamRef.current = '';
      return undefined;
    }
    if (attemptedStreamRef.current !== stream.streamId) {
      attemptedStreamRef.current = stream.streamId;
      retryCountRef.current = 0;
      phoneLive.watch(stream.streamId);
      return undefined;
    }
    if ((phoneLive.error || phoneLive.endReason) && retryCountRef.current < 3) {
      const retryTimer = window.setTimeout(() => {
        retryCountRef.current += 1;
        attemptedStreamRef.current = '';
        setRetryTick((tick) => tick + 1);
      }, Math.min(1000 * (2 ** retryCountRef.current), 8000));
      return () => window.clearTimeout(retryTimer);
    }
    return undefined;
  }, [active, visible, isPhoneCamera, phoneLive.liveStreams, phoneLive.role, phoneLive.activeStream?.streamId, phoneLive.error, phoneLive.endReason, phoneLive.stopWatching, phoneLive.watch, retryTick]);

  useEffect(() => {
    if (!isPhoneCamera) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    video.srcObject = phoneLive.remoteStream || null;
    if (active && visible && phoneLive.remoteStream) video.play().catch(() => {});
    else video.pause();
    return undefined;
  }, [active, visible, isPhoneCamera, phoneLive.remoteStream]);

  useEffect(() => {
    setMediaError(false);
  }, [camera.id]);

  useEffect(() => () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }, []);

  const isPhoneLive = Boolean(phoneLive.remoteStream);
  const phoneStatus = phoneLive.error ? 'Connection issue' : phoneLive.liveStreams.length ? 'Connecting' : 'Waiting for phone';
  const status = isPhoneCamera ? (isPhoneLive ? 'Live' : phoneStatus) : mediaError ? 'Unavailable' : 'Live feed';
  const canRecord = (isPhoneCamera && isPhoneLive) || (!isPhoneCamera && visible && camera.playbackMode !== 'iframe' && Boolean(camera.url));
  const toggleLocalRecording = () => {
    setRecordingError('');
    if (recording && recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    const video = videoRef.current;
    const captureStream = video?.captureStream || video?.webkitCaptureStream;
    if (!window.MediaRecorder || (!isPhoneCamera && !captureStream)) {
      setRecordingError('Local recording is not available in this browser.');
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

  return (
    <article ref={cardRef} className={`group relative isolate overflow-hidden rounded-xl border border-white/10 bg-black text-white shadow-lg ${wide ? 'h-full w-full rounded-none border-0' : 'aspect-video min-h-[130px]'}`}>
      {isPhoneCamera ? (
        <>
          <video ref={videoRef} autoPlay muted={muted} playsInline className={`absolute inset-0 h-full w-full ${wide ? 'object-contain' : 'object-cover'} ${isPhoneLive ? 'block' : 'hidden'}`} />
          {!isPhoneLive && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 px-3 text-center">
            <Smartphone className="h-6 w-6 text-violet-300" />
            <span className="text-[10px] font-semibold text-slate-200">{phoneStatus}</span>
            {phoneLive.error && <span className="line-clamp-2 text-[9px] text-rose-200">{phoneLive.error}</span>}
          </div>}
        </>
      ) : camera.playbackMode === 'iframe' ? (
        <iframe src={active && visible ? camera.url : undefined} title={`${camera.name} live camera`} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full border-0 bg-black" />
      ) : (
        <video ref={videoRef} src={active && visible ? camera.url : undefined} autoPlay={active && visible} muted={muted} playsInline controls={wide} preload={active && visible ? 'auto' : 'none'} onError={() => setMediaError(true)} className={`absolute inset-0 h-full w-full ${wide ? 'object-contain' : 'object-cover'}`} />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/40 via-transparent to-black/75" />
      <div className="absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-2.5">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-bold uppercase tracking-wide ${status === 'Live' || status === 'Live feed' ? 'bg-rose-600/85 text-white' : 'bg-slate-950/75 text-slate-200'}`}>
          {(status === 'Live' || status === 'Live feed') && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />}{status}
        </span>
        <div className="flex items-center gap-1">
          {camera.playbackMode !== 'iframe' && <button type="button" onClick={() => { const nextMuted = !muted; setMuted(nextMuted); if (videoRef.current) videoRef.current.muted = nextMuted; }} className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur hover:bg-black/85" aria-label={muted ? `Turn on sound for ${camera.name}` : `Mute ${camera.name}`} title={muted ? 'Turn sound on' : 'Mute'}>
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>}
          {canRecord && <button type="button" onClick={toggleLocalRecording} className={`inline-flex h-7 items-center gap-1 rounded-full px-2 text-[9px] font-bold text-white backdrop-blur ${recording ? 'bg-rose-600/90' : 'bg-black/65 hover:bg-black/85'}`} aria-label={recording ? `Stop and save ${camera.name} locally` : `Record ${camera.name} locally`}>
            <Save className="h-3 w-3" /><span className="hidden min-[440px]:inline">{recording ? 'Stop' : 'Record'}</span>
          </button>}
          {!wide && <button type="button" onClick={() => onOpenWide(camera.id)} className="inline-flex h-7 items-center gap-1 rounded-full bg-black/65 px-2 text-[9px] font-bold text-white backdrop-blur hover:bg-black/85" aria-label={`Open ${camera.name} wide`}>
            <Maximize2 className="h-3 w-3" /><span className="hidden min-[440px]:inline">Open wide</span>
          </button>}
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 z-10 p-2.5">
        <p className={`${wide ? 'text-base sm:text-lg' : 'text-[10px] sm:text-xs'} truncate font-bold`}>{camera.name}</p>
        <p className="mt-0.5 truncate text-[9px] text-white/70">{recordingError || (isPhoneCamera ? 'Paired phone camera · save clips to this device' : camera.sourceType === 'internet' ? 'Online camera · save clips to this device' : 'CCTV / NVR feed · save clips to this device')}</p>
      </div>
      {onOpenWide && !wide && <button type="button" onClick={() => onOpenWide(camera.id)} className="absolute inset-0 z-[5] cursor-pointer" aria-label={`Select ${camera.name} camera`} />}
    </article>
  );
};

const DashboardMediaFeed = ({ onOpenPitchin, onOpenStatus, onOpenStatusComposer, updatesRefreshToken, sideBySide = false, concealed = false }) => {
  const { user } = useAuth();
  const userId = user?.id || user?.email || 'guest';
  const publicLiveDiscoveryIdRef = useRef(`pitchin-live-discovery-${Math.random().toString(36).slice(2, 12)}`);
  const publicLiveDiscovery = useCommunityLive({
    selfId: publicLiveDiscoveryIdRef.current,
    selfName: 'Pitchin feed viewer',
    canBroadcast: false,
    scope: 'community',
  });
  const liveStreams = useMemo(() => publicLiveDiscovery.liveStreams.map((stream) => ({ ...stream, scope: 'community' })), [publicLiveDiscovery.liveStreams]);
  const feedRef = useRef(null);
  const activeIndexRef = useRef(0);
  const pitchinViewerFeedRef = useRef(null);
  const pitchinViewerStartIndexRef = useRef(0);
  const recorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const [pitches, setPitches] = useState([]);
  const [cameraSources, setCameraSources] = useState(() => readCameraSources(userId));
  const [shareCameraIds, setShareCameraIds] = useState(() => readCameraSources(userId).map((camera) => camera.id));
  const [cameraGridMode, setCameraGridMode] = useState(() => readCameraSources(userId).length > 0);
  const [cameraWallOpen, setCameraWallOpen] = useState(false);
  const [cameraWallGrid, setCameraWallGrid] = useState(true);
  const [focusedCameraId, setFocusedCameraId] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [pitchinViewerOpen, setPitchinViewerOpen] = useState(false);
  const [pitchinViewerIndex, setPitchinViewerIndex] = useState(0);
  // Start muted so browser autoplay policies allow the first video frame to
  // play in the dashboard card. Viewers can turn sound on with the speaker
  // button after playback has started.
  const [muted, setMuted] = useState(true);
  const [autoplaySoundBlocked, setAutoplaySoundBlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cameraManagerOpen, setCameraManagerOpen] = useState(false);
  const [liveSetupRequested, setLiveSetupRequested] = useState(false);
  const [cameraName, setCameraName] = useState('');
  const [cameraUrl, setCameraUrl] = useState('');
  const [cameraInputType, setCameraInputType] = useState('network');
  const [cameraPlaybackMode, setCameraPlaybackMode] = useState('video');
  const [selectedPhonePairId, setSelectedPhonePairId] = useState('');
  const [cameraError, setCameraError] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState('');
  const [liveState, setLiveState] = useState(null);
  const connectAfterShareRef = useRef(false);
  const [shareTitle, setShareTitle] = useState('Camera view');
  const [shareLayout, setShareLayout] = useState('scroll');
  const [shareVisibility, setShareVisibility] = useState('password');
  const [sharePassword, setSharePassword] = useState('');
  const [shareExpiry, setShareExpiry] = useState('7d');
  const [shareLinks, setShareLinks] = useState([]);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState('');
  const [createdShareUrl, setCreatedShareUrl] = useState('');
  const [createdSharePin, setCreatedSharePin] = useState('');
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [presentationMessage, setPresentationMessage] = useState('');
  const [tvPromptOpen, setTvPromptOpen] = useState(false);
  const [tvPromptMessage, setTvPromptMessage] = useState('');
  const [tvConnected, setTvConnected] = useState(false);
  const [tvPresentationUrl, setTvPresentationUrl] = useState('');
  const [tvTargetId, setTvTargetId] = useState('');
  const tvRemoteCleanupRef = useRef(null);

  useEffect(() => () => tvRemoteCleanupRef.current?.(), []);
  useEffect(() => {
    if (tvPromptOpen) return undefined;
    tvRemoteCleanupRef.current?.();
    tvRemoteCleanupRef.current = null;
    return undefined;
  }, [tvPromptOpen]);

  useEffect(() => {
    let cancelled = false;
    getPitchFlowFeed(16)
      .then((pitchRows) => {
        if (cancelled) return;
        setPitches(Array.isArray(pitchRows) ? pitchRows.filter((pitch) => pitch.video_url) : []);
      })
      .catch((error) => console.warn('[DashboardMediaFeed] Public feed could not load:', error))
      .finally(() => { if (!cancelled) setLoading(false); });
    const refresh = window.setInterval(() => {
      getPitchFlowFeed(16).then((pitchRows) => {
        if (!cancelled) setPitches(Array.isArray(pitchRows) ? pitchRows.filter((pitch) => pitch.video_url) : []);
      }).catch(() => {});
    }, 120000);
    return () => { cancelled = true; window.clearInterval(refresh); };
  }, []);

  useEffect(() => {
    const savedCameras = readCameraSources(userId);
    setCameraSources(savedCameras);
    setShareCameraIds(savedCameras.map((camera) => camera.id));
    setCameraGridMode(savedCameras.length > 0);
  }, [userId]);

  useEffect(() => {
    if (!cameraManagerOpen || !user?.id) return undefined;
    let cancelled = false;
    listCameraSharePages().then((result) => {
      if (!cancelled && result.success) setShareLinks(result.data || []);
    });
    return () => { cancelled = true; };
  }, [cameraManagerOpen, user?.id]);

  useEffect(() => {
    const onLiveState = (event) => setLiveState(event.detail || null);
    window.addEventListener('ican-community-live-state', onLiveState);
    const requestTimer = window.setTimeout(() => window.dispatchEvent(new CustomEvent('ican-request-community-live-state')), 0);
    return () => {
      window.clearTimeout(requestTimer);
      window.removeEventListener('ican-community-live-state', onLiveState);
    };
  }, []);

  const entries = useMemo(() => {
    const result = [];
    if (liveState?.role === 'broadcasting') {
      const isPublicLive = (liveState.scope || 'community') === 'community';
      result.push({ id: `community-live:${liveState.streamId || 'mine'}`, type: 'community-live', title: isPublicLive ? 'You are live to the Community' : 'Your private live stream', subtitle: isPublicLive ? 'Public live video · streamed directly · not saved on a server.' : 'Invite-link live video · streamed directly · not saved on a server.', viewerCount: liveState.viewerCount || 0, streamId: liveState.streamId, scope: liveState.scope || 'community' });
    }
    const pitchEntries = pitches.map((pitch) => ({
      id: `pitch:${pitch.id}`,
      type: 'pitch',
      url: pitch.video_url,
      poster: pitch.thumbnail_url,
      title: pitch.title || pitch.business_name || 'Pitchin video',
      subtitle: pitch.business_name || pitch.category || 'Pitchin community',
      pitchId: pitch.id,
    }));
    const liveEntries = [...liveStreams].sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0)).flatMap((stream) => {
      if (liveState?.role === 'broadcasting' && stream.streamId === liveState.streamId) return [];
      return [{
        id: `community-live:${stream.streamId}`,
        type: 'community-live',
        title: `${stream.broadcasterName || 'Community member'} is live`,
        subtitle: 'Tap to watch the live stream',
        viewerCount: stream.viewerCount || 0,
        streamId: stream.streamId,
        scope: stream.scope || 'community',
      }];
    });
    const cameraEntries = cameraSources.map((camera) => ({
      id: `camera:${camera.id}`,
      type: 'camera',
      url: camera.url,
      name: camera.name,
      title: camera.name,
      sourceType: camera.sourceType || 'network',
      playbackMode: camera.playbackMode || 'video',
      liveScope: camera.liveScope,
      subtitle: camera.sourceType === 'phone-live' ? 'Paired phone camera · no recording' : camera.sourceType === 'internet' ? 'Internet camera · browser viewer link' : 'CCTV / NVR gateway feed · plays only when visible',
    }));
    // Stories have their own rail above this player; mix live streams,
    // pitches, and the user's cameras into the For You stream below.
    const groups = [liveEntries, pitchEntries, cameraEntries];
    const rounds = Math.max(...groups.map((group) => group.length), 0);
    for (let round = 0; round < rounds; round += 1) {
      groups.forEach((group) => { if (group[round]) result.push(group[round]); });
    }
    if (result.length === 0) result.push({ id: 'empty', type: 'empty', title: loading ? 'Loading the community feed…' : 'Your video feed is ready', subtitle: 'Pitchin videos, community lives, and your cameras appear here. Stories are just above.' });
    return result;
  }, [cameraSources, liveState, liveStreams, loading, pitches]);

  useEffect(() => {
    const lastIndex = Math.max(0, entries.length - 1);
    const clampedIndex = Math.min(activeIndex, lastIndex);
    activeIndexRef.current = clampedIndex;
    if (activeIndex !== clampedIndex) setActiveIndex(clampedIndex);
  }, [activeIndex, entries.length]);

  useEffect(() => {
    const lastIndex = Math.max(0, entries.length - 1);
    const clampedIndex = Math.min(pitchinViewerIndex, lastIndex);
    if (pitchinViewerIndex !== clampedIndex) setPitchinViewerIndex(clampedIndex);
  }, [entries.length, pitchinViewerIndex]);

  useEffect(() => {
    if (liveState?.role !== 'broadcasting') return;
    setActiveIndex(0);
    if (feedRef.current) feedRef.current.scrollTo({ top: 0, behavior: 'smooth' });
  }, [liveState?.role]);

  const activeEntry = entries[activeIndex] || entries[0];
  const liveTvTargets = entries.filter((entry) => entry.type === 'community-live' && entry.streamId);
  const tvTargets = [
    ...liveTvTargets,
    ...(activeEntry && !liveTvTargets.some((entry) => entry.id === activeEntry.id) ? [activeEntry] : []),
  ];
  const tvTargetEntry = tvTargets.find((entry) => entry.id === tvTargetId) || activeEntry;

  const openPitchinViewer = useCallback((index = activeIndex) => {
    setCameraGridMode(false);
    const startIndex = Math.max(0, Math.min(entries.length - 1, index));
    pitchinViewerStartIndexRef.current = startIndex;
    setPitchinViewerIndex(startIndex);
    setPitchinViewerOpen(true);
  }, [activeIndex, entries.length]);

  const openFeedEntry = (entry, index) => {
    if (entry?.type === 'pitch' && onOpenPitchin) {
      setPitchinViewerOpen(false);
      const pitchId = entry.pitchId ?? (entry.id?.startsWith('pitch:') ? entry.id.slice('pitch:'.length) : null);
      onOpenPitchin(pitchId);
      return;
    }
    openPitchinViewer(index);
  };

  const openCameraWall = useCallback((cameraId = '') => {
    setCameraGridMode(true);
    setPitchinViewerOpen(false);
    setFocusedCameraId(cameraId);
    setCameraWallGrid(!cameraId);
    setCameraWallOpen(true);
  }, []);

  const closeCameraWall = useCallback(() => {
    setCameraWallOpen(false);
    setFocusedCameraId('');
  }, []);

  const movePitchinViewerTo = useCallback((index) => {
    const node = pitchinViewerFeedRef.current;
    const nextIndex = ((index % entries.length) + entries.length) % entries.length;
    if (node) node.scrollTo({ top: nextIndex * node.clientHeight, behavior: 'smooth' });
    setPitchinViewerIndex(nextIndex);
    setActiveIndex(nextIndex);
    const dashboardNode = feedRef.current;
    if (dashboardNode) dashboardNode.scrollTo({ top: nextIndex * dashboardNode.clientHeight, behavior: 'smooth' });
  }, [entries.length]);

  const onScrollPitchinViewer = useCallback(() => {
    const node = pitchinViewerFeedRef.current;
    if (!node) return;
    const nextIndex = Math.max(0, Math.min(entries.length - 1, Math.round(node.scrollTop / node.clientHeight)));
    setPitchinViewerIndex((current) => current === nextIndex ? current : nextIndex);
    setActiveIndex((current) => current === nextIndex ? current : nextIndex);
    const dashboardNode = feedRef.current;
    if (dashboardNode && Math.round(dashboardNode.scrollTop / dashboardNode.clientHeight) !== nextIndex) {
      dashboardNode.scrollTop = nextIndex * dashboardNode.clientHeight;
    }
  }, [entries.length]);

  useEffect(() => {
    if (!pitchinViewerOpen) return undefined;
    const frame = window.requestAnimationFrame(() => {
      const node = pitchinViewerFeedRef.current;
      if (node) node.scrollTop = pitchinViewerStartIndexRef.current * node.clientHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [pitchinViewerOpen]);

  useEffect(() => {
    if (!pitchinViewerOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setPitchinViewerOpen(false);
      else if (event.key === 'ArrowDown') movePitchinViewerTo(pitchinViewerIndex + 1);
      else if (event.key === 'ArrowUp') movePitchinViewerTo(pitchinViewerIndex - 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pitchinViewerOpen, pitchinViewerIndex, movePitchinViewerTo]);

  useEffect(() => {
    if (!cameraGridMode && activeEntry?.type === 'community-live' && activeEntry.streamId) {
      window.dispatchEvent(new CustomEvent('ican-open-community-live-inline', {
        detail: { action: 'watch', streamId: activeEntry.streamId, scope: activeEntry.scope || liveState?.scope || 'community' },
      }));
    } else if (liveState?.role === 'watching') {
      window.dispatchEvent(new CustomEvent('ican-close-community-live-inline'));
    }
  }, [activeEntry?.id, activeEntry?.streamId, activeEntry?.type, cameraGridMode, liveState?.role]);

  const onScrollFeed = useCallback(() => {
    const node = feedRef.current;
    if (!node) return;
    const nextIndex = Math.max(0, Math.min(entries.length - 1, Math.round(node.scrollTop / node.clientHeight)));
    if (nextIndex !== activeIndexRef.current) {
      activeIndexRef.current = nextIndex;
      setActiveIndex(nextIndex);
    }
  }, [entries]);

  const moveTo = useCallback((index) => {
    const node = feedRef.current;
    const nextIndex = ((index % entries.length) + entries.length) % entries.length;
    if (node) node.scrollTo({ top: nextIndex * node.clientHeight, behavior: 'smooth' });
    setActiveIndex(nextIndex);
  }, [entries.length]);

  const activeVideoRef = useRef(null);
  const markAutoplaySoundBlocked = useCallback(() => {
    setMuted(true);
    setAutoplaySoundBlocked(true);
  }, []);
  const markAutoplaySoundStarted = useCallback(() => setAutoplaySoundBlocked(false), []);
  const toggleFeedSound = useCallback(() => {
    const nextMuted = !muted;
    const activeVideo = activeVideoRef.current;
    setMuted(nextMuted);
    if (activeVideo) {
      activeVideo.muted = nextMuted;
      if (!nextMuted) {
        try {
          const playback = activeVideo.play();
          playback?.catch?.((error) => {
            if (error?.name === 'NotAllowedError') markAutoplaySoundBlocked();
          });
        } catch (error) {
          if (error?.name === 'NotAllowedError') markAutoplaySoundBlocked();
        }
      }
    }
    if (!nextMuted) setAutoplaySoundBlocked(false);
  }, [muted, markAutoplaySoundBlocked]);

  const addCamera = async (event) => {
    event.preventDefault();
    setCameraError('');
    if (!cameraName.trim()) return setCameraError('Enter a name for this camera.');
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (cameraInputType === 'phone') {
      try {
        const publisherToken = createPhoneCameraPublisherToken();
        const liveScope = await phoneCameraScopeFromToken(publisherToken);
        const next = [...cameraSources, { id, name: cameraName.trim(), sourceType: 'phone-live', publisherToken, liveScope, recordingAllowed: true }];
        setCameraSources(next);
        setShareCameraIds((ids) => [...ids, id]);
        setCameraGridMode(true);
        saveCameraSources(userId, next);
        setSelectedPhonePairId(id);
        setCameraName('');
        return;
      } catch (error) {
        setCameraError(error?.message || 'Could not create a secure phone camera pairing.');
        return;
      }
    }
    if (!safeHttpsUrl(cameraUrl.trim())) return setCameraError('Enter the HTTPS browser-viewer URL from your CCTV/NVR gateway. RTSP/ONVIF admin URLs cannot play directly in a browser.');
    const next = [...cameraSources, { id, name: cameraName.trim(), sourceType: cameraInputType === 'internet' ? 'internet' : 'network', playbackMode: cameraPlaybackMode, url: cameraUrl.trim(), recordingAllowed: true }];
    setCameraSources(next);
    setShareCameraIds((ids) => [...ids, id]);
    setCameraGridMode(true);
    saveCameraSources(userId, next);
    setCameraName('');
    setCameraUrl('');
    if (!liveSetupRequested) setCameraManagerOpen(false);
  };

  const removeCamera = (id) => {
    const next = cameraSources.filter((camera) => camera.id !== id);
    setCameraSources(next);
    setShareCameraIds((ids) => ids.filter((cameraId) => cameraId !== id));
    if (next.length === 0) setCameraGridMode(false);
    if (focusedCameraId === id) closeCameraWall();
    saveCameraSources(userId, next);
    if (selectedPhonePairId === id) setSelectedPhonePairId('');
  };

  const toggleCameraRecordingPermission = (id) => {
    const currentlyAllowed = cameraSources.find((camera) => camera.id === id)?.recordingAllowed !== false;
    const next = cameraSources.map((camera) => camera.id === id ? { ...camera, recordingAllowed: !currentlyAllowed } : camera);
    setCameraSources(next);
    saveCameraSources(userId, next);
  };

  const replacePhonePublisherPairing = async (camera) => {
    try {
      const publisherToken = createPhoneCameraPublisherToken();
      const liveScope = await phoneCameraScopeFromToken(publisherToken);
      const next = cameraSources.map((source) => source.id === camera.id ? { ...source, publisherToken, liveScope } : source);
      setCameraSources(next);
      saveCameraSources(userId, next);
      setSelectedPhonePairId(camera.id);
    } catch (error) {
      setCameraError(error?.message || 'Could not create a replacement phone pairing.');
    }
  };

  const shareExpiryTimestamp = () => {
    if (shareExpiry === 'never') return null;
    const durations = { '1h': 60 * 60 * 1000, '24h': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000, '30d': 30 * 24 * 60 * 60 * 1000 };
    return new Date(Date.now() + (durations[shareExpiry] || durations['7d'])).toISOString();
  };

  const createShareLink = async (event) => {
    event.preventDefault();
    setShareError('');
    setCreatedShareUrl('');
    setCreatedSharePin('');
    if (!user?.id) return setShareError('Sign in to create a camera share link.');
    if (cameraSources.length === 0) return setShareError('Add at least one camera before sharing a layout.');
    const camerasToShare = cameraSources.filter((camera) => shareCameraIds.includes(camera.id));
    if (camerasToShare.length === 0) return setShareError('Select at least one camera to share.');
    if (shareVisibility === 'password' && !/^\d{8,12}$/.test(sharePassword)) return setShareError('Use an 8 to 12 digit PIN for this camera link.');
    setShareBusy(true);
    const result = await createCameraSharePage({
      title: shareTitle.trim() || 'Camera view',
      layout: shareLayout,
      visibility: shareVisibility,
      password: shareVisibility === 'password' ? sharePassword : null,
      expiresAt: shareExpiryTimestamp(),
      cameraSources: camerasToShare.map((camera) => ({
        id: camera.id,
        name: camera.name,
        source_type: camera.sourceType === 'phone-live' ? 'phone-live' : 'network',
        recording_allowed: camera.recordingAllowed !== false,
        ...(camera.url ? { url: camera.url } : {}),
        ...(camera.sourceType === 'phone-live' && camera.liveScope ? { live_scope: camera.liveScope } : {}),
        ...(camera.sourceType !== 'phone-live' ? { playback_mode: camera.playbackMode === 'iframe' ? 'iframe' : 'video' } : {}),
      })),
    });
    setShareBusy(false);
    if (!result.success || !result.data?.share_token) {
      setShareError(result.error || 'Could not create the camera share link.');
      return;
    }
    const url = `${window.location.origin}/camera-share/${result.data.share_token}`;
    setCreatedShareUrl(url);
    setCreatedSharePin(shareVisibility === 'password' ? sharePassword : '');
    setSharePassword('');
    const refreshed = await listCameraSharePages();
    if (refreshed.success) setShareLinks(refreshed.data || []);
    if (connectAfterShareRef.current) {
      connectAfterShareRef.current = false;
      setTvPromptOpen(false);
      setPresentationMessage('Camera page ready. Tap Watch on TV to connect its own screen; you can keep using this phone.');
    }
  };

  const copyShareLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedShareUrl(true);
      window.setTimeout(() => setCopiedShareUrl(false), 1800);
    } catch (_) {
      setCreatedShareUrl(url);
      setShareError('Copy was blocked by the browser. Select the link below and copy it.');
    }
  };

  const shareCameraLink = async (url) => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }
    await copyShareLink(url);
  };

  const presentShareLink = async (url) => {
    setPresentationMessage('');
    try {
      if (typeof window.PresentationRequest === 'function') {
        const request = new window.PresentationRequest([url]);
        await request.start();
        setPresentationMessage('The camera view is open on the TV. Use its remote to browse the feeds while you keep using this phone.');
        return;
      }
      if (navigator.share) {
        await navigator.share({ title: shareTitle.trim() || 'IcanEra camera view', url });
        setPresentationMessage('Choose a TV or casting app from the share sheet if available, or open the link in the TV browser. Your dashboard stays open here.');
        return;
      }
      setPresentationMessage('No direct TV picker is available here. Copy the link to open it on the TV, or mirror this screen from your device settings.');
    } catch (error) {
      if (error?.name !== 'AbortError') setPresentationMessage(error?.message || 'Could not start the TV connection. Copy the link and open it on the TV instead.');
    }
  };

  const tvPathForEntry = (entry) => {
    let path = '';
    if (entry?.type === 'pitch' && entry.pitchId) path = `/pitchin/${encodeURIComponent(entry.pitchId)}`;
    else if ((entry?.type === 'status-video' || entry?.type === 'status-image') && entry.statusId) path = `/status/${encodeURIComponent(entry.statusId)}`;
    else if (entry?.type === 'community-live' && entry.streamId) {
      const url = new URL('/', window.location.origin);
      url.searchParams.set('join', 'community-live');
      url.searchParams.set('stream', entry.streamId);
      if (entry.scope && entry.scope !== 'community') url.searchParams.set('liveScope', entry.scope);
      return url.toString();
    }
    return path ? new URL(path, window.location.origin).toString() : '';
  };

  const openTvPrompt = () => {
    const activeLiveId = liveState?.streamId;
    const activeLiveTarget = liveTvTargets.find((entry) => entry.streamId === activeLiveId);
    // A live feed is the more time-sensitive screen target than a recorded
    // pitch. Start with the live that this device is broadcasting/watching,
    // or the only/newest live feed, and let the viewer switch to the pitch.
    const preferredTarget = activeEntry?.type === 'pitch' && liveTvTargets.length > 0
      ? activeLiveTarget || liveTvTargets[0]
      : activeEntry;
    setTvTargetId(preferredTarget?.id || '');
    setTvPresentationUrl(tvPathForEntry(preferredTarget));
    setTvPromptMessage('');
    setTvConnected(false);
    tvRemoteCleanupRef.current?.();
    tvRemoteCleanupRef.current = null;
    setTvPromptOpen(true);
  };

  const changeTvTarget = (event) => {
    const nextTarget = tvTargets.find((entry) => entry.id === event.target.value);
    if (!nextTarget) return;
    setTvTargetId(nextTarget.id);
    setTvPresentationUrl(tvPathForEntry(nextTarget));
    setTvPromptMessage('');
    setTvConnected(false);
  };

  const startTvPagePresentation = async () => {
    if (!tvPresentationUrl || typeof window.PresentationRequest !== 'function') {
      setTvPromptMessage('This browser has no TV page picker. Share or copy the link, or use screen mirroring from your device settings.');
      return;
    }
    try {
      const request = new window.PresentationRequest([tvPresentationUrl]);
      const connection = await request.start();
      if (connection) {
        connection.onstatechange = () => {
          if (connection.state === 'closed') setTvConnected(false);
        };
        setTvConnected(true);
        setTvPromptMessage('TV page opened. Use the TV remote there while you continue using IcanEra on this device.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') {
        setTvConnected(false);
        setTvPromptMessage('Could not open a TV page session. Try Share viewing link, copy the link into the TV browser, or use screen mirroring.');
      }
    }
  };

  const connectActiveToTv = async () => {
    if (tvTargetEntry?.type === 'camera') {
      setTvPromptMessage('Create a camera view link first so you can choose its password and expiry. The TV will open that shared page, and this phone stays free.');
      connectAfterShareRef.current = true;
      setCameraManagerOpen(true);
      return;
    }
    if (!tvPresentationUrl) {
      setTvPromptMessage('Choose a video, update, or live stream first.');
      return;
    }
    const video = activeVideoRef.current;
    const targetIsCurrentVideo = tvTargetEntry?.id === activeEntry?.id && tvTargetEntry?.type !== 'community-live';
    if (targetIsCurrentVideo && video && !video.srcObject && typeof video.webkitShowPlaybackTargetPicker === 'function') {
      tvRemoteCleanupRef.current?.();
      const updateAirPlayState = () => {
        const connected = Boolean(video.webkitCurrentPlaybackTargetIsWireless);
        setTvConnected(connected);
        setTvPromptMessage(connected ? 'AirPlay is playing this video on your selected screen.' : 'Choose an AirPlay screen in the picker. If none appears, use the screen mirroring instructions below.');
      };
      video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', updateAirPlayState);
      tvRemoteCleanupRef.current = () => video.removeEventListener('webkitcurrentplaybacktargetiswirelesschanged', updateAirPlayState);
      video.webkitShowPlaybackTargetPicker();
      setTvConnected(Boolean(video.webkitCurrentPlaybackTargetIsWireless));
      setTvPromptMessage('Choose an AirPlay screen in the picker. If none appears, use the screen mirroring instructions below.');
      return;
    }
    const remote = targetIsCurrentVideo && video && !video.srcObject ? video.remote : null;
    if (remote && typeof remote.prompt === 'function') {
      tvRemoteCleanupRef.current?.();
      const onConnecting = () => setTvPromptMessage('Connecting to the selected screen…');
      const onConnect = () => {
        setTvConnected(true);
        setTvPromptMessage('Connected. The video is playing on your selected screen; this device stays available.');
      };
      const onDisconnect = () => {
        setTvConnected(false);
        setTvPromptMessage('Screen disconnected. Choose Connect to TV to try again.');
      };
      remote.addEventListener('connecting', onConnecting);
      remote.addEventListener('connect', onConnect);
      remote.addEventListener('disconnect', onDisconnect);
      tvRemoteCleanupRef.current = () => {
        remote.removeEventListener('connecting', onConnecting);
        remote.removeEventListener('connect', onConnect);
        remote.removeEventListener('disconnect', onDisconnect);
      };
      try {
        setTvPromptMessage('Choose a nearby TV or screen in the browser picker…');
        await remote.prompt();
        const connected = remote.state === 'connected' || remote.state === 'connecting';
        setTvConnected(connected);
        if (!connected) setTvPromptMessage('No screen connected. Try the TV page picker, share the link, or use screen mirroring below.');
      } catch (error) {
        if (error?.name === 'AbortError') return;
        setTvConnected(false);
        setTvPromptMessage('This video could not connect through the browser picker. Try the TV page picker, share the link, or use screen mirroring below.');
      }
      return;
    }
    await startTvPagePresentation();
  };

  const shareTvPresentationLink = async () => {
    if (!tvPresentationUrl) return;
    if (!navigator.share) {
      setTvPromptMessage('Sharing is not available here. Copy the link below or open your device’s screen mirroring controls.');
      return;
    }
    try {
      await navigator.share({ title: 'Watch on TV', text: 'Open this IcanEra video on your TV', url: tvPresentationUrl });
      setTvPromptMessage('Choose a TV or casting app from the share sheet if available, or open the link in the TV browser.');
    } catch (error) {
      if (error?.name !== 'AbortError') setTvPromptMessage('Could not share the viewing link. Copy it below or use screen mirroring.');
    }
  };

  const copyTvPresentationLink = async () => {
    if (!tvPresentationUrl) return;
    try {
      await navigator.clipboard.writeText(tvPresentationUrl);
      setTvPromptMessage('Viewing link copied. Open it on the TV; the phone can continue on other pages.');
    } catch (_) {
      setTvPromptMessage('Copy was blocked. Tap the link below to select it, then copy and open it on the TV.');
    }
  };

  const openActiveOnPhone = () => {
    setTvPromptOpen(false);
    if (activeEntry?.type === 'camera' || activeEntry?.type === 'community-live') openPitchinViewer(activeIndex);
    else if (activeEntry?.type === 'status-video' || activeEntry?.type === 'status-image') onOpenStatus?.();
    else onOpenPitchin?.(activeEntry?.type === 'pitch' ? activeEntry.pitchId : null);
  };

  const revokeShareLink = async (id) => {
    const result = await revokeCameraSharePage(id);
    if (!result.success) {
      setShareError(result.error || 'Could not revoke this link.');
      return;
    }
    setShareLinks((items) => items.map((item) => item.id === id ? { ...item, revoked_at: new Date().toISOString() } : item));
  };

  const toggleRecording = () => {
    setRecordingError('');
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    const video = activeVideoRef.current;
    const captureStream = video?.captureStream || video?.webkitCaptureStream || video?.mozCaptureStream;
    if (!video || !window.MediaRecorder || !captureStream) {
      setRecordingError('This browser cannot record the active stream. You can still open the camera directly.');
      return;
    }
    try {
      const stream = captureStream.call(video);
      const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
      const extension = mimeType?.includes('mp4') ? 'mp4' : 'webm';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recordedChunksRef.current = [];
      recorder.ondataavailable = (event) => { if (event.data?.size) recordedChunksRef.current.push(event.data); };
      recorder.onerror = () => { setRecording(false); setRecordingError('The browser could not record this stream. Check that the camera allows cross-origin media playback.'); };
      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || mimeType || 'video/webm' });
        recordedChunksRef.current = [];
        if (!blob.size) return;
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = `${(activeEntry?.name || activeEntry?.title || 'icanera-live').replace(/[^a-z0-9_-]+/gi, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(href), 30000);
      };
      recorder.start();
      recorderRef.current = recorder;
      setRecording(true);
    } catch (error) {
      setRecordingError(error?.message || 'The stream could not be recorded in this browser.');
    }
  };

  useEffect(() => () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }, []);

  const openCommunityLive = () => {
    connectAfterShareRef.current = false;
    setLiveSetupRequested(true);
    setCameraManagerOpen(true);
  };

  const closeCameraManager = () => {
    setCameraManagerOpen(false);
    setLiveSetupRequested(false);
    connectAfterShareRef.current = false;
  };

  const continueToCommunityLive = () => {
    closeCameraManager();
    window.dispatchEvent(new CustomEvent('ican-open-community-live-inline', {
      detail: { action: 'broadcast', streamId: null },
    }));
  };

  // Hide with visibility instead of unmounting so active native TV playback
  // keeps its media element while the user moves to another page.
  return (
    <section
      className={sideBySide ? 'dash-card dash-card-blue relative z-[41] isolate h-full mx-0 mt-0 overflow-hidden' : 'dash-card dash-card-blue relative z-[41] isolate mx-0 mt-2 overflow-hidden sm:mx-4 sm:mt-3'}
      aria-hidden={concealed || undefined}
      aria-label="Community video feed"
      style={{ padding: 0, ...(concealed ? { visibility: 'hidden', pointerEvents: 'none' } : {}) }}
    >
      <div className={`flex items-center justify-between gap-1 ${sideBySide ? 'px-1.5 py-2' : 'px-2 py-2 sm:px-4'}`}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <PlayCircle className={`${sideBySide ? 'hidden min-[440px]:block' : 'block'} h-4 w-4 flex-shrink-0 text-pink-400`} />
          <h2 className={`min-w-0 flex-1 truncate font-bold uppercase tracking-wider ${sideBySide ? 'text-[9px] sm:text-[10px]' : 'text-[10px] sm:text-[11px]'}`} style={{ color: 'var(--color-textSecondary)' }}>
            {cameraGridMode && cameraSources.length > 0 ? 'Live cameras' : <>Pitchin{sideBySide && <span className="hidden min-[440px]:inline"> · For You</span>}{!sideBySide && ' · For You'}</>}
          </h2>
          <span className={`${sideBySide ? 'hidden min-[440px]:inline-flex' : 'inline-flex'} h-1.5 w-1.5 flex-shrink-0 animate-pulse rounded-full bg-emerald-400`} title="Autoplay feed" />
          {liveStreams.length > 0 && <span className="inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[8px] font-bold text-rose-200"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" />{liveStreams.length} LIVE</span>}
        </div>
        <div className="flex flex-shrink-0 items-center gap-0.5">
          {user?.id && liveState?.role !== 'broadcasting' && <button type="button" onClick={openCommunityLive} className={`inline-flex items-center justify-center gap-1 rounded-full bg-rose-500/15 text-[9px] font-bold text-rose-200 hover:bg-rose-500/25 ${sideBySide ? 'h-7 w-7 px-0 min-[440px]:h-auto min-[440px]:w-auto min-[440px]:px-2 min-[440px]:py-1' : 'px-2 py-1'}`} title="Go live publicly or invite viewers" aria-label="Go live publicly or invite viewers"><Radio className="h-3.5 w-3.5" /><span className={sideBySide ? 'hidden min-[440px]:inline' : 'inline'}>Live</span></button>}
          {cameraSources.length > 0 && <button type="button" onClick={() => { setCameraGridMode((isGrid) => !isGrid); setCameraWallOpen(false); setPitchinViewerOpen(false); }} className={`inline-flex items-center justify-center gap-1 rounded-full bg-cyan-400/10 text-[9px] font-bold text-cyan-100 hover:bg-cyan-400/20 ${sideBySide ? 'h-7 w-7 px-0 min-[440px]:h-auto min-[440px]:w-auto min-[440px]:px-2 min-[440px]:py-1' : 'px-2 py-1'}`} title={cameraGridMode ? 'Show the Pitchin feed' : 'Show all live cameras'} aria-label={cameraGridMode ? 'Show Pitchin feed' : 'Show live camera grid'}>
            {cameraGridMode ? <PlayCircle className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}<span className={sideBySide ? 'hidden min-[440px]:inline' : 'inline'}>{cameraGridMode ? 'For You' : 'Grid'}</span>
          </button>}
          {cameraGridMode && cameraSources.length > 0 && <button type="button" onClick={() => openCameraWall()} className={`flex items-center justify-center rounded-full text-cyan-100/90 hover:bg-white/10 hover:text-white ${sideBySide ? 'h-7 w-7' : 'h-8 w-8'}`} title="Open camera grid full screen" aria-label="Open camera grid full screen"><Maximize2 className="h-4 w-4" /></button>}
          <button type="button" onClick={openTvPrompt} className={`flex items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white ${sideBySide ? 'h-7 w-7' : 'h-8 w-8'}`} title="Choose phone or TV" aria-label="Choose where to watch"><Monitor className="h-4 w-4" /></button>
          <button type="button" onClick={() => { connectAfterShareRef.current = false; setLiveSetupRequested(false); setCameraManagerOpen(true); }} className={`items-center justify-center gap-1 rounded-full text-[10px] font-semibold text-cyan-200 hover:bg-white/10 ${sideBySide ? 'flex h-7 w-7 px-0 min-[420px]:h-auto min-[420px]:w-auto min-[420px]:px-2 min-[420px]:py-1' : 'inline-flex px-2 py-1'}`} aria-label="Manage cameras">
            <Camera className="h-3.5 w-3.5" /> <span className={sideBySide ? 'hidden min-[420px]:inline' : 'hidden min-[360px]:inline'}>Cameras</span>{cameraSources.length > 0 && <span className={`${sideBySide ? 'hidden min-[420px]:inline' : 'inline'} tabular-nums`}>{cameraSources.length}</span>}
          </button>
        </div>
      </div>

      {liveState?.role === 'idle' && liveState?.error && <div role="alert" className="mx-2 mb-2 flex items-start justify-between gap-2 rounded-lg border border-rose-300/20 bg-rose-950/80 px-3 py-2 text-[10px] text-rose-100 sm:mx-4">
        <span>{liveState.error}</span>
        <button type="button" onClick={() => window.dispatchEvent(new Event('ican-retry-community-live-discovery'))} className="flex-shrink-0 rounded-md bg-white/10 px-2 py-1 font-semibold hover:bg-white/15">Retry</button>
        <button type="button" onClick={() => setLiveState((current) => current ? { ...current, error: '' } : current)} className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-white/10" aria-label="Dismiss live error"><X className="h-3 w-3" /></button>
      </div>}

      <div className="relative">
        <DashboardUpdatesCard
          compact
          userId={user?.id}
          onOpenViewer={onOpenStatus}
          onOpenComposer={onOpenStatusComposer}
          refreshToken={updatesRefreshToken}
        />
        <div
          ref={feedRef}
          onScroll={onScrollFeed}
          className="w-full snap-y snap-mandatory overflow-y-auto overscroll-contain scroll-smooth"
          style={{ height: sideBySide ? 'clamp(190px, 58vw, 360px)' : MEDIA_ITEM_HEIGHT, touchAction: 'pan-y', scrollbarWidth: 'none' }}
          aria-label="Swipe up or down to browse videos, updates, live streams, and cameras"
        >
          {entries.map((entry, index) => (
            <div key={entry.id} className="relative h-full w-full snap-start">
              <FeedEntry
                entry={entry}
                active={index === activeIndex && !pitchinViewerOpen && !cameraGridMode}
                muted={muted}
                soundBlocked={index === activeIndex && autoplaySoundBlocked}
                sideBySide={sideBySide}
                onToggleMute={toggleFeedSound}
                onAutoplayBlocked={markAutoplaySoundBlocked}
                onPlaybackStarted={markAutoplaySoundStarted}
                onNext={() => moveTo(index + 1)}
                onOpenContent={openTvPrompt}
                onOpenViewer={() => openFeedEntry(entry, index)}
                liveState={liveState}
                liveStageRef={activeVideoRef}
              />
              {(entry.type === 'community-live' || (entry.type === 'camera' && entry.playbackMode !== 'iframe')) && index === activeIndex && (
                <div className="absolute right-2 top-12 z-10 flex items-center gap-1">
                  <button type="button" onClick={toggleRecording} className={`flex h-8 items-center gap-1 rounded-full px-2 text-[10px] font-bold backdrop-blur ${recording ? 'bg-red-600 text-white' : 'bg-black/60 text-white'}`} title={recording ? 'Stop and download recording to this device' : 'Record to this device'}>
                    {recording ? <><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" /> Stop &amp; save</> : <><Save className="h-3 w-3" /> Save clip</>}
                  </button>
                  {entry.type === 'community-live' && liveState?.role === 'broadcasting' && <>
                  <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('ican-community-live-control-inline', { detail: { action: 'mic' } }))} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white" aria-label={liveState.micOn ? 'Mute microphone' : 'Unmute microphone'}>{liveState.micOn ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}</button>
                  <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('ican-community-live-control-inline', { detail: { action: 'camera' } }))} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white" aria-label={liveState.camOn ? 'Turn camera off' : 'Turn camera on'}>{liveState.camOn ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}</button>
                  <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('ican-stop-community-live-inline'))} className="rounded-full bg-red-600/90 px-2.5 py-1.5 text-[10px] font-bold text-white">End live</button>
                  </>}
                </div>
              )}
            </div>
          ))}
        </div>

        {cameraGridMode && cameraSources.length > 0 && !cameraWallOpen && <div data-camera-grid-scroll="true" className="absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-slate-950/95 p-2" aria-label="Live camera grid" style={{ scrollbarWidth: 'thin' }}>
          <div className={`grid items-start gap-2 sm:gap-3 ${cameraSources.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {cameraSources.map((camera) => <CameraGridTile key={`dashboard:${camera.id}`} camera={camera} active onOpenWide={openCameraWall} />)}
          </div>
        </div>}

      </div>

      {recordingError && <p className="px-3 py-1.5 text-[10px] text-amber-200">{recordingError}</p>}

      {cameraWallOpen && cameraSources.length > 0 && createPortal((
        <div role="dialog" aria-modal="true" aria-hidden={concealed || undefined} aria-label="Live camera wall" className="fixed inset-0 z-[1400] flex h-[100dvh] flex-col overflow-hidden bg-[#080b14] text-white" style={concealed ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}>
          <header className="flex min-h-12 flex-shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-slate-950/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <Camera className="h-4 w-4 flex-shrink-0 text-cyan-300" />
              <span className="truncate text-[11px] font-bold uppercase tracking-[0.16em] text-slate-200">{cameraWallGrid ? `Camera grid · ${cameraSources.length}` : (cameraSources.find((camera) => camera.id === focusedCameraId)?.name || 'Live camera')}</span>
            </div>
            <div className="flex flex-shrink-0 items-center gap-1.5">
              {!cameraWallGrid && <>
                <select value={cameraSources.some((camera) => camera.id === focusedCameraId) ? focusedCameraId : cameraSources[0].id} onChange={(event) => setFocusedCameraId(event.target.value)} className="max-w-[40vw] rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] font-semibold text-white outline-none focus:border-cyan-300/50" aria-label="Choose camera">
                  {cameraSources.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}
                </select>
                <button type="button" onClick={() => { setCameraWallGrid(true); setFocusedCameraId(''); }} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-cyan-400/15 px-3 text-[10px] font-bold text-cyan-100 hover:bg-cyan-400/25" aria-label="Show all cameras in grid"><LayoutGrid className="h-4 w-4" /><span>Grid</span></button>
              </>}
              <button type="button" onClick={closeCameraWall} className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="Close camera view"><X className="h-4 w-4" /></button>
            </div>
          </header>
          {cameraWallGrid ? (
            <section data-camera-grid-scroll="true" aria-label="All live camera feeds" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5">
              <div className={`mx-auto grid items-start gap-3 sm:gap-4 ${cameraSources.length === 1 ? 'max-w-[1200px] grid-cols-1' : 'max-w-[1800px] grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'}`}>
                {cameraSources.map((camera) => <CameraGridTile key={`wall-grid:${camera.id}`} camera={camera} active onOpenWide={(id) => { setFocusedCameraId(id); setCameraWallGrid(false); }} />)}
              </div>
            </section>
          ) : (() => {
            const selectedCamera = cameraSources.find((camera) => camera.id === focusedCameraId) || cameraSources[0];
            return <div className="min-h-0 flex-1"><CameraGridTile key={`wall-wide:${selectedCamera.id}`} camera={selectedCamera} active wide onOpenWide={() => {}} /></div>;
          })()}
        </div>
      ), document.body)}

      {pitchinViewerOpen && createPortal((
        <div role="dialog" aria-modal="true" aria-hidden={concealed || undefined} aria-label="Pitchin video feed" className="fixed inset-0 z-[1300] flex h-[100dvh] flex-col overflow-hidden bg-[#080b14] text-white" style={concealed ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}>
          <header className="flex min-h-12 flex-shrink-0 items-center justify-between border-b border-white/10 bg-slate-950/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md">
            <div className="flex min-w-0 items-center gap-2">
              <PlayCircle className="h-4 w-4 flex-shrink-0 text-blue-400" />
              <span className="truncate text-[11px] font-bold uppercase tracking-[0.16em] text-slate-200">Pitchin · For You</span>
            </div>
            <div className="flex flex-shrink-0 items-center gap-2">
              <button type="button" onClick={openTvPrompt} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-cyan-400/15 px-3 text-[10px] font-bold text-cyan-100 hover:bg-cyan-400/25" aria-label="Connect this Pitchin feed to a TV"><Monitor className="h-4 w-4" /><span>Connect to TV</span></button>
              <button type="button" onClick={() => setPitchinViewerOpen(false)} className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20" aria-label="Close Pitchin feed"><X className="h-4 w-4" /></button>
            </div>
          </header>
          <div className="relative min-h-0 flex-1">
            <div
              ref={pitchinViewerFeedRef}
              onScroll={onScrollPitchinViewer}
              className="h-full w-full snap-y snap-mandatory overflow-y-auto overscroll-contain scroll-smooth"
              style={{ touchAction: 'pan-y', scrollbarWidth: 'none' }}
              aria-label="Swipe up or down to browse Pitchin videos and camera feeds"
            >
              {entries.map((entry, index) => (
                <div key={`pitchin-viewer:${entry.id}`} className="h-full w-full snap-start">
                  <FeedEntry
                    entry={entry}
                    active={index === pitchinViewerIndex && pitchinViewerOpen}
                    muted={muted}
                    soundBlocked={index === pitchinViewerIndex && autoplaySoundBlocked}
                    sideBySide={false}
                    onToggleMute={toggleFeedSound}
                    onAutoplayBlocked={markAutoplaySoundBlocked}
                    onPlaybackStarted={markAutoplaySoundStarted}
                    onNext={() => movePitchinViewerTo(index + 1)}
                    onOpenContent={openTvPrompt}
                    liveState={liveState}
                    liveStageRef={activeVideoRef}
                  />
                </div>
              ))}
            </div>
            {entries.length > 1 && (
              <div className="absolute right-2 top-1/2 z-30 flex -translate-y-1/2 flex-col items-center gap-1.5">
                <button type="button" onClick={() => movePitchinViewerTo(pitchinViewerIndex - 1)} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur" aria-label="Previous Pitchin feed item"><ChevronUp className="h-4 w-4" /></button>
                <span className="rounded-full bg-black/60 px-2 py-1 text-[10px] font-semibold tabular-nums text-white backdrop-blur">{pitchinViewerIndex + 1}/{entries.length}</span>
                <button type="button" onClick={() => movePitchinViewerTo(pitchinViewerIndex + 1)} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur" aria-label="Next Pitchin feed item"><ChevronDown className="h-4 w-4" /></button>
              </div>
            )}
          </div>
        </div>
      ), document.body)}

      {cameraManagerOpen && createPortal((
        <div className="fixed inset-0 z-[1200] flex items-end justify-center bg-black/65 p-2 backdrop-blur-sm sm:items-center" aria-hidden={concealed || undefined} style={concealed ? { visibility: 'hidden', pointerEvents: 'none' } : undefined} onClick={closeCameraManager}>
          <div role="dialog" aria-modal="true" aria-label="Manage camera feeds" className="max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-slate-950 p-4 text-white shadow-2xl sm:p-5" onClick={(event) => event.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold"><Camera className="h-4 w-4 text-cyan-300" /> Your camera feeds</h3>
                <p className="mt-1 text-xs text-slate-400">Add cameras manually. Names and viewer settings stay in this browser on this device.</p>
              </div>
              <button type="button" onClick={closeCameraManager} className="rounded-full p-2 text-slate-300 hover:bg-white/10" aria-label="Close camera manager"><X className="h-4 w-4" /></button>
            </div>

            {liveSetupRequested && <div className="sticky top-0 z-20 mb-3 rounded-xl border border-rose-300/20 bg-slate-950/95 p-3 shadow-lg backdrop-blur">
              <p className="text-xs leading-relaxed text-slate-300">Connect or check your camera feeds here first. Continue when you’re ready to open the live setup.</p>
              <button type="button" onClick={continueToCommunityLive} className="mt-2 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-rose-500 px-3 py-2 text-sm font-bold text-white hover:bg-rose-400"><Radio className="h-4 w-4" /> Continue to Go Live</button>
            </div>}

            <form onSubmit={addCamera} className="space-y-3 rounded-xl border border-white/10 bg-white/[0.04] p-3">
              <div className="grid grid-cols-3 gap-1.5">
                <button type="button" onClick={() => { setCameraInputType('network'); setCameraError(''); }} className={`flex min-h-10 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-semibold ${cameraInputType === 'network' ? 'border-cyan-400/50 bg-cyan-400/10 text-cyan-100' : 'border-white/10 text-slate-400'}`}><Camera className="h-3.5 w-3.5" /> CCTV / NVR</button>
                <button type="button" onClick={() => { setCameraInputType('internet'); setCameraError(''); }} className={`flex min-h-10 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-semibold ${cameraInputType === 'internet' ? 'border-cyan-400/50 bg-cyan-400/10 text-cyan-100' : 'border-white/10 text-slate-400'}`}><Globe className="h-3.5 w-3.5" /> Online IP cam</button>
                <button type="button" onClick={() => { setCameraInputType('phone'); setCameraError(''); }} className={`flex min-h-10 items-center justify-center gap-1 rounded-lg border px-1.5 text-[10px] font-semibold ${cameraInputType === 'phone' ? 'border-cyan-400/50 bg-cyan-400/10 text-cyan-100' : 'border-white/10 text-slate-400'}`}><Smartphone className="h-3.5 w-3.5" /> Phone</button>
              </div>
              <label className="block text-[11px] font-semibold text-slate-300" htmlFor="ican-camera-name">Camera name</label>
              <input id="ican-camera-name" value={cameraName} onChange={(event) => setCameraName(event.target.value)} placeholder="Front gate, shop floor…" className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400/60" />
              {cameraInputType !== 'phone' ? <>
                <label className="block pt-1 text-[11px] font-semibold text-slate-300" htmlFor="ican-camera-url">{cameraInputType === 'internet' ? 'HTTPS stream or browser-viewer link from the camera provider' : 'HTTPS viewer URL from your NVR or edge gateway'}</label>
                <input id="ican-camera-url" inputMode="url" autoCapitalize="none" autoCorrect="off" value={cameraUrl} onChange={(event) => setCameraUrl(event.target.value)} placeholder={cameraInputType === 'internet' ? 'https://camera-provider.example/view/front-door' : 'https://gateway.example/cameras/front-gate'} className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400/60" />
                <label className="block pt-1 text-[10px] font-semibold text-slate-300" htmlFor="ican-camera-playback">Browser playback format</label>
                <select id="ican-camera-playback" value={cameraPlaybackMode} onChange={(event) => setCameraPlaybackMode(event.target.value)} className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400/60">
                  <option value="video">HTTPS video / native HLS stream</option>
                  <option value="iframe">WebRTC browser viewer page</option>
                </select>
                {cameraInputType === 'network' ? <div className="rounded-lg border border-cyan-400/10 bg-cyan-400/[0.04] p-2.5 text-[10px] leading-relaxed text-slate-400">
                  <p className="font-semibold text-cyan-100">Installed CCTV / ONVIF setup</p>
                  <p className="mt-1">Connect each camera to your NVR or an always-on edge gateway on the camera network. For ONVIF Profile T/S or RTSP cameras, the gateway reads the camera locally and serves a secure HTTPS WebRTC viewer page or HLS stream here. Add the browser viewer URL above. <a className="text-cyan-200 underline" href="https://mediamtx.org/docs/publish/rtsp-cameras-and-servers" target="_blank" rel="noreferrer">RTSP gateway guide</a> · <a className="text-cyan-200 underline" href="https://mediamtx.org/docs/read/web-browsers" target="_blank" rel="noreferrer">Browser playback guide</a>.</p>
                  <p className="mt-1 text-amber-100/80">Do not paste camera admin credentials here or expose camera ports to the internet. Use a viewer-only gateway endpoint with its access controls enabled. IcanEra does not discover cameras or run the gateway yet; this is the manual viewer connection.</p>
                </div> : <div className="rounded-lg border border-cyan-400/10 bg-cyan-400/[0.04] p-2.5 text-[10px] leading-relaxed text-slate-400">
                  <p className="font-semibold text-cyan-100">Standalone internet camera setup</p>
                  <p className="mt-1">If the camera provider gives you an HTTPS MP4/HLS stream or a browser WebRTC viewer page, paste that viewer link here. Choose “HTTPS video” for a direct media URL or “WebRTC browser viewer page” when the link opens a camera player. Direct HLS playback depends on browser support; the provider’s browser viewer page is usually more compatible.</p>
                  <p className="mt-1 text-amber-100/80">Some brands only work inside their own app or require a private account session/API. Those links may block embedding or playback here; use the vendor’s authorized sharing/player feature or a supported gateway. Never paste your camera account password or secret login token. Anyone who can open a shared camera page can access its viewer URL.</p>
                </div>}
              </> : (
                <div className="rounded-lg border border-violet-300/15 bg-violet-300/[0.05] p-2.5 text-[10px] leading-relaxed text-slate-400">
                  <p className="font-semibold text-violet-100">Use another phone as a temporary camera</p>
                  <p className="mt-1">Add this camera, then scan its pairing QR with the phone you want to use. The phone opens a publisher page and must be tapped to start.</p>
                  <p className="mt-1 text-amber-100/80">This browser stream is a convenience monitor, not a security-grade publisher authorization system. Phone browsers can pause when locked or backgrounded. For access-controlled, continuous monitoring, use a powered network camera and secured NVR/edge gateway.</p>
                </div>
              )}
              {cameraError && <p className="text-xs text-rose-300">{cameraError}</p>}
              <button type="submit" className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-bold text-white transition hover:bg-cyan-500"><Plus className="h-4 w-4" /> {cameraInputType === 'phone' ? 'Create phone pairing QR' : cameraInputType === 'internet' ? 'Add online camera' : 'Add network camera'}</button>
            </form>

            <div className="mt-4 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400"><span>Saved on this device</span><span>{cameraSources.length} camera{cameraSources.length === 1 ? '' : 's'}</span></div>
              {cameraSources.length === 0 ? <p className="rounded-lg border border-dashed border-white/10 px-3 py-4 text-center text-xs text-slate-500">No cameras added yet.</p> : cameraSources.map((camera) => {
                const isPhone = camera.sourceType === 'phone-live';
                const publisherUrl = isPhone ? createPhoneCameraPublisherUrl(camera.publisherToken) : '';
                return <div key={camera.id} className="rounded-lg border border-white/10 px-3 py-2">
                  <div className="flex items-center gap-2">
                    {isPhone ? <Smartphone className="h-4 w-4 flex-shrink-0 text-violet-300" /> : <Camera className="h-4 w-4 flex-shrink-0 text-cyan-300" />}
                    <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{camera.name}</p><p className="truncate text-[10px] text-slate-500">{isPhone ? 'Phone publisher · pairing key stored on this device' : `${camera.sourceType === 'internet' ? 'Online camera' : 'NVR / gateway'} · ${camera.url}`}</p></div>
                    {isPhone && <button type="button" onClick={() => setSelectedPhonePairId(selectedPhonePairId === camera.id ? '' : camera.id)} className="rounded-md px-2 py-1.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-400/10">{selectedPhonePairId === camera.id ? 'Hide QR' : 'Pair phone'}</button>}
                    <button type="button" onClick={() => removeCamera(camera.id)} className="rounded-md p-2 text-slate-400 hover:bg-rose-500/10 hover:text-rose-300" aria-label={`Remove ${camera.name}`}><Trash2 className="h-4 w-4" /></button>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
                    <span className="text-[9px] text-slate-500">New share pages</span>
                    <button type="button" onClick={() => toggleCameraRecordingPermission(camera.id)} aria-pressed={camera.recordingAllowed !== false} className={`rounded-md px-2 py-1 text-[10px] font-semibold ${camera.recordingAllowed === false ? 'bg-amber-300/10 text-amber-200' : 'bg-emerald-300/10 text-emerald-200'}`}>
                      {camera.recordingAllowed === false ? 'Recording off' : 'Can record locally'}
                    </button>
                  </div>
                  {isPhone && selectedPhonePairId === camera.id && <div className="mt-3 flex flex-col items-center gap-2 rounded-xl border border-white/10 bg-black/25 p-3 text-center">
                    <QRCodeSVG value={publisherUrl} size={156} level="M" bgColor="#ffffff" fgColor="#080b14" />
                    <p className="text-xs font-semibold text-white">Scan with the camera phone</p>
                    <p className="max-w-xs text-[10px] leading-relaxed text-slate-500">This QR lets a phone publish {camera.name}. Keep it private. To give a distant viewer access, create a PIN-protected viewer QR below.</p>
                    <button type="button" onClick={() => replacePhonePublisherPairing(camera)} className="rounded-lg border border-white/10 px-3 py-2 text-[10px] font-semibold text-amber-100 hover:bg-white/5">Create replacement QR</button>
                    <p className="max-w-xs text-[9px] leading-relaxed text-amber-100/70">This does not disable an older QR or revoke old viewer links. Revoke previous share pages below, then create a new share page for this pairing.</p>
                  </div>}
                </div>;
              })}
            </div>
            <section className="mt-5 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.04] p-3 sm:p-4">
              <div className="mb-3 flex items-start gap-2">
                <Share2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-cyan-300" />
                <div>
                  <h4 className="text-sm font-bold text-white">Share this camera view</h4>
                  <p className="mt-0.5 text-[10px] leading-relaxed text-slate-400">Create a public or PIN-protected page in grid or swipe layout. The QR is for viewers; phone publisher keys are never shared. Choose which feeds viewers may record locally. IcanEra does not upload or retain recordings.</p>
                </div>
              </div>
              <form onSubmit={createShareLink} className="space-y-3">
                <label className="block text-[10px] font-semibold text-slate-300" htmlFor="ican-camera-share-title">Page name</label>
                <input id="ican-camera-share-title" value={shareTitle} onChange={(event) => setShareTitle(event.target.value)} maxLength={120} placeholder="Warehouse cameras" className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400/60" />

                <div>
                  <p className="mb-1.5 text-[10px] font-semibold text-slate-300">Viewer layout</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setShareLayout('scroll')} className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold ${shareLayout === 'scroll' ? 'border-cyan-400/50 bg-cyan-400/10 text-cyan-100' : 'border-white/10 text-slate-400'}`}><ScrollText className="h-3.5 w-3.5" /> Swipe feed</button>
                    <button type="button" onClick={() => setShareLayout('grid')} className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold ${shareLayout === 'grid' ? 'border-cyan-400/50 bg-cyan-400/10 text-cyan-100' : 'border-white/10 text-slate-400'}`}><LayoutGrid className="h-3.5 w-3.5" /> Camera grid</button>
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[10px] font-semibold text-slate-300">Cameras on this link</p>
                  <div className="space-y-1.5 rounded-lg border border-white/10 bg-black/20 p-2">
                    {cameraSources.map((camera) => <label key={`share-camera:${camera.id}`} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-white/[0.04]">
                      <input type="checkbox" checked={shareCameraIds.includes(camera.id)} onChange={(event) => setShareCameraIds((ids) => event.target.checked ? [...new Set([...ids, camera.id])] : ids.filter((id) => id !== camera.id))} className="h-4 w-4 accent-cyan-400" />
                      <Camera className="h-3.5 w-3.5 flex-shrink-0 text-cyan-300" />
                      <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-white">{camera.name}</span>
                      <span className={`flex-shrink-0 text-[9px] ${camera.recordingAllowed === false ? 'text-amber-200' : 'text-emerald-200'}`}>{camera.recordingAllowed === false ? 'Record off' : 'Record on'}</span>
                    </label>)}
                  </div>
                  <p className="mt-1 text-[9px] leading-relaxed text-slate-500">Recording access is set per feed for this new link. Recreate existing links to apply changes. Viewers save allowed feeds to their own device.</p>
                </div>

                <div>
                  <p className="mb-1.5 text-[10px] font-semibold text-slate-300">Who can open this link?</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setShareVisibility('password')} className={`min-h-10 rounded-lg border px-2 text-[11px] font-semibold ${shareVisibility === 'password' ? 'border-amber-300/40 bg-amber-300/10 text-amber-100' : 'border-white/10 text-slate-400'}`}>PIN protected</button>
                    <button type="button" onClick={() => setShareVisibility('public')} className={`min-h-10 rounded-lg border px-2 text-[11px] font-semibold ${shareVisibility === 'public' ? 'border-emerald-300/40 bg-emerald-300/10 text-emerald-100' : 'border-white/10 text-slate-400'}`}>Anyone with link</button>
                  </div>
                </div>
                {shareVisibility === 'password' && (
                  <div>
                    <label className="mb-1.5 block text-[10px] font-semibold text-slate-300" htmlFor="ican-camera-share-password">8 to 12 digit viewer PIN</label>
                    <input id="ican-camera-share-password" type="password" inputMode="numeric" autoComplete="new-password" value={sharePassword} onChange={(event) => setSharePassword(event.target.value.replace(/\D/g, '').slice(0, 12))} minLength={8} maxLength={12} pattern="[0-9]{8,12}" placeholder="Enter an 8 to 12 digit PIN" className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-slate-500 focus:border-cyan-400/60" />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-[10px] font-semibold text-slate-300" htmlFor="ican-camera-share-expiry">Link expires</label>
                  <select id="ican-camera-share-expiry" value={shareExpiry} onChange={(event) => setShareExpiry(event.target.value)} className="w-full rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white outline-none focus:border-cyan-400/60">
                    <option value="1h">In 1 hour</option>
                    <option value="24h">In 24 hours</option>
                    <option value="7d">In 7 days</option>
                    <option value="30d">In 30 days</option>
                    <option value="never">Never</option>
                  </select>
                </div>

                {shareError && <p role="alert" className="text-xs text-rose-300">{shareError}</p>}
                <button type="submit" disabled={shareBusy || !user?.id || cameraSources.length === 0} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-sm font-bold text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"><Share2 className="h-4 w-4" /> {shareBusy ? 'Creating secure link…' : 'Create share link'}</button>
                {!user?.id && <p className="text-center text-[10px] text-amber-200">Sign in to publish a camera page.</p>}
              </form>

              {createdShareUrl && (
                <div className="mt-3 rounded-lg border border-emerald-400/20 bg-emerald-400/[0.06] p-2.5">
                  <div className="flex flex-col items-center gap-3 min-[420px]:flex-row">
                    <QRCodeSVG value={createdShareUrl} size={156} level="M" bgColor="#ffffff" fgColor="#080b14" className="h-40 w-40 flex-shrink-0 rounded-lg bg-white p-1" aria-label="Camera viewer QR code" />
                    <div className="min-w-0 flex-1">
                      <p className="mb-1.5 text-[10px] font-semibold text-emerald-200">Scan or share this camera link</p>
                      <input readOnly value={createdShareUrl} onFocus={(event) => event.target.select()} className="w-full rounded-md border border-white/10 bg-black/30 px-2.5 py-2 text-[10px] text-white outline-none" aria-label="Camera share link" />
                      {createdSharePin && <label className="mt-2 block text-[9px] font-semibold text-amber-200">Send this viewer PIN separately
                        <input readOnly value={createdSharePin} onFocus={(event) => event.target.select()} className="mt-1 w-full rounded-md border border-amber-300/20 bg-black/30 px-2.5 py-2 text-sm font-bold tracking-[0.2em] text-amber-100 outline-none" aria-label="Viewer PIN" />
                      </label>}
                    </div>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <button type="button" onClick={() => shareCameraLink(createdShareUrl)} className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg bg-white/10 px-2 text-[10px] font-semibold text-white hover:bg-white/15"><Share2 className="h-3.5 w-3.5" />Share link</button>
                    <button type="button" onClick={() => copyShareLink(createdShareUrl)} className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg bg-white/10 px-2 text-[10px] font-semibold text-white hover:bg-white/15">{copiedShareUrl ? <Check className="h-3.5 w-3.5" /> : null}{copiedShareUrl ? 'Copied' : 'Copy link'}</button>
                    <button type="button" onClick={() => presentShareLink(createdShareUrl)} className="inline-flex min-h-9 items-center justify-center gap-1 rounded-lg bg-cyan-400/15 px-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-400/20"><Radio className="h-3.5 w-3.5" /> Watch on TV</button>
                  </div>
                  {presentationMessage && <p role="status" className="mt-2 text-[10px] leading-relaxed text-slate-300">{presentationMessage}</p>}
                  {shareVisibility === 'password' && <p className="mt-2 text-[10px] text-amber-200">The QR opens the PIN gate. Send the PIN separately to the distant viewer.</p>}
                </div>
              )}

              {shareLinks.length > 0 && (
                <div className="mt-4 space-y-2">
                  <p className="text-[10px] font-semibold text-slate-300">Your shared camera pages</p>
                  {shareLinks.map((share) => {
                    const url = `${window.location.origin}/camera-share/${share.share_token}`;
                    const expired = share.expires_at && new Date(share.expires_at) <= new Date();
                    const inactive = Boolean(share.revoked_at || expired);
                    return (
                      <div key={share.id} className={`rounded-lg border p-2.5 ${inactive ? 'border-white/5 opacity-55' : 'border-white/10 bg-black/15'}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0"><p className="truncate text-xs font-semibold text-white">{share.title}</p><p className="mt-0.5 text-[10px] text-slate-500">{share.visibility === 'password' ? 'PIN or password protected' : 'Anyone with link'} · {share.layout === 'grid' ? 'Grid' : 'Swipe'} · {share.view_count || 0} views</p></div>
                          <span className={`flex-shrink-0 rounded-full px-2 py-1 text-[9px] font-bold ${share.revoked_at ? 'bg-slate-700 text-slate-300' : expired ? 'bg-amber-500/10 text-amber-200' : 'bg-emerald-500/10 text-emerald-200'}`}>{share.revoked_at ? 'Revoked' : expired ? 'Expired' : 'Active'}</span>
                        </div>
                        <p className="mt-1 truncate text-[10px] text-slate-500">{share.expires_at ? `Expires ${new Date(share.expires_at).toLocaleString()}` : 'No expiry'}</p>
                        <div className="mt-2 flex gap-2">
                          <button type="button" onClick={() => copyShareLink(url)} className="inline-flex min-h-8 flex-1 items-center justify-center gap-1 rounded-md bg-white/[0.06] px-2 text-[10px] font-semibold text-slate-200 hover:bg-white/10"><Share2 className="h-3 w-3" /> Copy link</button>
                          {!share.revoked_at && <button type="button" onClick={() => revokeShareLink(share.id)} className="inline-flex min-h-8 items-center justify-center gap-1 rounded-md bg-rose-500/10 px-2 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20"><Trash2 className="h-3 w-3" /> Revoke</button>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <p className="mt-4 text-[10px] leading-relaxed text-slate-500">Live streams are played in your browser and are not uploaded or retained. “Save clip” creates a recording in browser memory and downloads it to this phone or computer when you stop it. Camera URLs are kept in this browser and in any share page you publish, so avoid putting camera passwords in the URL.</p>
          </div>
        </div>
      ), document.body)}
      {tvPromptOpen && createPortal((
        <div className="fixed inset-0 z-[1350] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" aria-hidden={concealed || undefined} style={concealed ? { visibility: 'hidden', pointerEvents: 'none' } : undefined} onClick={() => setTvPromptOpen(false)}>
          <section role="dialog" aria-modal="true" aria-labelledby="watch-target-title" className="max-h-[90dvh] w-full max-w-sm overflow-y-auto rounded-2xl border border-white/10 bg-slate-950 p-4 text-white shadow-2xl sm:p-5" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cyan-300">Continue watching</p>
                <h3 id="watch-target-title" className="mt-1 text-lg font-bold">Phone or TV?</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">Try a direct screen connection, open the video as a TV page, or share its link. TV support varies by device, so screen mirroring is available as a fallback.</p>
              </div>
              <button type="button" onClick={() => setTvPromptOpen(false)} className="rounded-full p-2 text-slate-300 hover:bg-white/10" aria-label="Close watch options"><X className="h-4 w-4" /></button>
            </div>
            {tvTargets.length > 1 && (
              <label className="mt-4 block">
                <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wide text-slate-400">What should play on the TV?</span>
                <select value={tvTargetEntry?.id || ''} onChange={changeTvTarget} className="min-h-10 w-full rounded-lg border border-white/10 bg-slate-900 px-3 text-xs font-semibold text-white outline-none focus:border-cyan-300/50">
                  {tvTargets.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.type === 'community-live' ? `LIVE · ${entry.title}` : entry.type === 'pitch' ? `Pitchin · ${entry.title}` : entry.type === 'camera' ? `Camera · ${entry.title}` : `Update · ${entry.title}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {activeEntry?.type === 'pitch' && tvTargetEntry?.type === 'community-live' && (
              <p className="mt-2 rounded-lg bg-rose-400/[0.07] px-2.5 py-2 text-[10px] leading-relaxed text-rose-100">A live feed is running, so it is selected for the TV first. Use the picker above to send the Pitchin video instead.</p>
            )}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={connectActiveToTv} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-cyan-500 px-3 text-sm font-bold text-slate-950 hover:bg-cyan-400"><Monitor className="h-4 w-4" /> Connect to TV</button>
              <button type="button" onClick={openActiveOnPhone} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-3 text-sm font-semibold text-white hover:bg-white/10"><PlayCircle className="h-4 w-4" /> {activeEntry?.type === 'status-video' || activeEntry?.type === 'status-image' ? 'Open Updates' : 'Open Pitchin'}</button>
            </div>
            {tvPresentationUrl && (
              <>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <button type="button" onClick={startTvPagePresentation} className="min-h-10 rounded-lg bg-white/[0.05] px-2 text-xs font-semibold text-slate-200 hover:bg-white/10">Open TV page picker</button>
                  <button type="button" onClick={shareTvPresentationLink} className="min-h-10 rounded-lg bg-white/[0.05] px-2 text-xs font-semibold text-slate-200 hover:bg-white/10">Share viewing link</button>
                </div>
                <input readOnly value={tvPresentationUrl} onFocus={(event) => event.target.select()} onClick={(event) => event.currentTarget.select()} className="mt-2 min-h-9 w-full rounded-lg border border-white/10 bg-black/25 px-2.5 text-[10px] text-slate-300 outline-none" aria-label="TV viewing link" />
                <button type="button" onClick={copyTvPresentationLink} className="mt-1 min-h-9 w-full rounded-lg bg-white/[0.05] px-3 text-xs font-semibold text-slate-200 hover:bg-white/10">Copy TV viewing link</button>
              </>
            )}
            {tvPromptMessage && <p role="status" className="mt-3 rounded-lg border border-cyan-300/15 bg-cyan-300/[0.05] p-2.5 text-xs leading-relaxed text-cyan-100">{tvPromptMessage}</p>}
            {tvConnected && <p className="mt-2 text-[10px] text-emerald-300">Screen connection is active.</p>}
            {tvTargetEntry?.type === 'camera' && <p className="mt-3 text-[10px] leading-relaxed text-slate-500">Camera feeds open on TV through your shared camera page, with the password and expiry you choose.</p>}
            <details className="mt-3 rounded-lg border border-white/[0.07] bg-white/[0.025] px-3 py-2">
              <summary className="cursor-pointer text-[11px] font-semibold text-slate-300">Screen not listed? See other ways</summary>
              <p className="mt-2 text-[10px] leading-relaxed text-slate-400">{getScreenMirroringHelp()} If the TV is not listed, check that both devices can reach the same local network.</p>
            </details>
          </section>
        </div>
      ), document.body)}
    </section>
  );
};

export default DashboardMediaFeed;
