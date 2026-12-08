import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageCircle, X, Send, Headphones, Globe, ThumbsUp, Briefcase, Shield, ArrowLeft, Radio, Expand, Minimize, Mic, Square, Trash2, Loader2, Phone, Video, Image as ImageIcon, Sparkles } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { syncManager } from '../lib/syncManager';
import VoiceNotePlayer from './voice/VoiceNotePlayer';
import VoiceNoteRetentionPrompt from './voice/VoiceNoteRetentionPrompt';
import CallDock from './calls/CallDock';
import CallStage from './calls/CallStage';
import IncomingCallOverlay from './calls/IncomingCallOverlay';
import LiveBoardroom from './LiveBoardroom';
import CommunityLiveStage from './community/CommunityLiveStage';
import CommunityLiveBanner from './community/CommunityLiveBanner';
import BoardroomLiveBanner from './community/BoardroomLiveBanner';
import { useDirectCall } from '../hooks/useDirectCall';
import { useCommunityLive } from '../hooks/useCommunityLive';
import { useBoardroomPresence } from '../hooks/useBoardroomPresence';
import { uploadVoiceNote, linkVoiceNoteMessages } from '../services/voiceNoteService';
import { getAudioNotificationService } from '../services/audioNotificationService';
import { getCustomRingtone, setCustomRingtone } from '../services/ringtoneService';
import { Linkify } from '../utils/linkify';
import { isAssistantMessage } from '../constants/supportAssistant';
import { uploadChatImage } from '../services/chatAttachmentService';
import ImageLightbox from './common/ImageLightbox';
import { isR2Key, resolveMediaValue } from '../services/r2StorageService';
import {
  resolveChatIdentity,
  isDeveloperSession,
  getGuestIdentity,
  setGuestIdentity,
  getStoredConversationId,
  storeConversationId,
  createConversation,
  fetchConversation,
  fetchLatestSupportConversation,
  fetchMessages,
  sendMessage,
  requestAssistantReply,
  markConversationRead,
  subscribeToMessages,
  subscribeToConversation,
} from '../services/chatService';
import {
  createLandingMessage,
  fetchPublicThreads,
  getOrCreateGuestLikeKey,
  likeMessage,
  replyToLandingMessage,
  subscribeToPublicLandingMessages,
} from '../services/landingMessagesService';
import cmmsMessagingService from '../services/cmmsMessagingService';
import { getUserTrustGroups, getGroupMembersDetailed, getGroupMessages, sendGroupMessage } from '../services/trustService';
import NavGlowDefs from './NavGlowDefs';

// The colours that travel along the floating chat button's own outline (see NavGlowDefs).
const CHAT_RAINBOW = ['#f43f5e', '#f59e0b', '#facc15', '#22c55e', '#06b6d4', '#6366f1', '#d946ef'];

const dedupe = (list, item) => (list.some((m) => m.id === item.id) ? list : [...list, item]);
const oldestFirst = (messages = []) => [...messages].sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));

// Small audio/video call-launch buttons, reused wherever a channel has one
// clear "who am I talking to" contact (support/cmms/trust contact header,
// community thread header) — hidden once a call is already in progress.
// For the "All members" broadcast contact, `hideAudio` drops the audio-only
// option (going live is video-only) and `videoLabel` relabels the remaining
// button as "Go live…" instead of "Video call".
const CallButtons = ({ call, onAudio, onVideo, dark = false, onLight = false, hideAudio = false, videoLabel = 'Video call' }) => {
  if (!call?.canCall) return null;
  const btnClass = onLight ? 'text-white hover:bg-white/20' : dark ? 'text-slate-300 hover:bg-white/10' : 'text-slate-500 hover:bg-black/5';
  return (
    <div className="flex flex-shrink-0 items-center gap-1">
      {!hideAudio && (
        <button onClick={onAudio} className={`rounded-full p-1.5 transition ${btnClass}`} title="Audio call">
          <Phone className="h-4 w-4" />
        </button>
      )}
      <button onClick={onVideo} className={`rounded-full p-1.5 transition ${btnClass}`} title={videoLabel}>
        <Video className="h-4 w-4" />
      </button>
    </div>
  );
};
const WIDGET_POSITION_KEY = 'ican_chat_widget_position';
const ALL_CMMS_RECIPIENTS = '__all_cmms_employees__';
const ALL_TRUST_MEMBERS = '__all_trust_members__';
const getPreferredCommunityLiveFacingMode = () => {
  if (typeof navigator === 'undefined') return 'user';
  const userAgent = navigator.userAgent || '';
  const isMobile = Boolean(navigator.userAgentData?.mobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent);
  return isMobile ? 'environment' : 'user';
};

// Voice notes are stored as a prefixed message body in every channel's
// existing text column — no schema change needed on any of the four chat
// backends (support conversations, landing Q&A, CMMS messages, Trust chat).
const VOICE_NOTE_PREFIX = 'voice-note::';
const isVoiceNoteBody = (text) => typeof text === 'string' && text.startsWith(VOICE_NOTE_PREFIX);
const voiceNoteUrlFromBody = (text) => text.slice(VOICE_NOTE_PREFIX.length);
const formatVoiceDuration = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const MessageBody = ({ text, className = '', tint = 'cyan' }) => (
  isVoiceNoteBody(text)
    ? <VoiceNotePlayer url={voiceNoteUrlFromBody(text)} tint={tint} />
    : <p className={className}><Linkify text={text} /></p>
);

const AVATAR_HUES = ['bg-blue-500', 'bg-purple-500', 'bg-pink-500', 'bg-emerald-500', 'bg-amber-500', 'bg-cyan-500'];
const hueForId = (id) => {
  const str = String(id || '?');
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return AVATAR_HUES[hash % AVATAR_HUES.length];
};
const initialsFor = (name) => {
  const clean = String(name || '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  return parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : (parts[0][0] + parts[1][0]).toUpperCase();
};
// `url` is the sender's raw stored avatar — a plain public URL (renders
// as-is), an r2:// key (this app resolves it; another app can't, so it
// falls back to initials there instead of breaking), or absent entirely
// (guest). onError also falls back to initials, so a deleted/broken image
// never leaves a blank hole in the message list.
const ContactAvatar = ({ id, name, url, broadcast = false, size = 'h-8 w-8 text-xs' }) => {
  const [resolvedUrl, setResolvedUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!url) { setResolvedUrl(null); return; }
    if (!isR2Key(url)) { setResolvedUrl(url); return; }
    let cancelled = false;
    resolveMediaValue(url).then((resolved) => { if (!cancelled) setResolvedUrl(resolved); });
    return () => { cancelled = true; };
  }, [url]);

  if (!broadcast && resolvedUrl && !failed) {
    return <img src={resolvedUrl} alt="" onError={() => setFailed(true)} className={`${size} flex-shrink-0 rounded-full object-cover`} />;
  }
  return (
    <div className={`${size} ${broadcast ? 'bg-gradient-to-br from-indigo-500 to-purple-600' : hueForId(id)} flex flex-shrink-0 items-center justify-center rounded-full font-bold text-white`}>
      {broadcast ? <Radio className="h-3.5 w-3.5" /> : initialsFor(name)}
    </div>
  );
};

const getSavedPosition = (hasBottomNav) => {
  try {
    const saved = JSON.parse(localStorage.getItem(WIDGET_POSITION_KEY));
    if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) return saved;
  } catch (_) { /* Use the default position. */ }
  return { left: Math.max(12, window.innerWidth - 76), top: Math.max(12, window.innerHeight - (hasBottomNav ? 112 : 76)) };
};

const createPrivateLiveScope = () => {
  const bytes = new Uint8Array(24);
  window.crypto.getRandomValues(bytes);
  return `community-invite:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
};

const getRequestedLiveScope = () => {
  try {
    const candidate = new URLSearchParams(window.location.search).get('liveScope') || '';
    return /^community-invite:[a-f0-9]{48}$/.test(candidate) ? candidate : 'community';
  } catch (_) {
    return 'community';
  }
};

const ChatWidget = ({ hasBottomNav = false }) => {
  const { actualTheme } = useTheme();
  const dark = actualTheme === 'dark';
  const { queueAction } = useAuth();

  const [identity, setIdentity] = useState(null);
  const [identityReady, setIdentityReady] = useState(false);
  const [guestForm, setGuestForm] = useState({ name: '', email: '' });
  const [guestFormError, setGuestFormError] = useState('');
  const [guestLikeKey] = useState(() => getOrCreateGuestLikeKey());

  const [open, setOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const [position, setPosition] = useState(() => getSavedPosition(hasBottomNav));
  const [channel, setChannel] = useState('support'); // 'support' | 'community' | 'cmms'
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingAttachment, setPendingAttachment] = useState(null);
  const [attachmentUploading, setAttachmentUploading] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');
  const fileInputRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const [supportConvId, setSupportConvId] = useState(null);
  const [supportMessages, setSupportMessages] = useState([]);
  const [supportUnread, setSupportUnread] = useState(false);

  const [communityThreads, setCommunityThreads] = useState([]);
  const [selectedThreadId, setSelectedThreadId] = useState(null);
  const [cmmsMessages, setCmmsMessages] = useState([]);
  const [cmmsTasks, setCmmsTasks] = useState([]);
  const [cmmsLoading, setCmmsLoading] = useState(false);
  const [cmmsMembershipVerified, setCmmsMembershipVerified] = useState(false);
  const [cmmsRecipients, setCmmsRecipients] = useState([]);
  const [cmmsSelfId, setCmmsSelfId] = useState('');
  const [cmmsActiveContactId, setCmmsActiveContactId] = useState('');
  const [cmmsConversation, setCmmsConversation] = useState([]);
  const [cmmsConversationLoading, setCmmsConversationLoading] = useState(false);
  const [cmmsComposeError, setCmmsComposeError] = useState('');
  const [supportComposeError, setSupportComposeError] = useState('');
  // The AI answers first in Support (see requestAssistantReply): true while it is writing, so the thread shows "typing".
  const [assistantTyping, setAssistantTyping] = useState(false);

  // Group ("call all members") calling opens the same full-mesh boardroom
  // engine as TrustSystem's "Boardroom" button (see LiveBoardroom.jsx),
  // just with `autoStart` so it skips straight into the live call instead of
  // its picker/ring-and-wait screens. null = closed; otherwise
  // { context, groupId, groupName, members, creatorId } describing which
  // room to open.
  const [boardroom, setBoardroom] = useState(null);

  const [trustGroupId, setTrustGroupId] = useState(null);
  const [trustGroupName, setTrustGroupName] = useState('');
  const [trustMembershipVerified, setTrustMembershipVerified] = useState(false);
  const [trustLoading, setTrustLoading] = useState(false);
  const [trustMembers, setTrustMembers] = useState([]);
  const [trustMessages, setTrustMessages] = useState([]);
  const [trustActiveContactId, setTrustActiveContactId] = useState('');
  const [trustComposeError, setTrustComposeError] = useState('');

  const [voicePhase, setVoicePhase] = useState('idle'); // 'idle' | 'recording' | 'preview' | 'uploading'
  const [voiceElapsed, setVoiceElapsed] = useState(0);
  const [voiceError, setVoiceError] = useState('');
  const [voicePreviewUrl, setVoicePreviewUrl] = useState(null);
  const [lightboxSrc, setLightboxSrc] = useState(null);

  const [ringtoneName, setRingtoneName] = useState('');

  // Load whatever ringtone the user picked on a past visit (see
  // IncomingCallOverlay) and hand it to the shared audio service so the very
  // next incoming call already rings with it.
  useEffect(() => {
    let cancelled = false;
    getCustomRingtone().then((ringtone) => {
      if (cancelled || !ringtone) return;
      getAudioNotificationService().setCustomRingtoneUrl(ringtone.url);
      setRingtoneName(ringtone.name);
    });
    return () => { cancelled = true; };
  }, []);

  const handlePickRingtone = async (file) => {
    try {
      const ringtone = await setCustomRingtone(file);
      if (ringtone) {
        getAudioNotificationService().setCustomRingtoneUrl(ringtone.url);
        setRingtoneName(ringtone.name);
      }
    } catch (err) {
      console.error('[ChatWidget] failed to save custom ringtone:', err);
    }
  };

  const scrollRef = useRef(null);
  const openRef = useRef(open);
  const channelRef = useRef(channel);
  const dragRef = useRef(null);
  const dragMovedRef = useRef(false);
  const voiceRecorderRef = useRef(null);
  const voiceChunksRef = useRef([]);
  const voiceStreamRef = useRef(null);
  const voiceTimerRef = useRef(null);
  const voiceActionRef = useRef(null); // 'preview' | 'discard', set right before recorder.stop()
  const voicePreviewBlobRef = useRef(null);
  const identityRef = useRef(identity);
  const guestFormRef = useRef(guestForm);
  const supportConvIdRef = useRef(null);
  const assistantBusyRef = useRef(false);
  const assistantAgainRef = useRef(false);
  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { channelRef.current = channel; }, [channel]);
  useEffect(() => { identityRef.current = identity; }, [identity]);
  useEffect(() => { guestFormRef.current = guestForm; }, [guestForm]);
  useEffect(() => { supportConvIdRef.current = supportConvId; }, [supportConvId]);
  useEffect(() => () => {
    if (voiceTimerRef.current) clearInterval(voiceTimerRef.current);
    if (voiceStreamRef.current) voiceStreamRef.current.getTracks().forEach((t) => t.stop());
  }, []);
  // Revokes the previous preview blob URL whenever it's replaced, and on unmount.
  useEffect(() => () => {
    if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
  }, [voicePreviewUrl]);

  const hidden = isDeveloperSession();
  const scopeKey = identity ? (identity.isGuest ? 'guest' : `user_${identity.userId}`) : null;
  // Mirrors CMSSModule.jsx's per-user company scoping: 'cmms_company_id' alone is a
  // shared browser-level cache that can point at a company from a different CMMS
  // user/session, so prefer the email-scoped key before falling back to it.
  const getScopedCmmsCompanyId = (email) => {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const scopedValue = normalizedEmail ? localStorage.getItem(`cmms_active_company::${normalizedEmail}`) : null;
    return scopedValue || localStorage.getItem('cmms_company_id');
  };
  const cmmsCompanyId = !identity?.isGuest ? getScopedCmmsCompanyId(identity?.email) : null;
  const canCheckCmmsAccess = Boolean(cmmsCompanyId && identity?.authId);
  const hasCmmsAccess = canCheckCmmsAccess && cmmsMembershipVerified;

  const canCheckTrustAccess = Boolean(identity?.authId && !identity?.isGuest);
  const hasTrustAccess = canCheckTrustAccess && trustMembershipVerified && Boolean(trustGroupId);

  useEffect(() => {
    const keepWidgetVisible = () => {
      setPosition((current) => ({
        left: Math.min(Math.max(8, current.left), Math.max(8, window.innerWidth - 64)),
        top: Math.min(Math.max(8, current.top), Math.max(8, window.innerHeight - 64)),
      }));
    };
    window.addEventListener('resize', keepWidgetVisible);
    return () => window.removeEventListener('resize', keepWidgetVisible);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(WIDGET_POSITION_KEY, JSON.stringify(position)); } catch (_) { /* Storage is optional. */ }
  }, [position]);

  useEffect(() => {
    if (!canCheckCmmsAccess) {
      setCmmsMessages([]);
      setCmmsTasks([]);
      setCmmsMembershipVerified(false);
      setCmmsRecipients([]);
      setCmmsSelfId('');
      if (channel === 'cmms') setChannel('support');
      return undefined;
    }
    let cancelled = false;
    const loadCmmsFeed = async () => {
      setCmmsLoading(true);
      try {
        const [messagesResult, tasksResult, usersResult] = await Promise.all([
          cmmsMessagingService.getUserMessages(cmmsCompanyId),
          cmmsMessagingService.getUserJobAssignments(cmmsCompanyId),
          cmmsMessagingService.getCompanyUsers(cmmsCompanyId),
        ]);
        if (cancelled) return;
        const verified = messagesResult.success || tasksResult.success || usersResult.success;
        setCmmsMembershipVerified(verified);
        setCmmsMessages(messagesResult.success ? oldestFirst(messagesResult.data) : []);
        setCmmsTasks(tasksResult.success ? tasksResult.data || [] : []);
        // fn_get_company_users returns every active member of the company,
        // self included — cmms_users.id is its own uuid (resolved server-side
        // by email, not auth.uid()/profiles.id), so this is the only place
        // that tells us the current user's id in that space. Pull it out
        // before filtering self out of the pick-a-contact list.
        const cmmsUsers = usersResult.success ? (usersResult.data || []) : [];
        const selfCmmsUser = cmmsUsers.find((user) => user.email?.toLowerCase() === identity?.email?.toLowerCase());
        setCmmsSelfId(selfCmmsUser?.id || '');
        setCmmsRecipients(cmmsUsers.filter((user) => user.id !== selfCmmsUser?.id));
        if (!verified && channelRef.current === 'cmms') setChannel('support');
        // Stale/foreign company id (user isn't a member): retrying every 30s only
        // spams 400s. Stop polling until the company id or identity changes.
        // Drop the stale saved company id so it isn't retried on every reload.
        if (!verified && [messagesResult, tasksResult, usersResult].every((r) => /not a member/i.test(r.error || ''))) {
          try {
            localStorage.removeItem('cmms_company_id');
            if (identity?.email) localStorage.removeItem(`cmms_active_company::${String(identity.email).trim().toLowerCase()}`);
          } catch (_) { /* Storage is optional. */ }
        }
        if (!verified && intervalId) { window.clearInterval(intervalId); intervalId = null; }
      } finally {
        if (!cancelled) setCmmsLoading(false);
      }
    };
    let intervalId = null;
    loadCmmsFeed();
    intervalId = window.setInterval(loadCmmsFeed, 30000);
    return () => { cancelled = true; if (intervalId) window.clearInterval(intervalId); };
  }, [canCheckCmmsAccess, cmmsCompanyId]);

  useEffect(() => {
    if (!cmmsActiveContactId || cmmsActiveContactId === ALL_CMMS_RECIPIENTS) { setCmmsConversation([]); return undefined; }
    let cancelled = false;
    setCmmsConversationLoading(true);
    cmmsMessagingService.getConversationWithUser(cmmsCompanyId, cmmsActiveContactId)
      .then((result) => { if (!cancelled) setCmmsConversation(result?.success ? result.data || [] : []); })
      .catch(() => { if (!cancelled) setCmmsConversation([]); })
      .finally(() => { if (!cancelled) setCmmsConversationLoading(false); });
    return () => { cancelled = true; };
  }, [cmmsActiveContactId, cmmsCompanyId]);

  useEffect(() => {
    if (!canCheckTrustAccess) {
      setTrustMembers([]);
      setTrustMessages([]);
      setTrustMembershipVerified(false);
      setTrustGroupId(null);
      if (channel === 'trust') setChannel('support');
      return undefined;
    }
    let cancelled = false;
    const loadTrustFeed = async () => {
      setTrustLoading(true);
      try {
        const groups = await getUserTrustGroups(identity.authId);
        if (cancelled) return;
        // A user may belong to several groups; the widget is a small global
        // surface (like the single-company CMMS scope above), so it follows
        // the same one-group convention rather than merging multiple threads.
        const activeGroup = (groups || []).find((g) => (g.status || 'active') === 'active') || groups?.[0] || null;
        if (!activeGroup) {
          setTrustMembershipVerified(false);
          setTrustGroupId(null);
          if (channelRef.current === 'trust') setChannel('support');
          return;
        }
        const [members, messages] = await Promise.all([
          getGroupMembersDetailed(activeGroup.id),
          getGroupMessages(activeGroup.id),
        ]);
        if (cancelled) return;
        setTrustGroupId(activeGroup.id);
        setTrustGroupName(activeGroup.name || 'Trust & SACCO');
        setTrustMembershipVerified(true);
        // trust_group_members has no name/email column, so members are
        // labeled the same way TrustSystem.jsx itself labels them.
        setTrustMembers((members || [])
          .filter((m) => m.user_id !== identity?.authId)
          .map((m) => ({
            user_id: m.user_id,
            name: `Member #${m.member_number ?? '?'}`,
            role: m.role,
          })));
        setTrustMessages(oldestFirst(messages || []));
      } finally {
        if (!cancelled) setTrustLoading(false);
      }
    };
    loadTrustFeed();
    const intervalId = window.setInterval(loadTrustFeed, 30000);
    return () => { cancelled = true; window.clearInterval(intervalId); };
  }, [canCheckTrustAccess, identity?.authId]);

  useEffect(() => {
    if (hidden) { setIdentityReady(true); return; }
    let cancelled = false;
    (async () => {
      const resolved = await resolveChatIdentity();
      if (cancelled) return;
      if (resolved) {
        setIdentity({ ...resolved, isGuest: false });
      } else {
        const stored = getGuestIdentity();
        if (stored?.name) setIdentity({ ...stored, isGuest: true });
      }
      setIdentityReady(true);
    })();
    return () => { cancelled = true; };
  }, [hidden]);

  useEffect(() => {
    setSupportMessages([]);
    setSupportConvId(null);
    setSupportUnread(false);
    if (!scopeKey) return;
    const storedId = getStoredConversationId(scopeKey);
    const accountId = identity && !identity.isGuest ? identity.userId : null;
    if (!storedId && !accountId) return;

    let cancelled = false;
    (async () => {
      let conv = storedId ? await fetchConversation(storedId) : null;
      if (accountId) {
        // A thread the team started for this account (a franchise code, say) or one opened on another
        // device has no id remembered here: pick it up. Switch to it only when it holds something
        // new for them, so a quiet older thread never replaces the one they are using.
        const latest = await fetchLatestSupportConversation(accountId).catch(() => null);
        if (latest && (!conv || (latest.id !== conv.id && latest.unread_by_user))) {
          conv = latest;
          storeConversationId(scopeKey, latest.id);
        }
      }
      if (!conv || cancelled) return;
      setSupportConvId(conv.id);
      setSupportUnread(!!conv.unread_by_user);
    })();
    return () => { cancelled = true; };
  }, [scopeKey]);

  useEffect(() => {
    if (!supportConvId) return;
    let cancelled = false;
    (async () => {
      const msgs = await fetchMessages(supportConvId);
      if (!cancelled) setSupportMessages(msgs);
    })();

    const unsubMessages = subscribeToMessages(supportConvId, (msg) => {
      setSupportMessages((prev) => dedupe(prev, msg));
      if (msg.sender_role === 'dev' && !(openRef.current && channelRef.current === 'support')) {
        setSupportUnread(true);
      }
    });
    const unsubConversation = subscribeToConversation(supportConvId, (conv) => {
      if (conv.unread_by_user && !(openRef.current && channelRef.current === 'support')) {
        setSupportUnread(true);
      }
    });

    return () => { cancelled = true; unsubMessages(); unsubConversation(); };
  }, [supportConvId]);

  // A message typed offline is queued (see the 'support' branch of
  // deliverMessage below) and shown immediately as a local pendingSync
  // placeholder. Once syncManager actually inserts it, refetch instead of
  // trying to patch the placeholder in place -- simplest way to both drop
  // the fake id and pick up the real row in one step, and it doesn't depend
  // on the realtime subscription above reconnecting promptly after a spell
  // offline.
  useEffect(() => {
    if (!supportConvId) return;
    return syncManager.onSyncStateChange((state) => {
      if (state.status === 'synced' && state.syncedCount > 0) {
        fetchMessages(supportConvId).then((msgs) => {
          setSupportMessages(msgs);
          // A message typed offline has just reached the thread: the assistant answers it now (it ignores anything already answered).
          const last = msgs[msgs.length - 1];
          if (last && last.sender_role !== 'dev') askAssistantToReply(supportConvId);
        });
      }
    });
  }, [supportConvId]);

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    const load = () => fetchPublicThreads(50, { authId: identity?.isGuest ? null : identity?.authId, guestKey: guestLikeKey })
      .then((rows) => { if (!cancelled) setCommunityThreads(rows); }).catch(() => {});
    load();
    const unsubscribe = subscribeToPublicLandingMessages(() => load());
    return () => { cancelled = true; unsubscribe(); };
  }, [hidden, identity?.authId, identity?.isGuest, guestLikeKey]);

  const selectedThread = communityThreads.find((t) => t.id === selectedThreadId) || null;

  // One card per author in the Community list instead of one per post — a
  // prolific poster no longer pushes everyone else's questions off screen.
  // user_id identifies a logged-in author across posts; a guest has no id,
  // so name+email stands in (imperfect, but the best guest identity this
  // board has — matches how the reply/like code treats guests elsewhere).
  const communityAuthorKey = (m) => m.user_id || `guest:${(m.email || '').trim().toLowerCase()}:${(m.name || '').trim().toLowerCase()}`;
  const communityMessagesByAuthor = useMemo(() => {
    const map = new Map();
    // communityThreads is newest-first (see fetchPublicThreads), so each
    // author's bucket ends up newest-first too — index 0 is their "current".
    communityThreads.forEach((m) => {
      const key = communityAuthorKey(m);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(m);
    });
    return map;
  }, [communityThreads]);
  // Oldest-author-activity-first, matching the existing feed's layout (it
  // scrolls to the bottom, so the newest is the one already in view).
  const groupedCommunityFeed = useMemo(
    () => [...communityMessagesByAuthor.values()].map((msgs) => ({ current: msgs[0], earlier: msgs.slice(1) })).reverse(),
    [communityMessagesByAuthor]
  );
  const selectedAuthorEarlierMessages = selectedThread
    ? (communityMessagesByAuthor.get(communityAuthorKey(selectedThread)) || []).filter((m) => m.id !== selectedThread.id)
    : [];
  const [showAuthorHistory, setShowAuthorHistory] = useState(false);
  useEffect(() => { setShowAuthorHistory(false); }, [selectedThreadId]);

  const trustActiveConversation = trustActiveContactId && trustActiveContactId !== ALL_TRUST_MEMBERS
    ? trustMessages.filter((m) => m.user_id === identity?.authId || m.user_id === trustActiveContactId)
    : trustActiveContactId === ALL_TRUST_MEMBERS ? trustMessages : [];

  // Each channel gets its own always-on call listener, bound to *my own*
  // stable "personal inbox" room — never to who I currently have selected as
  // a contact, and never to which tab happens to be open. That's what makes
  // a CMMS/Trust call actually reach someone: they're reachable the instant
  // they have access, not only while they happen to be staring at that exact
  // 1:1 conversation. A caller then dials straight into the callee's own
  // inbox room via `startCall`'s `dialRoomId` (see useDirectCall.js).
  const selfName = identity?.name || 'Guest';
  const supportSelfId = identity?.userId || identity?.authId || guestLikeKey;
  const supportRoomId = supportConvId ? `support:${supportConvId}` : null;
  const supportCall = useDirectCall({ roomId: supportRoomId, selfId: supportSelfId, selfName });

  const cmmsRoomId = (hasCmmsAccess && cmmsSelfId) ? `cmms:${cmmsCompanyId}:${cmmsSelfId}` : null;
  const cmmsCall = useDirectCall({ roomId: cmmsRoomId, selfId: cmmsSelfId || null, selfName });

  const trustRoomId = (hasTrustAccess && identity?.authId) ? `trust:${trustGroupId}:${identity.authId}` : null;
  const trustCall = useDirectCall({ roomId: trustRoomId, selfId: identity?.authId || null, selfName });

  const callInstances = { support: supportCall, cmms: cmmsCall, trust: trustCall };
  const callChannelKeys = ['cmms', 'trust', 'support'];
  // Only one call can realistically be happening at once — whichever
  // instance is ringing (or, failing that, active) drives the shared
  // overlay/dock/stage; otherwise fall back to whichever channel tab is
  // open so its call button correctly shows as available.
  const ringingChannel = callChannelKeys.find((key) => callInstances[key].callState === 'ringing-in');
  const activeChannel = ringingChannel || callChannelKeys.find((key) => callInstances[key].callState !== 'idle');
  const call = callInstances[activeChannel || channel] || supportCall;

  // "Call all members"/the "N people are live now" banner no longer ring
  // anyone or open a start/waiting screen — tapping either drops straight
  // into the full-mesh boardroom call (LiveBoardroom with autoStart), the
  // same call every member of this CMMS company / Trust group joins,
  // whether they're the first one in or the fifth.
  const openCmmsBoardroom = () => {
    setBoardroom({
      context: 'cmms',
      groupId: `cmms-${cmmsCompanyId}`,
      groupName: 'CMMS Team',
      members: cmmsRecipients.map((m) => ({ id: m.id, email: m.email || m.name })),
      creatorId: null,
    });
  };
  const openTrustBoardroom = () => {
    // Members prop deliberately omitted: trustMembers here has no email
    // (see loadTrustFeed above), so LiveBoardroom's own trust_group_members
    // + profiles lookup (its fallback when `members` is empty) resolves
    // real names — the same query TrustSystem.jsx's Boardroom relies on.
    // Same groupId as TrustSystem's Boardroom button, so both entry points
    // join the same live call.
    setBoardroom({
      context: 'trust',
      groupId: trustGroupId,
      groupName: trustGroupName,
      members: [],
      creatorId: null,
    });
  };
  const callCmmsContact = (video) => {
    if (!cmmsActiveContactId) return;
    if (cmmsActiveContactId === ALL_CMMS_RECIPIENTS) { openCmmsBoardroom(); return; }
    const peerNameHint = cmmsRecipients.find((m) => m.id === cmmsActiveContactId)?.name || 'Teammate';
    cmmsCall.startCall(video, peerNameHint, `cmms:${cmmsCompanyId}:${cmmsActiveContactId}`);
  };
  const callTrustContact = (video) => {
    if (!trustActiveContactId) return;
    if (trustActiveContactId === ALL_TRUST_MEMBERS) { openTrustBoardroom(); return; }
    const peerNameHint = trustMembers.find((m) => m.user_id === trustActiveContactId)?.name || 'Member';
    trustCall.startCall(video, peerNameHint, `trust:${trustGroupId}:${trustActiveContactId}`);
  };

  const handleAcceptCall = () => {
    handleOpen();
    if (ringingChannel) {
      setChannel(ringingChannel);
      if (ringingChannel === 'cmms' && call.peerId) setCmmsActiveContactId(call.peerId);
      if (ringingChannel === 'trust' && call.peerId) setTrustActiveContactId(call.peerId);
    }
    call.acceptCall();
  };

  // A video call takes over the whole widget (real room to see the other
  // person) instead of the slim dock — audio calls and an incoming ring
  // (no camera yet, media isn't requested until Accept) stay on the dock.
  const showCallStage = call.isVideo && (call.callState === 'ringing-out' || call.callState === 'active');

  // Community "Go Live" broadcast — independent of `channel` so a stream you
  // started keeps running (and its full-screen stage keeps showing) even if
  // you switch to another tab in the widget. Guests can watch but not go live.
  const [communityLiveScope, setCommunityLiveScope] = useState(getRequestedLiveScope);
  const [liveAudiencePickerOpen, setLiveAudiencePickerOpen] = useState(false);
  const [liveAudienceChoice, setLiveAudienceChoice] = useState('public');
  const [pendingLiveStart, setPendingLiveStart] = useState(null);
  const [privateLiveInviteUrl, setPrivateLiveInviteUrl] = useState('');
  const [liveInviteMessage, setLiveInviteMessage] = useState('');
  const communityLive = useCommunityLive({
    selfId: identity?.userId || identity?.authId || guestLikeKey,
    selfName: identity?.name || 'Guest',
    canBroadcast: Boolean(identity && !identity.isGuest && identity.authId),
    scope: communityLiveScope,
    initialFacingMode: getPreferredCommunityLiveFacingMode(),
  });
  const showCommunityLiveStage = communityLive.role === 'broadcasting' || communityLive.role === 'watching';
  const [inlineCommunityLive, setInlineCommunityLive] = useState(false);
  const [inlineJoinRequest, setInlineJoinRequest] = useState(null);

  const requestCommunityLiveStart = useCallback((inline = false) => {
    if (!inline) setInlineCommunityLive(false);
    if (!communityLive.canBroadcast) {
      setInlineCommunityLive(false);
      setOpen(true);
      setChannel('community');
      return;
    }
    setLiveAudienceChoice('public');
    setLiveInviteMessage('');
    setLiveAudiencePickerOpen(true);
    setPendingLiveStart({ inline });
  }, [communityLive.canBroadcast]);

  const chooseLiveAudience = (audience) => {
    const inline = Boolean(pendingLiveStart?.inline);
    let scope = 'community';
    let inviteUrl = '';
    if (audience === 'invite') {
      scope = createPrivateLiveScope();
      const url = new URL(window.location.href);
      url.searchParams.set('join', 'community-live');
      url.searchParams.set('liveScope', scope);
      url.searchParams.delete('stream');
      inviteUrl = url.toString();
    }
    setCommunityLiveScope(scope);
    setPrivateLiveInviteUrl(inviteUrl);
    setPendingLiveStart({ inline, scope });
    setLiveAudiencePickerOpen(false);
  };

  useEffect(() => {
    if (!pendingLiveStart || !communityLive.canBroadcast || !communityLive.scopeReady || communityLive.role !== 'idle') return;
    if (communityLiveScope !== pendingLiveStart.scope) return;
    if (pendingLiveStart.inline) setInlineCommunityLive(true);
    communityLive.goLive();
    setPendingLiveStart(null);
  }, [pendingLiveStart, communityLive.canBroadcast, communityLive.scopeReady, communityLive.role, communityLive.goLive, communityLiveScope]);

  const copyPrivateLiveInvite = async () => {
    if (!privateLiveInviteUrl) return;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Private IcanEra live stream', url: privateLiveInviteUrl });
        setLiveInviteMessage('Invite shared. Only people with this link can join.');
      } else {
        await navigator.clipboard.writeText(privateLiveInviteUrl);
        setLiveInviteMessage('Invite link copied. Only people with this link can join.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') setLiveInviteMessage('Could not share the invite link from this browser.');
    }
  };

  const stopCommunityLive = useCallback(() => {
    if (communityLive.role === 'broadcasting') communityLive.stopLive();
    else communityLive.stopWatching();
    setCommunityLiveScope('community');
    setPrivateLiveInviteUrl('');
    setLiveInviteMessage('');
  }, [communityLive.role, communityLive.stopLive, communityLive.stopWatching]);

  // CMMS/Trust "call all members" doesn't use this broadcast hook at all —
  // it opens the full-mesh LiveBoardroom instead (see callCmmsContact/
  // callTrustContact and the `boardroom` state above). These two just watch
  // whether a boardroom call is already under way for this company/group,
  // purely to drive the "N people are live now" banner + pulsing tab dot —
  // see useBoardroomPresence.js for why observing costs nothing extra.
  const cmmsBoardroomPresence = useBoardroomPresence(hasCmmsAccess && cmmsCompanyId ? `cmms-${cmmsCompanyId}` : null);
  const trustBoardroomPresence = useBoardroomPresence(hasTrustAccess ? trustGroupId : null);

  // CommunityLiveStage renders `fixed inset-0` meaning to cover the whole
  // screen, but the non-fullscreen widget panel below has a CSS `transform`
  // (`-translate-x-1/2 -translate-y-1/2`, for centering) — and a transformed
  // ancestor becomes the containing block for any `position: fixed`
  // descendant. Left alone, that traps the "full-screen" live stage inside
  // the small ~22rem widget box instead of the real viewport, leaving the
  // app's own header/bottom-nav visible around it. Forcing the widget itself
  // into fullscreen (which drops that transform) sidesteps the trap.
  // (LiveBoardroom doesn't need this — its `boardroom &&` wrapper below is
  // rendered outside the transformed widget panel entirely.)
  const wasFullScreenBeforeLiveRef = useRef(false);
  useEffect(() => {
    if (showCommunityLiveStage && !inlineCommunityLive) {
      wasFullScreenBeforeLiveRef.current = fullScreen;
      if (!fullScreen) setFullScreen(true);
    } else if (!wasFullScreenBeforeLiveRef.current) {
      setFullScreen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCommunityLiveStage, inlineCommunityLive]);

  // The home feed can watch or start Community Live in its own autoplay card.
  // The same WebRTC hook and chat room are used here; only the video surface
  // moves into the feed so there is no second broadcast or server recording.
  useEffect(() => {
    const onOpenInline = (event) => {
      if (event.detail?.action === 'broadcast') {
        requestCommunityLiveStart(true);
        return;
      }
      setInlineCommunityLive(true);
      setInlineJoinRequest(event.detail || {});
    };
    const onCloseInline = () => {
      if (communityLive.role === 'watching') {
        communityLive.stopWatching();
      }
      // A broadcaster stays on-air when they swipe away from the live tile.
      // The feed can be revisited to see the local camera and end the stream.
    };
    const onStopInline = () => {
      if (communityLive.role !== 'idle') stopCommunityLive();
    };
    const onControlInline = (event) => {
      if (event.detail?.action === 'mic') communityLive.toggleMic();
      if (event.detail?.action === 'camera') communityLive.toggleCam();
    };
    const onRequestState = () => {
      window.dispatchEvent(new CustomEvent('ican-community-live-streams', { detail: { liveStreams: communityLive.liveStreams.map((stream) => ({ ...stream, scope: communityLiveScope })) } }));
      window.dispatchEvent(new CustomEvent('ican-community-live-state', { detail: {
        scope: communityLiveScope,
        role: communityLive.role,
        activeStream: communityLive.activeStream,
        streamId: communityLive.activeStream?.streamId || null,
        localStream: communityLive.localStream,
        remoteStream: communityLive.remoteStream,
        viewerCount: communityLive.viewerCount,
        micOn: communityLive.micOn,
        camOn: communityLive.camOn,
        error: communityLive.error,
      } }));
    };
    window.addEventListener('ican-open-community-live-inline', onOpenInline);
    window.addEventListener('ican-close-community-live-inline', onCloseInline);
    window.addEventListener('ican-stop-community-live-inline', onStopInline);
    window.addEventListener('ican-community-live-control-inline', onControlInline);
    window.addEventListener('ican-request-community-live-state', onRequestState);
    return () => {
      window.removeEventListener('ican-open-community-live-inline', onOpenInline);
      window.removeEventListener('ican-close-community-live-inline', onCloseInline);
      window.removeEventListener('ican-stop-community-live-inline', onStopInline);
      window.removeEventListener('ican-community-live-control-inline', onControlInline);
      window.removeEventListener('ican-request-community-live-state', onRequestState);
    };
  }, [requestCommunityLiveStart, stopCommunityLive, communityLiveScope,
    communityLive.role,
    communityLive.liveStreams,
    communityLive.activeStream,
    communityLive.localStream,
    communityLive.remoteStream,
    communityLive.viewerCount,
    communityLive.micOn,
    communityLive.camOn,
    communityLive.error,
    communityLive.stopWatching,
    communityLive.stopLive,
    communityLive.toggleMic,
    communityLive.toggleCam,
  ]);

  useEffect(() => {
    if (!inlineJoinRequest) return;
    setChannel('community');
    if (inlineJoinRequest.action === 'broadcast') {
      if (communityLive.role === 'watching') {
        communityLive.stopWatching();
        return;
      }
      requestCommunityLiveStart(true);
      setInlineJoinRequest(null);
    } else if (inlineJoinRequest.action === 'watch' && inlineJoinRequest.streamId) {
      if (inlineJoinRequest.scope && inlineJoinRequest.scope !== communityLiveScope) {
        setCommunityLiveScope(inlineJoinRequest.scope);
        return;
      }
      if (communityLive.role === 'watching' && communityLive.activeStream?.streamId !== inlineJoinRequest.streamId) {
        communityLive.stopWatching();
        return;
      }
      if (communityLive.role === 'broadcasting' || communityLive.role === 'watching') {
        setInlineJoinRequest(null);
        return;
      }
      if (!communityLive.scopeReady || !communityLive.liveStreams.some((stream) => stream.streamId === inlineJoinRequest.streamId)) return;
      communityLive.watch(inlineJoinRequest.streamId);
      setInlineJoinRequest(null);
    } else {
      setInlineJoinRequest(null);
    }
  }, [
    inlineJoinRequest,
    communityLive.role,
    communityLive.activeStream?.streamId,
    communityLive.canBroadcast,
    communityLive.scopeReady,
    communityLive.liveStreams,
    communityLiveScope,
    requestCommunityLiveStart,
    communityLive.stopWatching,
    communityLive.watch,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('ican-community-live-streams', { detail: { liveStreams: communityLive.liveStreams.map((stream) => ({ ...stream, scope: communityLiveScope })) } }));
      window.dispatchEvent(new CustomEvent('ican-community-live-state', { detail: {
        scope: communityLiveScope,
        role: communityLive.role,
        activeStream: communityLive.activeStream,
        streamId: communityLive.activeStream?.streamId || null,
        localStream: communityLive.localStream,
        remoteStream: communityLive.remoteStream,
        viewerCount: communityLive.viewerCount,
        micOn: communityLive.micOn,
        camOn: communityLive.camOn,
        error: communityLive.error,
      } }));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [communityLiveScope, communityLive.liveStreams, communityLive.role, communityLive.activeStream, communityLive.localStream, communityLive.remoteStream, communityLive.viewerCount, communityLive.micOn, communityLive.camOn, communityLive.error]);

  // Tapping a "X is live" push notification (or its NOTIFICATION_CLICK
  // message from sw.js when a tab is already open — see MobileView.jsx)
  // should drop the visitor straight into the stream — but only when
  // there's exactly one to drop them into. With several people live at
  // once the notification doesn't say which one it was about, so with 2+
  // candidates this just lands them on the Community tab and lets the
  // live-streams list (bottom of the feed) ask them to choose, same as
  // opening the tab organically does below.
  const [pendingCommunityJoin, setPendingCommunityJoin] = useState(false);
  const [pendingCommunityStreamId, setPendingCommunityStreamId] = useState(null);
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('join') === 'community-live') {
        setPendingCommunityJoin(true);
        setPendingCommunityStreamId(params.get('stream') || null);
        params.delete('join');
        params.delete('stream');
        const rest = params.toString();
        window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
      }
    } catch (_) { /* URL not available */ }

    const onOpenCommunityLive = (event) => {
      if (event.detail?.action === 'broadcast') {
        setInlineCommunityLive(false);
        setOpen(true);
        setChannel('community');
        requestCommunityLiveStart(false);
        return;
      }
      setInlineCommunityLive(false);
      setPendingCommunityStreamId(event.detail?.streamId || null);
      setPendingCommunityJoin(true);
    };
    window.addEventListener('ican-open-community-live', onOpenCommunityLive);
    return () => window.removeEventListener('ican-open-community-live', onOpenCommunityLive);
  }, [requestCommunityLiveStart]);
  useEffect(() => {
    if (!pendingCommunityJoin) return;
    setOpen(true);
    setChannel('community');
    setSelectedThreadId(null);
    if (communityLive.role !== 'idle') {
      setPendingCommunityJoin(false);
      setPendingCommunityStreamId(null);
      return;
    }
    if (pendingCommunityStreamId) {
      const requestedStream = communityLive.liveStreams.find((stream) => stream.streamId === pendingCommunityStreamId);
      if (requestedStream) {
        communityLive.watch(requestedStream.streamId);
        setPendingCommunityJoin(false);
        setPendingCommunityStreamId(null);
      }
      return;
    }
    if (communityLive.liveStreams.length === 1) {
      communityLive.watch(communityLive.liveStreams[0].streamId);
      setPendingCommunityJoin(false);
    } else if (communityLive.liveStreams.length > 1) {
      setPendingCommunityJoin(false);
    }
    // else: still 0 — presence may not have synced yet; stay pending and
    // let this re-run once communityLive.liveStreams changes.
  }, [pendingCommunityJoin, pendingCommunityStreamId, communityLive.liveStreams, communityLive.role]);

  // Landing on the Community tab while exactly one person is live should
  // drop the visitor straight into that stream, the same as tapping the "X
  // is live" push notification does above — not leave them looking at the
  // ordinary Q&A thread list with only the live card as a hint. With
  // several people live at once, forcing one would be picking for them, so
  // this only auto-joins the unambiguous case and otherwise just leaves the
  // live-streams list (bottom of the feed) for them to choose from.
  //
  // Fires on each fresh arrival at the Community tab (widget opened onto
  // it, or switched to from another tab), tracked below rather than on
  // every liveStreams change, so a visitor who explicitly hits "Leave"
  // isn't immediately forced back into the same stream — leaving and coming
  // back (or a stream starting while they're already sitting on the tab,
  // once presence sync catches up) is what re-triggers it.
  const communityViewWasOpenRef = useRef(false);
  const joinedThisCommunityViewRef = useRef(false);
  useEffect(() => {
    const isCommunityViewOpen = open && channel === 'community';
    if (isCommunityViewOpen && !communityViewWasOpenRef.current) {
      joinedThisCommunityViewRef.current = false;
    }
    communityViewWasOpenRef.current = isCommunityViewOpen;

    if (
      isCommunityViewOpen &&
      !joinedThisCommunityViewRef.current &&
      communityLive.role === 'idle' &&
      communityLive.liveStreams.length === 1
    ) {
      communityLive.watch(communityLive.liveStreams[0].streamId);
      joinedThisCommunityViewRef.current = true;
    }
  }, [open, channel, communityLive.liveStreams, communityLive.role]);

  // Smart auto-scroll: jump to the newest message the moment the widget
  // opens or you switch channel/thread/contact (you always want to land on
  // the latest message there), but once you've scrolled up to read older
  // messages, a new one arriving shouldn't yank you back down — only
  // re-pin to the bottom if you were already near it. isNearBottomRef is
  // updated by the onScroll handler below, not by this effect, since it
  // needs to reflect where you were BEFORE the new content was appended.
  const isNearBottomRef = useRef(true);
  const handleListScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      isNearBottomRef.current = true;
    }
  }, [open, channel, selectedThreadId, cmmsActiveContactId, trustActiveContactId]);

  useEffect(() => {
    if (open && scrollRef.current && isNearBottomRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    // communityLive.liveStreams: the live card(s) now render at the bottom
    // of the Community feed like a new message would (see
    // CommunityLiveBanner) — scroll down to reveal one the instant it
    // appears (or disappears) instead of leaving it below the fold until
    // the visitor happens to scroll.
  }, [supportMessages, assistantTyping, communityThreads, cmmsConversation, trustMessages, communityLive.liveStreams]);

  const markChannelRead = (ch) => {
    if (ch === 'support') {
      setSupportUnread(false);
      if (supportConvId) markConversationRead(supportConvId, 'user');
    }
  };

  const handleOpen = () => {
    setOpen(true);
    markChannelRead(channel);
  };

  const handleSwitchChannel = (ch) => {
    if (ch === 'community') setInlineCommunityLive(false);
    setChannel(ch);
    markChannelRead(ch);
  };

  const startDrag = (event) => {
    if (fullScreen || event.button !== 0) return;
    dragMovedRef.current = false;
    dragRef.current = { startX: event.clientX, startY: event.clientY, left: position.left, top: position.top, moved: false };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const left = Math.min(Math.max(8, drag.left + event.clientX - drag.startX), Math.max(8, window.innerWidth - 64));
    const top = Math.min(Math.max(8, drag.top + event.clientY - drag.startY), Math.max(8, window.innerHeight - 64));
    if (Math.abs(event.clientX - drag.startX) > 4 || Math.abs(event.clientY - drag.startY) > 4) {
      drag.moved = true;
      dragMovedRef.current = true;
    }
    setPosition({ left, top });
  };

  const endDrag = () => { dragRef.current = null; setDragging(false); };

  // Reads via refs (not the `identity`/`guestForm` state closures directly) so
  // this is safe to call from a callback captured well before it runs, like
  // the voice recorder's onstop handler — otherwise it would see whatever the
  // guest form held at the moment recording *started*, not what's in it now.
  const ensureIdentity = () => {
    if (identityRef.current) return identityRef.current;
    const name = guestFormRef.current.name.trim();
    const email = guestFormRef.current.email.trim();
    if (!name || !email) {
      setGuestFormError('Please enter your name and email so we can reply.');
      return null;
    }
    const guest = { name, email, isGuest: true };
    setGuestIdentity(guest);
    setIdentity(guest);
    identityRef.current = guest;
    return guest;
  };

  const handleLike = async (messageId) => {
    setCommunityThreads((prev) => prev.map((t) => {
      const bump = (m) => (m.id === messageId && !m.likedByMe
        ? { ...m, likeCount: (m.likeCount || 0) + 1, likedByMe: true }
        : m);
      return { ...bump(t), replies: t.replies.map(bump) };
    }));
    try {
      await likeMessage({ messageId, authId: identity?.isGuest ? null : identity?.authId, guestKey: guestLikeKey });
    } catch (err) {
      console.error('[ChatWidget] failed to like message:', err);
    }
  };

  // Posts to the same public Community board (landing_messages) whether it's
  // typed in the normal Community tab or in the live-stream chat drawer
  // (CommunityLiveStage) — one board, reused everywhere instead of the live
  // stage growing its own separate chat storage.
  const postCommunityMessage = async (body, who, parentId, attachment = null) => {
    const senderAuthId = who.isGuest ? null : who.authId;
    const senderAvatarUrl = who.isGuest ? null : (who.avatarUrl || null);
    const created = parentId
      ? await replyToLandingMessage({ parentId, name: who.name, email: who.email, authId: senderAuthId, message: body, attachment, senderAvatarUrl })
      : await createLandingMessage({ name: who.name, email: who.email, authId: senderAuthId, message: body, isPublic: true, attachment, senderAvatarUrl });
    setCommunityThreads(await fetchPublicThreads(50, { authId: senderAuthId, guestKey: guestLikeKey }));
    return created;
  };

  const [liveChatDraft, setLiveChatDraft] = useState('');
  const [liveChatSending, setLiveChatSending] = useState(false);
  const [liveChatError, setLiveChatError] = useState('');
  const handleSendLiveChat = async () => {
    const body = liveChatDraft.trim();
    if (!body || liveChatSending) return;
    const who = ensureIdentity();
    if (!who) { setLiveChatError(guestFormError || 'Enter your name and email in the Community tab to chat.'); return; }
    setLiveChatSending(true);
    setLiveChatError('');
    try {
      await postCommunityMessage(body, who, null);
      setLiveChatDraft('');
    } catch (err) {
      console.error('[ChatWidget] live chat send failed:', err);
      setLiveChatError('Could not send — try again.');
    } finally {
      setLiveChatSending(false);
    }
  };

  // Asks the AI to answer the customer's latest message in this support thread. The server decides whether it needs answering and
  // writes the reply into the thread (it also reaches us through the realtime subscription; dedupe keeps one copy). One request at a
  // time: a message sent while the AI is still writing makes it look again once it is done, so no message is left unanswered.
  const askAssistantToReply = async (convId) => {
    if (!convId) return;
    if (assistantBusyRef.current) { assistantAgainRef.current = true; return; }
    assistantBusyRef.current = true;
    setAssistantTyping(true);
    try {
      do {
        assistantAgainRef.current = false;
        const message = await requestAssistantReply(convId);
        // Ignore an answer for a thread that is no longer the one on screen.
        if (message && supportConvIdRef.current === convId) {
          isNearBottomRef.current = true;
          setSupportMessages((prev) => dedupe(prev, message));
        }
      } while (assistantAgainRef.current);
    } finally {
      assistantBusyRef.current = false;
      setAssistantTyping(false);
    }
  };

  // Shared per-channel routing for both a typed message and a recorded voice
  // note (sent as VOICE_NOTE_PREFIX + url) — the two compose paths differ
  // only in how `body` is produced.
  const deliverMessage = async (body, who, attachment = null) => {
      if (channel === 'cmms') {
        if (!cmmsActiveContactId) {
          setCmmsComposeError('Choose someone to message first.');
          return;
        }
        const recipientIds = cmmsActiveContactId === ALL_CMMS_RECIPIENTS
          ? cmmsRecipients.map((member) => member.id)
          : [cmmsActiveContactId];
        if (recipientIds.length === 0) throw new Error('There are no other CMMS employees to message.');
        const results = await Promise.all(recipientIds.map((recipientId) => cmmsMessagingService.sendReportMessage(
          cmmsCompanyId,
          null,
          body,
          recipientId,
          'comment'
        )));
        const failed = results.find((result) => !result.success);
        if (failed) throw new Error(failed.error || 'Unable to send CMMS message.');
        setCmmsComposeError('');
        if (cmmsActiveContactId === ALL_CMMS_RECIPIENTS) {
          const messagesResult = await cmmsMessagingService.getUserMessages(cmmsCompanyId);
          if (messagesResult.success) setCmmsMessages(oldestFirst(messagesResult.data));
        } else {
          const convResult = await cmmsMessagingService.getConversationWithUser(cmmsCompanyId, cmmsActiveContactId);
          if (convResult?.success) setCmmsConversation(convResult.data || []);
        }
        return results
          .filter((result) => result.success && result.data?.id)
          .map((result) => ({ table: 'cmms_report_messages', id: result.data.id }));
      } else if (channel === 'trust') {
        if (!trustActiveContactId) {
          setTrustComposeError('Choose someone to message first.');
          return;
        }
        const contact = trustMembers.find((m) => m.user_id === trustActiveContactId);
        const message = trustActiveContactId === ALL_TRUST_MEMBERS ? body : `@${contact?.name || 'Member'} ${body}`;
        const result = await sendGroupMessage({ groupId: trustGroupId, userId: identity.authId, userEmail: identity.email, message });
        if (!result.success) throw new Error(result.error || 'Unable to send Trust & SACCO message.');
        setTrustComposeError('');
        const messages = await getGroupMessages(trustGroupId);
        setTrustMessages(oldestFirst(messages || []));
        return result.data?.id ? [{ table: 'group_messages', id: result.data.id }] : [];
      } else if (channel === 'community') {
        const created = await postCommunityMessage(body, who, selectedThreadId, attachment);
        return created?.id ? [{ table: 'landing_messages', id: created.id }] : [];
      } else {
        const key = who.isGuest ? 'guest' : `user_${who.userId}`;
        let convId = supportConvId;
        if (!convId) {
          // Starting a brand-new conversation needs a server-generated id --
          // there's nothing to queue offline for a conversation that doesn't
          // exist yet. Once the first message has gone through online,
          // convId is cached (storeConversationId) and every later reply
          // can be typed and queued offline like any other message below.
          if (!navigator.onLine) {
            throw new Error("Connect to the internet to start a new support conversation. After that, you can reply offline and it'll send automatically.");
          }
          const conv = await createConversation({
            name: who.name,
            email: who.email,
            userId: who.userId || null,
            role: who.role || 'guest',
            portal: 'landing',
            subject: 'Support chat',
          });
          convId = conv.id;
          storeConversationId(key, convId);
          setSupportConvId(convId);
        }
        const senderRole = who.isGuest ? 'guest' : (who.role || 'guest');
        const senderAvatarUrl = who.isGuest ? null : (who.avatarUrl || null);

        if (!navigator.onLine) {
          // WhatsApp-style offline send: queue the real insert for
          // syncManager (see 'chat_message' in syncManager.js) and show the
          // message immediately, marked pending, exactly like queued
          // transactions elsewhere in the app.
          const pendingId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const pendingMsg = {
            id: pendingId,
            conversation_id: convId,
            sender_role: senderRole,
            sender_name: who.name || null,
            sender_avatar_url: senderAvatarUrl,
            body,
            attachment_url: attachment?.url || null,
            attachment_type: attachment?.type || null,
            attachment_name: attachment?.name || null,
            created_at: new Date().toISOString(),
            pendingSync: true,
          };
          await queueAction('chat_message', { conversationId: convId, senderRole, senderName: who.name, senderAvatarUrl, body, attachment });
          setSupportMessages((prev) => dedupe(prev, pendingMsg));
          return [{ table: 'chat_messages', id: pendingId, pending: true }];
        }

        const msg = await sendMessage(convId, { senderRole, senderName: who.name, senderAvatarUrl, body, attachment });
        setSupportMessages((prev) => dedupe(prev, msg));
        askAssistantToReply(convId); // not awaited: the customer's message is sent; the AI's answer arrives when it is written
        return msg?.id ? [{ table: 'chat_messages', id: msg.id }] : [];
      }
  };

  // Attachments only exist on chat_messages/landing_messages — cmms/trust
  // messaging has its own separate tables with no attachment column, so the
  // picker is only shown for the support/community channels (see composer
  // JSX below); deliverMessage's attachment argument is simply unused for
  // those two branches.
  const canAttachImage = channel === 'support' || channel === 'community';

  const handlePickImage = () => fileInputRef.current?.click();

  const handleImageSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachmentError('');
    setAttachmentUploading(true);
    try {
      setPendingAttachment(await uploadChatImage(file));
    } catch (err) {
      setAttachmentError(err.message || 'Could not upload image');
    } finally {
      setAttachmentUploading(false);
    }
  };

  const handleSend = async () => {
    const body = draft.trim();
    if ((!body && !(canAttachImage && pendingAttachment)) || sending || attachmentUploading) return;

    const who = ensureIdentity();
    if (!who) return;

    setSending(true);
    isNearBottomRef.current = true;
    try {
      await deliverMessage(body, who, canAttachImage ? pendingAttachment : null);
      setDraft('');
      setPendingAttachment(null);
      setSupportComposeError('');
    } catch (err) {
      console.error('[ChatWidget] send failed:', err);
      if (channel === 'cmms') setCmmsComposeError(err.message || 'Unable to send CMMS message.');
      if (channel === 'trust') setTrustComposeError(err.message || 'Unable to send Trust & SACCO message.');
      if (channel === 'support') setSupportComposeError(err.message || 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const startVoiceRecording = async () => {
    setVoiceError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];

      const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      voiceRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) voiceChunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (voiceTimerRef.current) clearInterval(voiceTimerRef.current);

        const action = voiceActionRef.current;
        voiceActionRef.current = null;
        if (action !== 'preview') {
          setVoicePhase('idle');
          return;
        }

        const blob = new Blob(voiceChunksRef.current, { type: 'audio/webm' });
        if (blob.size === 0) {
          setVoicePhase('idle');
          return;
        }

        voicePreviewBlobRef.current = blob;
        setVoicePreviewUrl(URL.createObjectURL(blob));
        setVoicePhase('preview');
      };

      recorder.start();
      setVoiceElapsed(0);
      setVoicePhase('recording');
      voiceTimerRef.current = setInterval(() => setVoiceElapsed((s) => s + 1), 1000);
    } catch (err) {
      console.error('Voice note recording failed:', err);
      setVoiceError(err?.name === 'NotAllowedError' ? 'Microphone permission denied' : 'Could not access microphone');
    }
  };

  // Stops recording and moves to the preview phase — it does not send yet.
  const stopVoiceRecording = () => {
    if (voiceRecorderRef.current && voicePhase === 'recording') {
      voiceActionRef.current = 'preview';
      voiceRecorderRef.current.stop();
    }
  };

  // Discards whatever's in progress: mid-recording (stops without keeping
  // audio) or a recorded-but-unsent preview (drops the blob).
  const cancelVoiceRecording = () => {
    if (voiceRecorderRef.current && voicePhase === 'recording') {
      voiceActionRef.current = 'discard';
      voiceRecorderRef.current.stop();
      return;
    }
    voicePreviewBlobRef.current = null;
    setVoicePreviewUrl(null);
    if (voiceTimerRef.current) clearInterval(voiceTimerRef.current);
    setVoicePhase('idle');
  };

  // Uploads and sends the previewed voice note.
  const sendVoiceNote = async () => {
    const blob = voicePreviewBlobRef.current;
    if (!blob) {
      setVoicePhase('idle');
      return;
    }
    const who = ensureIdentity();
    if (!who) return;

    setVoicePhase('uploading');
    isNearBottomRef.current = true;
    const result = await uploadVoiceNote(blob);
    if (result.success) {
      try {
        const links = await deliverMessage(VOICE_NOTE_PREFIX + result.url, who);
        if (result.retentionId && links?.length) {
          await linkVoiceNoteMessages(result.retentionId, links);
        }
      } catch (err) {
        console.error('[ChatWidget] voice note send failed:', err);
        if (channel === 'cmms') setCmmsComposeError(err.message || 'Unable to send CMMS message.');
        else if (channel === 'trust') setTrustComposeError(err.message || 'Unable to send Trust & SACCO message.');
        else setVoiceError(err.message || 'Unable to send voice note.');
      }
    } else {
      setVoiceError(result.error || 'Upload failed');
    }
    voicePreviewBlobRef.current = null;
    setVoicePreviewUrl(null);
    setVoicePhase('idle');
  };

  const handleDraftChange = (event) => {
    setDraft(event.target.value);
    event.target.style.height = 'auto';
    event.target.style.height = `${Math.min(event.target.scrollHeight, 144)}px`;
  };

  if (hidden || !identityReady) return null;

  const needsGuestForm = !identity;

  return (
    <>
      {!identity?.isGuest && <VoiceNoteRetentionPrompt ownerId={identity?.authId} />}
      {/* Forces itself over everything — open widget, closed widget, whatever
          tab/stage is showing — the instant a call rings in, WhatsApp-style.
          Accepting opens the widget too, so the active-call UI underneath
          (CallStage for video, CallDock for audio) isn't hidden behind a
          closed bubble the moment this overlay goes away. */}
      <IncomingCallOverlay
        call={call}
        onAccept={handleAcceptCall}
        onPickRingtone={handlePickRingtone}
        ringtoneName={ringtoneName}
      />
      {liveAudiencePickerOpen && createPortal((
        <div className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm" onClick={() => { setLiveAudiencePickerOpen(false); setPendingLiveStart(null); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="live-audience-title" className="w-full max-w-sm rounded-2xl border border-white/10 bg-slate-950 p-5 text-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-rose-300"><Radio className="h-3.5 w-3.5" /> Pitchin Live</p>
                <h2 id="live-audience-title" className="mt-1 text-lg font-bold">Who can watch?</h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">Live video streams directly to viewers. IcanEra does not record or store it. When you start, your browser will ask for camera and microphone access; phones use the rear camera when available.</p>
              </div>
              <button type="button" onClick={() => { setLiveAudiencePickerOpen(false); setPendingLiveStart(null); }} className="rounded-full p-2 text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Cancel live setup"><X className="h-4 w-4" /></button>
            </div>
            <div className="mt-4 space-y-2">
              <button type="button" onClick={() => setLiveAudienceChoice('public')} className={`w-full rounded-xl border p-3 text-left ${liveAudienceChoice === 'public' ? 'border-rose-400/50 bg-rose-400/10' : 'border-white/10 bg-white/[0.03]'}`}>
                <span className="block text-sm font-semibold text-white">Public · everyone</span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">Anyone can find the stream in the Pitchin and Community live feeds. This is the default.</span>
              </button>
              <button type="button" onClick={() => setLiveAudienceChoice('invite')} className={`w-full rounded-xl border p-3 text-left ${liveAudienceChoice === 'invite' ? 'border-cyan-400/50 bg-cyan-400/10' : 'border-white/10 bg-white/[0.03]'}`}>
                <span className="block text-sm font-semibold text-white">Private · invite link only</span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">Keep this live out of public feeds. Only people with the invite link can join.</span>
              </button>
            </div>
            <button type="button" onClick={() => chooseLiveAudience(liveAudienceChoice)} className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-rose-500 px-4 text-sm font-bold text-white hover:bg-rose-400"><Radio className="h-4 w-4" /> Start {liveAudienceChoice === 'public' ? 'public' : 'private'} live</button>
          </section>
        </div>
      ), document.body)}
      {boardroom && (
        <div className="fixed inset-0 z-[1000] bg-black">
          <LiveBoardroom
            groupId={boardroom.groupId}
            groupName={boardroom.groupName}
            members={boardroom.members}
            creatorId={boardroom.creatorId}
            context={boardroom.context}
            onClose={() => setBoardroom(null)}
            autoStart
          />
        </div>
      )}
      {lightboxSrc && <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />}
    <div className="fixed z-[999]" style={fullScreen ? undefined : { left: position.left, top: position.top }}>
      <style>{`
          .ican-classic-chat { animation: ican-pop .22s ease both; background: #fffdf8; border-color: rgba(196,160,82,.55); color: #1e293b; box-shadow: 0 24px 48px -20px rgba(122,90,18,.45); }
          .ican-classic-head { background: linear-gradient(180deg, #fffdf8, #f6ecd2); border-bottom: 1px solid rgba(196,160,82,.55); color: #5c430d; position: relative; }
          .ican-classic-head::after { content: ''; position: absolute; left: 50%; bottom: -4px; width: 7px; height: 7px; background: #c4a052; transform: translateX(-50%) rotate(45deg); box-shadow: 0 0 0 3px #fffdf8; z-index: 2; }
          .ican-classic-head button, .ican-classic-head button svg { color: #7a5a12 !important; }
          .ican-classic-head button:hover { background: rgba(196,160,82,.18) !important; }
          .ican-title { font-family: "Playfair Display", Georgia, "Times New Roman", serif; font-weight: 700; font-size: .95rem; color: #1e293b; }
          .ican-sub { font-size: .68rem; color: #8a6a1f; letter-spacing: .02em; }
          .ican-medallion { display: grid; place-items: center; flex: none; width: 2.1rem; height: 2.1rem; border-radius: 999px; background: radial-gradient(circle at 30% 28%, #fff, #f1e2b8); border: 1px solid rgba(184,137,43,.55); box-shadow: inset 0 0 0 3px #fff, 0 4px 10px -6px #b8892b; }
          .ican-medallion svg { color: #b8892b; }
          .ican-tabs { background: #fbf5e4; border-bottom: 1px solid rgba(196,160,82,.35); padding-top: .65rem; }
          .ican-ctab { border-radius: 999px; border: 1px solid rgba(196,160,82,.4); background: #fffdf8; color: #7a5a12; font-weight: 700; transition: background-color .15s ease, box-shadow .15s ease; }
          .ican-ctab:hover { background: rgba(196,160,82,.14); }
          .ican-ctab.is-active { background: linear-gradient(135deg, #d9b765, #b8892b); border-color: #b8892b; color: #fff; box-shadow: 0 6px 14px -8px #b8892b; }
          .ican-body { background: #fffdf8; }
          .ican-fab { background: radial-gradient(circle at 30% 28%, #fffaf0, #e8d49a 70%, #c4a052); color: #7a5a12; border: 1px solid #b8892b; box-shadow: inset 0 0 0 3px #fffdf8, 0 10px 24px -8px rgba(122,90,18,.6); }
          .ican-classic-chat.is-dark { background: #0f172a; border-color: rgba(196,160,82,.4); color: #e2e8f0; }
          .is-dark .ican-classic-head { background: linear-gradient(180deg, #1e293b, #0f172a); color: #e6c980; border-bottom-color: rgba(196,160,82,.4); }
          .is-dark .ican-classic-head::after { box-shadow: 0 0 0 3px #0f172a; }
          .is-dark .ican-classic-head button, .is-dark .ican-classic-head button svg { color: #e6c980 !important; }
          .is-dark .ican-title { color: #f8fafc; }
          .is-dark .ican-sub { color: #e6c980; }
          .is-dark .ican-medallion { background: radial-gradient(circle at 30% 28%, #334155, #1e293b); box-shadow: inset 0 0 0 3px #0f172a; }
          .is-dark .ican-tabs { background: #0f172a; border-bottom-color: rgba(196,160,82,.3); }
          .is-dark .ican-ctab { background: transparent; color: #e6c980; }
          .is-dark .ican-ctab.is-active { color: #1e1b0f; }
          .is-dark .ican-body { background: #0b1220; }
          /* classic treatment for every message page (support, community, CMMS, trust, threads, composer) */
          .ican-classic-chat .bg-gradient-to-br, .ican-classic-chat .bg-gradient-to-r { background-image: linear-gradient(135deg, #d9b765, #b8892b) !important; color: #fff; box-shadow: 0 6px 14px -8px #b8892b; }
          .ican-classic-chat .bg-white { background-color: #fffdf8 !important; }
          .ican-classic-chat .bg-slate-50 { background-color: #fbf5e4 !important; }
          .ican-classic-chat .border-slate-200, .ican-classic-chat [class*="border-slate-700"] { border-color: rgba(196,160,82,.4) !important; }
          .ican-classic-chat .text-slate-800 { color: #2b2210 !important; }
          .ican-classic-chat .text-slate-400, .ican-classic-chat .text-slate-500 { color: #8a7a52 !important; }
          .ican-classic-chat [class*="text-indigo-"] { color: #8a6a1f !important; }
          .ican-classic-chat .bg-indigo-500\\/10 { background-color: rgba(196,160,82,.18) !important; }
          .ican-classic-chat [class*="focus:border-indigo-500"]:focus { border-color: #b8892b !important; box-shadow: 0 0 0 3px rgba(196,160,82,.2); }
          .ican-classic-chat .hover\\:bg-slate-100:hover, .ican-classic-chat .hover\\:bg-slate-50:hover { background-color: rgba(196,160,82,.14) !important; }
          .ican-classic-chat .rounded-xl.border, .ican-classic-chat .rounded-lg.border { border-radius: 14px; }
          .ican-classic-chat .uppercase { font-family: "Playfair Display", Georgia, serif; letter-spacing: .14em; }
          .ican-classic-chat textarea, .ican-classic-chat input { font-family: Georgia, "Times New Roman", serif; }
          .ican-classic-chat .overflow-y-auto > * { animation: ican-rise .35s ease both; }
          @keyframes ican-pop { from { opacity: 0; scale: .96; } to { opacity: 1; scale: 1; } }
          @media (prefers-reduced-motion: reduce) { .ican-classic-chat { animation: none; } }
          @keyframes ican-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
          @media (prefers-reduced-motion: reduce) { .ican-classic-chat .overflow-y-auto > * { animation: none; } }
          .ican-classic-chat.is-dark .bg-white, .ican-classic-chat.is-dark .bg-slate-50 { background-color: #131c30 !important; }
          .ican-classic-chat.is-dark .text-slate-800, .ican-classic-chat.is-dark .text-slate-100 { color: #f1e9d2 !important; }
          .ican-classic-chat.is-dark .text-slate-400, .ican-classic-chat.is-dark .text-slate-500, .ican-classic-chat.is-dark .text-slate-300 { color: #b9a877 !important; }
          .ican-classic-chat.is-dark [class*="text-indigo-"] { color: #e6c980 !important; }
          .ican-classic-chat.is-dark .bg-gradient-to-br, .ican-classic-chat.is-dark .bg-gradient-to-r { color: #1e1b0f; }
          .ican-classic-head { padding-top: .3rem !important; padding-bottom: .3rem !important; gap: .5rem; }
          .ican-classic-head::after { display: none; }
          .ican-sub { display: none !important; }
          .ican-title { font-size: .85rem; line-height: 1.2; }
          .ican-medallion { width: 1.6rem; height: 1.6rem; box-shadow: inset 0 0 0 2px #fff; }
          .ican-medallion svg { width: .9rem; height: .9rem; }
          .ican-classic-head button { min-height: 0 !important; min-width: 0 !important; height: auto !important; width: auto !important; padding: .3rem !important; border-radius: 8px !important; background: transparent !important; border: 0 !important; box-shadow: none !important; }
          .ican-classic-head button svg { width: 1rem; height: 1rem; }
          .ican-tabs { padding: .3rem .5rem !important; gap: .3rem !important; }
          .ican-ctab { min-height: 0 !important; height: auto !important; padding: .25rem .5rem !important; font-size: .72rem !important; line-height: 1.2; }
      `}</style>
      {open && !fullScreen && (
        <div
          aria-hidden="true"
          onClick={() => setOpen(false)}
          className="fixed inset-0 bg-[#2b2210]/40 backdrop-blur-[2px]"
        />
      )}
      {open && (
        <div
          className={`${fullScreen ? 'fixed inset-0 h-[100dvh] w-full rounded-none' : 'fixed left-1/2 top-1/2 h-[min(28rem,calc(100dvh-2rem))] w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-[18px]'} ican-classic-chat ${dark ? 'is-dark' : ''} flex flex-col overflow-hidden border shadow-2xl`}
        >
          <div className={`ican-classic-head flex items-center justify-between gap-2 px-4 ${channel === 'cmms' || channel === 'trust' ? 'py-2' : 'py-3'}`}>
            <span className="ican-medallion" aria-hidden="true">{channel === 'trust' ? <Shield className="h-4 w-4" /> : channel === 'cmms' ? <Briefcase className="h-4 w-4" /> : channel === 'community' ? <Globe className="h-4 w-4" /> : <Headphones className="h-4 w-4" />}</span>
            <div className="min-w-0 flex-1">
              <p className="ican-title truncate">{channel === 'community' ? 'Community' : channel === 'cmms' ? 'CMMS' : channel === 'trust' ? (trustGroupName || 'Trust & SACCO') : 'IcanEra Support'}</p>
              {channel !== 'cmms' && channel !== 'trust' && <p className="ican-sub">
                {channel === 'community' ? 'Public Q&A — everyone can read this' : 'AI answers right away · the team follows up'}
              </p>}
            </div>
            <div className="flex items-center gap-1">
              {channel === 'support' && <CallButtons call={supportCall} onAudio={() => supportCall.startCall(false, 'Support team')} onVideo={() => supportCall.startCall(true, 'Support team')} onLight />}
              {channel === 'community' && communityLive.canBroadcast && (
                <button onClick={() => requestCommunityLiveStart(false)} className="rounded-lg p-1.5 text-white hover:bg-white/20 transition" title="Go live to Community">
                  <Radio className="h-4 w-4" />
                </button>
              )}
              <button onClick={() => setFullScreen((value) => !value)} className="rounded-lg p-1.5 hover:bg-white/20 transition" title={fullScreen ? 'Exit full screen' : 'Open full screen'}>
                {fullScreen ? <Minimize className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
              </button>
              <button onClick={() => { setOpen(false); setFullScreen(false); }} className="rounded-lg p-1.5 hover:bg-white/20 transition" title="Close"><X className="h-4 w-4" /></button>
            </div>
          </div>

          {showCallStage && <CallStage call={call} />}
          {!showCallStage && <CallDock call={call} dark={dark} tint={channel === 'trust' ? 'amber' : 'indigo'} />}
          {showCommunityLiveStage && !inlineCommunityLive && (
            <CommunityLiveStage
              live={communityLive}
              messages={communityThreads}
              onLike={handleLike}
              draft={liveChatDraft}
              onDraftChange={setLiveChatDraft}
              onSend={handleSendLiveChat}
              sending={liveChatSending}
              error={liveChatError}
              scopeLabel={communityLiveScope === 'community' ? 'Community' : 'Private link'}
              inviteUrl={privateLiveInviteUrl}
              inviteMessage={liveInviteMessage}
              onCopyInvite={copyPrivateLiveInvite}
              onStopLive={stopCommunityLive}
            />
          )}

          <div className="ican-tabs flex gap-1.5 px-3 py-2">
            <button
              onClick={() => handleSwitchChannel('support')}
              className={`ican-ctab flex flex-1 items-center justify-center gap-1.5 px-2 py-1.5 text-xs ${
                channel === 'support'
                  ? 'is-active'
                  : ''
              }`}
            >
              <Headphones className="h-3.5 w-3.5" /> Support
              {supportUnread && channel !== 'support' && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
            </button>
            <button
              onClick={() => handleSwitchChannel('community')}
              className={`ican-ctab flex flex-1 items-center justify-center gap-1.5 px-2 py-1.5 text-xs ${
                channel === 'community'
                  ? 'is-active'
                  : ''
              }`}
            >
              <Globe className="h-3.5 w-3.5" /> Community
              {communityLive.liveStreams.length > 0 && channel !== 'community' && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}
            </button>
            {hasCmmsAccess && (
              <button
                onClick={() => handleSwitchChannel('cmms')}
                className={`ican-ctab flex flex-1 items-center justify-center gap-1.5 px-2 py-1.5 text-xs ${
                  channel === 'cmms'
                    ? 'is-active'
                    : ''
                }`}
              >
                <Briefcase className="h-3.5 w-3.5" /> CMMS
                {cmmsBoardroomPresence.isActive && channel !== 'cmms' && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}
              </button>
            )}
            {hasTrustAccess && (
              <button
                onClick={() => handleSwitchChannel('trust')}
                className={`ican-ctab flex flex-1 items-center justify-center gap-1.5 px-2 py-1.5 text-xs ${
                  channel === 'trust'
                    ? 'is-active'
                    : ''
                }`}
              >
                <Shield className="h-3.5 w-3.5" /> Trust
                {trustBoardroomPresence.isActive && channel !== 'trust' && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}
              </button>
            )}
          </div>

          <div ref={scrollRef} onScroll={handleListScroll} className="ican-body flex-1 space-y-2 overflow-y-auto px-3 py-3">
            {channel === 'cmms' ? (
              cmmsLoading && cmmsMessages.length === 0 && cmmsTasks.length === 0 && cmmsRecipients.length === 0 ? (
                <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>Loading your CMMS work feed...</p>
              ) : cmmsActiveContactId ? (
                <>
                  <div className={`sticky top-0 z-10 -mx-3 -mt-3 mb-2 flex items-center gap-2 border-b px-3 py-2 ${dark ? 'border-slate-700/50 bg-slate-950' : 'border-slate-200 bg-slate-50'}`}>
                    <button onClick={() => setCmmsActiveContactId('')} className="flex-shrink-0 rounded-full p-1 hover:bg-black/10" title="Back to teammates">
                      <ArrowLeft className={`h-4 w-4 ${dark ? 'text-slate-300' : 'text-slate-600'}`} />
                    </button>
                    <ContactAvatar
                      id={cmmsActiveContactId}
                      name={cmmsRecipients.find((m) => m.id === cmmsActiveContactId)?.name}
                      broadcast={cmmsActiveContactId === ALL_CMMS_RECIPIENTS}
                    />
                    <span className={`truncate text-sm font-semibold ${dark ? 'text-slate-100' : 'text-slate-800'}`}>
                      {cmmsActiveContactId === ALL_CMMS_RECIPIENTS ? 'All CMMS employees' : (cmmsRecipients.find((m) => m.id === cmmsActiveContactId)?.name || cmmsRecipients.find((m) => m.id === cmmsActiveContactId)?.email || 'CMMS member')}
                    </span>
                    <CallButtons
                      call={cmmsActiveContactId === ALL_CMMS_RECIPIENTS ? { canCall: cmmsRecipients.length > 0 } : cmmsCall}
                      onAudio={() => callCmmsContact(false)}
                      onVideo={() => callCmmsContact(true)}
                      dark={dark}
                      hideAudio={cmmsActiveContactId === ALL_CMMS_RECIPIENTS}
                      videoLabel={cmmsActiveContactId === ALL_CMMS_RECIPIENTS ? 'Start/join the CMMS video call' : 'Video call'}
                    />
                  </div>
                  {cmmsActiveContactId === ALL_CMMS_RECIPIENTS ? (
                    cmmsMessages.length === 0 ? <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>No broadcast messages yet.</p> : cmmsMessages.map((message) => {
                      const isOwnMessage = message.sender_email?.toLowerCase() === identity?.email?.toLowerCase();
                      return (
                        <div key={message.id} className={`mb-2 flex ${isOwnMessage ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[85%] rounded-2xl px-3 py-2 ${
                            isOwnMessage
                              ? 'bg-gradient-to-br from-indigo-500 to-purple-600 text-white rounded-br-md'
                              : dark ? 'border border-slate-700/50 bg-white/5 text-slate-100 rounded-bl-md' : 'border border-slate-200 bg-white text-slate-800 rounded-bl-md'
                          }`}>
                            <p className={`text-[10px] font-semibold uppercase tracking-wide ${isOwnMessage ? 'text-white/75' : 'text-indigo-400'}`}>
                              {isOwnMessage ? `You → ${message.recipient_name || 'CMMS member'}` : (message.sender_name || message.sender_email || 'CMMS team')}
                            </p>
                            <MessageBody text={message.message_text || message.body || ''} className="mt-0.5 whitespace-pre-wrap break-words text-sm" tint={isOwnMessage ? 'white' : 'cyan'} />
                            {message.created_at && <p className={`mt-1 text-right text-[10px] ${isOwnMessage ? 'text-white/70' : dark ? 'text-slate-500' : 'text-slate-400'}`}>{new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>}
                          </div>
                        </div>
                      );
                    })
                  ) : cmmsConversationLoading ? (
                    <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>Loading conversation...</p>
                  ) : cmmsConversation.length === 0 ? (
                    <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>No messages yet — say hello!</p>
                  ) : cmmsConversation.map((message) => {
                    const isOwnMessage = message.sender_id
                      ? (message.sender_id === identity?.userId || message.sender_id === identity?.authId)
                      : message.sender_email?.toLowerCase() === identity?.email?.toLowerCase();
                    return (
                      <div key={message.id} className={`mb-2 flex ${isOwnMessage ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[85%] rounded-2xl px-3 py-2 ${
                          isOwnMessage
                            ? 'bg-gradient-to-br from-indigo-500 to-purple-600 text-white rounded-br-md'
                            : dark ? 'border border-slate-700/50 bg-white/5 text-slate-100 rounded-bl-md' : 'border border-slate-200 bg-white text-slate-800 rounded-bl-md'
                        }`}>
                          <MessageBody text={message.message_text || message.body || ''} className="whitespace-pre-wrap break-words text-sm" tint={isOwnMessage ? 'white' : 'cyan'} />
                          {message.created_at && <p className={`mt-1 text-right text-[10px] ${isOwnMessage ? 'text-white/70' : dark ? 'text-slate-500' : 'text-slate-400'}`}>{new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>}
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : (
                <>
                  <BoardroomLiveBanner participantCount={cmmsBoardroomPresence.participantCount} onJoin={openCmmsBoardroom} dark={dark} />
                  <section>
                    <p className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${dark ? 'text-slate-400' : 'text-slate-500'}`}>Assigned tasks</p>
                    {cmmsTasks.length === 0 ? <p className={`rounded-xl border px-3 py-2 text-xs ${dark ? 'border-slate-700/50 text-slate-500' : 'border-slate-200 text-slate-400'}`}>No CMMS tasks are assigned to you.</p> : cmmsTasks.map((task) => (
                      <div key={task.id} className={`mb-2 rounded-xl border px-3 py-2 ${dark ? 'border-slate-700/50 bg-white/5 text-slate-100' : 'border-slate-200 bg-white text-slate-800'}`}>
                        <div className="flex items-start justify-between gap-2"><p className="text-sm font-medium">{task.job_title || 'Assigned task'}</p><span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold capitalize text-indigo-400">{(task.assignment_status || 'pending').replace('_', ' ')}</span></div>
                        {task.job_description && <p className={`mt-1 text-xs ${dark ? 'text-slate-400' : 'text-slate-500'}`}>{task.job_description}</p>}
                        {task.due_date && <p className={`mt-1 text-[10px] ${dark ? 'text-slate-500' : 'text-slate-400'}`}>Due {new Date(task.due_date).toLocaleDateString()}</p>}
                      </div>
                    ))}
                  </section>
                  <section className="pt-2">
                    <p className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${dark ? 'text-slate-400' : 'text-slate-500'}`}>Message a teammate</p>
                    {cmmsRecipients.length === 0 ? (
                      <p className={`rounded-xl border px-3 py-2 text-xs ${dark ? 'border-slate-700/50 text-slate-500' : 'border-slate-200 text-slate-400'}`}>No teammates to message yet.</p>
                    ) : (
                      <div className="space-y-1">
                        {cmmsRecipients.length > 1 && (
                          <button
                            onClick={() => { setCmmsActiveContactId(ALL_CMMS_RECIPIENTS); setCmmsComposeError(''); }}
                            className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition ${dark ? 'hover:bg-white/5' : 'hover:bg-slate-100'}`}
                          >
                            <ContactAvatar broadcast />
                            <span className={`truncate text-sm font-medium ${dark ? 'text-slate-100' : 'text-slate-800'}`}>All CMMS employees</span>
                          </button>
                        )}
                        {cmmsRecipients.map((member) => (
                          <button
                            key={member.id}
                            onClick={() => { setCmmsActiveContactId(member.id); setCmmsComposeError(''); }}
                            className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition ${dark ? 'hover:bg-white/5' : 'hover:bg-slate-100'}`}
                          >
                            <ContactAvatar id={member.id} name={member.name || member.email} />
                            <span className={`truncate text-sm font-medium ${dark ? 'text-slate-100' : 'text-slate-800'}`}>{member.name || member.email}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )
            ) : channel === 'trust' ? (
              trustLoading && trustMembers.length === 0 ? (
                <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>Loading your Trust & SACCO feed...</p>
              ) : trustActiveContactId ? (
                <>
                  <div className={`sticky top-0 z-10 -mx-3 -mt-3 mb-2 flex items-center gap-2 border-b px-3 py-2 ${dark ? 'border-slate-700/50 bg-slate-950' : 'border-slate-200 bg-slate-50'}`}>
                    <button onClick={() => setTrustActiveContactId('')} className="flex-shrink-0 rounded-full p-1 hover:bg-black/10" title="Back to members">
                      <ArrowLeft className={`h-4 w-4 ${dark ? 'text-slate-300' : 'text-slate-600'}`} />
                    </button>
                    <ContactAvatar
                      id={trustActiveContactId}
                      name={trustMembers.find((m) => m.user_id === trustActiveContactId)?.name}
                      broadcast={trustActiveContactId === ALL_TRUST_MEMBERS}
                    />
                    <span className={`truncate text-sm font-semibold ${dark ? 'text-slate-100' : 'text-slate-800'}`}>
                      {trustActiveContactId === ALL_TRUST_MEMBERS ? 'All group members' : (trustMembers.find((m) => m.user_id === trustActiveContactId)?.name || 'Member')}
                    </span>
                    <CallButtons
                      call={trustActiveContactId === ALL_TRUST_MEMBERS ? { canCall: trustMembers.length > 0 } : trustCall}
                      onAudio={() => callTrustContact(false)}
                      onVideo={() => callTrustContact(true)}
                      dark={dark}
                      hideAudio={trustActiveContactId === ALL_TRUST_MEMBERS}
                      videoLabel={trustActiveContactId === ALL_TRUST_MEMBERS ? 'Start/join the group video call' : 'Video call'}
                    />
                  </div>
                  {trustActiveConversation.length === 0 ? (
                    <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>No messages yet — say hello!</p>
                  ) : trustActiveConversation.map((message) => {
                    const isOwnMessage = message.user_id === identity?.authId;
                    return (
                      <div key={message.id} className={`mb-2 flex ${isOwnMessage ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[85%] rounded-2xl px-3 py-2 ${
                          isOwnMessage
                            ? 'bg-gradient-to-br from-amber-500 to-orange-600 text-white rounded-br-md'
                            : dark ? 'border border-slate-700/50 bg-white/5 text-slate-100 rounded-bl-md' : 'border border-slate-200 bg-white text-slate-800 rounded-bl-md'
                        }`}>
                          {!isOwnMessage && (
                            <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                              {trustMembers.find((m) => m.user_id === message.user_id)?.name || message.user_email || 'Member'}
                            </p>
                          )}
                          <MessageBody text={message.message} className="whitespace-pre-wrap break-words text-sm" tint={isOwnMessage ? 'white' : 'cyan'} />
                          {message.created_at && <p className={`mt-1 text-right text-[10px] ${isOwnMessage ? 'text-white/70' : dark ? 'text-slate-500' : 'text-slate-400'}`}>{new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>}
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : (
                <>
                <BoardroomLiveBanner participantCount={trustBoardroomPresence.participantCount} onJoin={openTrustBoardroom} dark={dark} />
                <section>
                  <p className={`mb-2 text-[11px] font-semibold uppercase tracking-wide ${dark ? 'text-slate-400' : 'text-slate-500'}`}>Message a group member</p>
                  {trustMembers.length === 0 ? (
                    <p className={`rounded-xl border px-3 py-2 text-xs ${dark ? 'border-slate-700/50 text-slate-500' : 'border-slate-200 text-slate-400'}`}>No other members in this group yet.</p>
                  ) : (
                    <div className="space-y-1">
                      {trustMembers.length > 1 && (
                        <button
                          onClick={() => { setTrustActiveContactId(ALL_TRUST_MEMBERS); setTrustComposeError(''); }}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition ${dark ? 'hover:bg-white/5' : 'hover:bg-slate-100'}`}
                        >
                          <ContactAvatar broadcast />
                          <span className={`truncate text-sm font-medium ${dark ? 'text-slate-100' : 'text-slate-800'}`}>All group members</span>
                        </button>
                      )}
                      {trustMembers.map((member) => (
                        <button
                          key={member.user_id}
                          onClick={() => { setTrustActiveContactId(member.user_id); setTrustComposeError(''); }}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition ${dark ? 'hover:bg-white/5' : 'hover:bg-slate-100'}`}
                        >
                          <ContactAvatar id={member.user_id} name={member.name} />
                          <span className={`truncate text-sm font-medium ${dark ? 'text-slate-100' : 'text-slate-800'}`}>{member.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
                </>
              )
            ) : channel === 'community' ? (
              <>
              {selectedThread ? (
                <>
                  <div className="mb-1 flex items-center justify-between">
                    <button
                      onClick={() => setSelectedThreadId(null)}
                      className={`text-[11px] font-medium ${dark ? 'text-indigo-400' : 'text-indigo-600'}`}
                    >
                      ← Back to Community
                    </button>
                  </div>
                  <div className="flex items-start gap-2">
                    <ContactAvatar id={selectedThread.user_id || selectedThread.email || selectedThread.name} name={selectedThread.name} url={selectedThread.sender_avatar_url} size="mt-0.5 h-7 w-7 text-[10px]" />
                    <div className={`min-w-0 flex-1 rounded-xl px-3 py-2 text-sm ${dark ? 'bg-white/5 text-slate-100' : 'bg-white text-slate-800 border border-slate-200'}`}>
                      <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-400">
                        {selectedThread.name || 'Website visitor'}
                      </p>
                      {selectedThread.attachment_url && (
                        <img
                          src={selectedThread.attachment_url}
                          alt=""
                          className="mb-1.5 max-h-52 cursor-pointer rounded-lg object-cover"
                          onClick={() => setLightboxSrc(selectedThread.attachment_url)}
                        />
                      )}
                      {selectedThread.message && <MessageBody text={selectedThread.message} className="whitespace-pre-wrap break-words" tint="cyan" />}
                      <button
                        onClick={() => handleLike(selectedThread.id)}
                        disabled={selectedThread.likedByMe}
                        className={`mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          selectedThread.likedByMe ? 'text-indigo-400' : 'opacity-70 hover:opacity-100'
                        }`}
                      >
                        <ThumbsUp className="h-3 w-3" /> {selectedThread.likeCount || 0}
                      </button>
                    </div>
                  </div>
                  {selectedAuthorEarlierMessages.length > 0 && (
                    <div className="mt-2">
                      <button
                        onClick={() => setShowAuthorHistory((v) => !v)}
                        className={`text-[11px] font-medium ${dark ? 'text-slate-400 hover:text-slate-300' : 'text-slate-500 hover:text-slate-700'}`}
                      >
                        {showAuthorHistory ? '▾' : '▸'} {selectedAuthorEarlierMessages.length} earlier {selectedAuthorEarlierMessages.length === 1 ? 'message' : 'messages'} from {selectedThread.name || 'them'}
                      </button>
                      {showAuthorHistory && (
                        <div className="mt-1.5 space-y-1.5">
                          {selectedAuthorEarlierMessages.map((m) => (
                            <button
                              key={m.id}
                              onClick={() => setSelectedThreadId(m.id)}
                              className={`block w-full rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                                dark ? 'border-slate-700/50 bg-white/5 hover:bg-white/10 text-slate-300' : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600'
                              }`}
                            >
                              <p className="line-clamp-2 whitespace-pre-wrap break-words">
                                {isVoiceNoteBody(m.message) ? 'Voice message' : m.message}
                              </p>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {selectedThread.replies.map((r) => (
                    <div key={r.id} className="ml-4 mt-2 flex items-start gap-2">
                      <ContactAvatar id={r.user_id || r.email || r.name} name={r.sender_role === 'dev' ? 'IcanEra Team' : r.name} url={r.sender_avatar_url} size="mt-0.5 h-6 w-6 text-[9px]" />
                      <div
                        className={`min-w-0 flex-1 rounded-xl px-3 py-2 text-sm ${
                          r.sender_role === 'dev'
                            ? 'bg-gradient-to-br from-indigo-500 to-purple-600 text-white'
                            : dark ? 'bg-white/5 text-slate-100' : 'bg-white text-slate-800 border border-slate-200'
                        }`}
                      >
                        <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide opacity-80">
                          {r.sender_role === 'dev' ? 'IcanEra Team' : (r.name || 'Website visitor')}
                          {r.reward_reason && ' · 🪙'}
                        </p>
                        {r.attachment_url && (
                          <img
                            src={r.attachment_url}
                            alt=""
                            className="mb-1.5 max-h-52 cursor-pointer rounded-lg object-cover"
                            onClick={() => setLightboxSrc(r.attachment_url)}
                          />
                        )}
                        {r.message && <MessageBody text={r.message} className="whitespace-pre-wrap break-words" tint={r.sender_role === 'dev' ? 'white' : 'cyan'} />}
                        <button
                          onClick={() => handleLike(r.id)}
                          disabled={r.likedByMe}
                          className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            r.likedByMe ? 'text-indigo-300' : 'opacity-70 hover:opacity-100'
                          }`}
                        >
                          <ThumbsUp className="h-3 w-3" /> {r.likeCount || 0}
                        </button>
                      </div>
                    </div>
                  ))}
                  {selectedThread.replies.length === 0 && (
                    <p className={`mt-3 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>
                      No replies yet — be the first to reply.
                    </p>
                  )}
                </>
              ) : communityThreads.length === 0 ? (
                <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>
                  No public questions yet — ask something below.
                </p>
              ) : (
                groupedCommunityFeed.map(({ current: t, earlier }) => (
                  <button
                    key={t.id}
                    onClick={() => setSelectedThreadId(t.id)}
                    className={`block w-full rounded-xl border px-3 py-2 text-left text-sm transition ${
                      dark ? 'border-slate-700/50 bg-white/5 hover:bg-white/10 text-slate-100' : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <ContactAvatar id={t.user_id || t.email || t.name} name={t.name} url={t.sender_avatar_url} size="mt-0.5 h-7 w-7 text-[10px]" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-indigo-400">
                          {t.name || 'Website visitor'}
                        </p>
                        <div className="mt-0.5 flex items-start gap-2">
                          {t.attachment_url && (
                            <img src={t.attachment_url} alt="" className="h-8 w-8 flex-shrink-0 rounded object-cover" />
                          )}
                          <p className="line-clamp-2 whitespace-pre-wrap break-words">
                            {isVoiceNoteBody(t.message) ? (
                              <span className="inline-flex items-center gap-1 text-cyan-400"><Mic className="h-3 w-3" /> Voice message</span>
                            ) : (t.message || (t.attachment_url ? 'Photo' : ''))}
                          </p>
                        </div>
                      </div>
                    </div>
                    {(t.replies.length > 0 || earlier.length > 0) && (
                      <p className={`mt-1 text-[10px] ${dark ? 'text-slate-500' : 'text-slate-400'}`}>
                        {[
                          t.replies.length > 0 ? `${t.replies.length} ${t.replies.length === 1 ? 'reply' : 'replies'}` : null,
                          earlier.length > 0 ? `${earlier.length} earlier ${earlier.length === 1 ? 'message' : 'messages'}` : null,
                        ].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </button>
                ))
              )}
              {/* Live card(s) land at the very bottom of the feed, same spot
                  a new message would — see CommunityLiveBanner. */}
              {!selectedThread && <CommunityLiveBanner live={communityLive} dark={dark} />}
              </>
            ) : (
              <>
                {supportMessages.length === 0 && (
                  <p className={`mt-6 text-center text-xs ${dark ? 'text-slate-500' : 'text-slate-400'}`}>
                    Ask us anything — our AI assistant answers right away, and a real person from the team can step in.
                  </p>
                )}
                {supportMessages.map((m) => {
                  const isMe = m.sender_role !== 'dev';
                  const fromAssistant = isAssistantMessage(m);
                  return (
                    <div key={m.id} className={`flex items-end gap-2 ${isMe ? 'justify-end' : 'justify-start'}`}>
                      {!isMe && (fromAssistant
                        ? <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white" aria-hidden="true"><Sparkles className="h-3 w-3" /></span>
                        : <ContactAvatar id="team" name="Team" url={m.sender_avatar_url} size="h-6 w-6 text-[9px]" />)}
                      <div
                        className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                          isMe
                            ? 'bg-gradient-to-br from-indigo-500 to-purple-600 text-white'
                            : dark ? 'bg-white/5 text-slate-100' : 'bg-white text-slate-800 border border-slate-200'
                        }`}
                      >
                        {!isMe && <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-400">{fromAssistant ? 'Assistant · AI' : 'Team'}</p>}
                        {m.attachment_url && (
                          <img
                            src={m.attachment_url}
                            alt=""
                            className="mb-1.5 max-h-52 cursor-pointer rounded-lg object-cover"
                            onClick={() => setLightboxSrc(m.attachment_url)}
                          />
                        )}
                        {m.body && <MessageBody text={m.body} className="whitespace-pre-wrap break-words" tint={isMe ? 'white' : 'cyan'} />}
                        {m.pendingSync && (
                          <p className={`mt-1 text-[10px] ${isMe ? 'text-white/70' : dark ? 'text-slate-400' : 'text-slate-500'}`}>
                            Sending… waiting for connection
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
                {assistantTyping && (
                  <div className="flex items-end gap-2 justify-start" role="status" aria-label="The assistant is writing">
                    <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white" aria-hidden="true"><Sparkles className="h-3 w-3" /></span>
                    <div className={`flex items-center gap-1 rounded-2xl px-3 py-2.5 ${dark ? 'bg-white/5' : 'bg-white border border-slate-200'}`}>
                      {[0, 1, 2].map((i) => (
                        <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400" style={{ animationDelay: `${i * 0.15}s` }} />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {needsGuestForm && channel !== 'cmms' && channel !== 'trust' && (
            <div className={`space-y-2 border-t px-3 py-2 ${dark ? 'border-slate-700/50' : 'border-slate-200'}`}>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={guestForm.name}
                  onChange={(e) => setGuestForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Your name"
                  className={`rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 ${
                    dark ? 'border-slate-700/50 bg-white/5 text-white placeholder:text-slate-500' : 'border-slate-200 bg-white text-slate-800'
                  }`}
                />
                <input
                  value={guestForm.email}
                  onChange={(e) => setGuestForm((p) => ({ ...p, email: e.target.value }))}
                  placeholder="Your email"
                  type="email"
                  className={`rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500 ${
                    dark ? 'border-slate-700/50 bg-white/5 text-white placeholder:text-slate-500' : 'border-slate-200 bg-white text-slate-800'
                  }`}
                />
              </div>
              {guestFormError && <p className="text-[11px] text-red-400">{guestFormError}</p>}
            </div>
          )}

          {((channel === 'cmms' && !cmmsActiveContactId) || (channel === 'trust' && !trustActiveContactId)) ? (
            <div className={`border-t px-3 py-3 text-center text-xs ${dark ? 'border-slate-700/50 text-slate-500' : 'border-slate-200 text-slate-400'}`}>
              Select a person to start or continue a conversation.
            </div>
          ) : (
            <div className={`border-t px-3 py-3 ${dark ? 'border-slate-700/50' : 'border-slate-200'}`}>
              {(cmmsComposeError && channel === 'cmms') && <p className="mb-2 text-[11px] text-red-400">{cmmsComposeError}</p>}
              {(trustComposeError && channel === 'trust') && <p className="mb-2 text-[11px] text-red-400">{trustComposeError}</p>}
              {(supportComposeError && channel === 'support') && <p className="mb-2 text-[11px] text-red-400">{supportComposeError}</p>}
              {voiceError && <p className="mb-2 text-[11px] text-red-400">{voiceError}</p>}
              {channel === 'community' && selectedThread && (
                <div className={`mb-2 flex items-center justify-between gap-2 text-[11px] ${dark ? 'text-indigo-400' : 'text-indigo-600'}`}>
                  <span className="truncate">Replying to: "{selectedThread.message}"</span>
                  <button onClick={() => setSelectedThreadId(null)} className="flex-shrink-0 underline">Cancel</button>
                </div>
              )}
              {canAttachImage && (pendingAttachment || attachmentUploading) && (
                <div className={`mb-2 flex items-center gap-2 rounded-lg border px-2 py-1.5 ${dark ? 'border-slate-700/50 bg-white/5' : 'border-slate-200 bg-slate-50'}`}>
                  {attachmentUploading ? (
                    <>
                      <Loader2 className={`h-8 w-8 flex-shrink-0 animate-spin p-1.5 ${dark ? 'text-slate-500' : 'text-slate-400'}`} />
                      <span className={`text-xs ${dark ? 'text-slate-400' : 'text-slate-500'}`}>Uploading…</span>
                    </>
                  ) : (
                    <>
                      <img src={pendingAttachment.url} alt="" className="h-8 w-8 flex-shrink-0 rounded object-cover" />
                      <span className={`flex-1 truncate text-xs ${dark ? 'text-slate-400' : 'text-slate-500'}`}>{pendingAttachment.name}</span>
                      <button onClick={() => setPendingAttachment(null)} className={dark ? 'text-slate-500 hover:text-slate-300' : 'text-slate-400 hover:text-slate-600'} title="Remove image">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              )}
              {attachmentError && <p className="mb-2 text-[11px] text-red-400">{attachmentError}</p>}
              <div className="flex items-center gap-1.5">
                {canAttachImage && voicePhase === 'idle' && (
                  <>
                    <input ref={fileInputRef} type="file" accept="image/*" onChange={handleImageSelected} className="hidden" />
                    <button
                      onClick={handlePickImage}
                      disabled={attachmentUploading}
                      className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl transition disabled:opacity-40 ${dark ? 'text-slate-500 hover:bg-white/10 hover:text-indigo-400' : 'text-slate-400 hover:bg-slate-100 hover:text-indigo-600'}`}
                      title="Attach an image"
                    >
                      <ImageIcon className="h-4 w-4" />
                    </button>
                  </>
                )}
                {voicePhase === 'recording' ? (
                  <div className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border px-2.5 py-2 ${dark ? 'border-red-500/30 bg-red-500/10' : 'border-red-300 bg-red-50'}`}>
                    <span className="h-2 w-2 flex-shrink-0 animate-pulse rounded-full bg-red-500" />
                    <span className="flex-shrink-0 text-xs font-mono tabular-nums text-red-400">{formatVoiceDuration(voiceElapsed)}</span>
                    <span className={`min-w-0 flex-1 truncate text-xs ${dark ? 'text-slate-400' : 'text-slate-500'}`}>Recording voice note…</span>
                  </div>
                ) : voicePhase === 'preview' || voicePhase === 'uploading' ? (
                  <div className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border px-2.5 py-2 ${dark ? 'border-slate-700/50 bg-white/5' : 'border-slate-200 bg-slate-50'}`}>
                    <VoiceNotePlayer url={voicePreviewUrl} tint={dark ? 'white' : 'cyan'} className="min-w-0 flex-1" />
                  </div>
                ) : (
                  <textarea
                    value={draft}
                    onChange={handleDraftChange}
                    onKeyDown={handleKeyDown}
                    placeholder={
                      channel === 'cmms'
                        ? `Message ${cmmsActiveContactId === ALL_CMMS_RECIPIENTS ? 'all CMMS employees' : (cmmsRecipients.find((m) => m.id === cmmsActiveContactId)?.name || 'this teammate')}...`
                        : channel === 'trust'
                        ? `Message ${trustActiveContactId === ALL_TRUST_MEMBERS ? 'the group' : (trustMembers.find((m) => m.user_id === trustActiveContactId)?.name || 'this member')}...`
                        : channel === 'community'
                        ? (selectedThreadId ? 'Write a reply…' : 'Ask something publicly…')
                        : 'Type your message…'
                    }
                    rows={1}
                    className={`max-h-36 min-h-9 flex-1 resize-none overflow-y-auto rounded-xl border px-3 py-2 text-sm outline-none focus:border-indigo-500 ${
                      dark ? 'border-slate-700/50 bg-white/5 text-white placeholder:text-slate-500' : 'border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  />
                )}
                {channel === 'community' && communityLive.canBroadcast && voicePhase === 'idle' && (
                  <button
                    onClick={() => requestCommunityLiveStart(false)}
                    className="flex h-9 flex-shrink-0 items-center gap-1 rounded-xl bg-gradient-to-br from-red-500 to-orange-500 px-3 text-xs font-semibold text-white shadow-lg transition"
                    title="Go live to Community"
                  >
                    <Radio className="h-3.5 w-3.5" /> Live
                  </button>
                )}
                {(voicePhase === 'recording' || voicePhase === 'preview' || voicePhase === 'uploading') && (
                  <button
                    onClick={cancelVoiceRecording}
                    disabled={voicePhase === 'uploading'}
                    className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full hover:bg-black/10 disabled:opacity-40"
                    title="Delete"
                  >
                    <Trash2 className="h-4 w-4 text-slate-400" />
                  </button>
                )}
                {voicePhase === 'recording' ? (
                  <button
                    onClick={stopVoiceRecording}
                    className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-500 to-red-600 text-white shadow-lg transition"
                    title="Stop recording"
                  >
                    <Square className="h-4 w-4" fill="currentColor" />
                  </button>
                ) : voicePhase === 'preview' ? (
                  <button
                    onClick={sendVoiceNote}
                    className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-white shadow-lg transition bg-gradient-to-br ${channel === 'trust' ? 'from-amber-500 to-orange-600' : 'from-indigo-500 to-purple-600'}`}
                    title="Send voice note"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                ) : voicePhase === 'uploading' ? (
                  <button disabled className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 text-white opacity-60 shadow-lg">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </button>
                ) : (draft.trim() || (canAttachImage && pendingAttachment)) ? (
                  <button
                    onClick={handleSend}
                    disabled={sending || attachmentUploading}
                    className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-white shadow-lg transition disabled:opacity-40 bg-gradient-to-br ${channel === 'trust' ? 'from-amber-500 to-orange-600' : 'from-indigo-500 to-purple-600'}`}
                  >
                    <Send className="h-4 w-4" />
                  </button>
                ) : (
                  <button
                    onClick={startVoiceRecording}
                    className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-white shadow-lg transition bg-gradient-to-br ${channel === 'trust' ? 'from-amber-500 to-orange-600' : 'from-indigo-500 to-purple-600'}`}
                    title="Record a voice note"
                  >
                    <Mic className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {!fullScreen && <button
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={() => {
          if (dragMovedRef.current) { dragMovedRef.current = false; return; }
          if (!dragRef.current && !dragging) (open ? setOpen(false) : handleOpen());
        }}
        className={`ican-fab relative flex h-14 w-14 touch-none items-center justify-center rounded-full shadow-2xl transition hover:scale-105 ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        title="Chat with us"
      >
        <style>{`
          /* No ring and no badge: the chat bubble itself carries a rainbow that travels along its real outline
             (the gradient is the NavGlowDefs below). The plain colour after url() is the fallback. */
          .ican-fab > svg.ican-chat-icon {
            stroke: url(#ican-chat-line) #b8892b;
            stroke-width: 2.25;
          }
          .ican-fab { background: transparent !important; border: 0 !important; box-shadow: none !important; color: #b8892b !important; }
          .ican-fab > svg { filter: drop-shadow(0 0 2px #fff) drop-shadow(0 1px 2px rgba(0,0,0,.35)); }

        `}</style>
        <NavGlowDefs id="ican-chat-line" colors={CHAT_RAINBOW} />
        {open ? <X className="h-7 w-7 ican-chat-icon" /> : <MessageCircle className="h-7 w-7 ican-chat-icon" />}
        {!open && supportUnread && (
          <span className="absolute -top-1 -right-1 h-4 w-4 animate-pulse rounded-full border-2 border-white bg-red-500" />
        )}
      </button>
      }
    </div>
    </>
  );
};

export default ChatWidget;
