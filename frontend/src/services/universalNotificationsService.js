import { getSupabase } from './pitchingService';

const SOURCE = {
  INVESTMENT: 'investment_notifications',
  SHAREHOLDER: 'shareholder_notifications',
  CMMS: 'cmms_notifications',
  LEGACY: 'notifications',
  GROWTH: 'ican_growth_notifications'
};

const isUuid = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const getNotificationIdentity = async (sb, fallbackUserId) => {
  let userId = isUuid(fallbackUserId) ? fallbackUserId : null;
  let email = null;
  try {
    const { data } = await sb.auth.getUser();
    if (isUuid(data?.user?.id)) userId = data.user.id;
    email = data?.user?.email || null;
  } catch {
    // Keep the caller's UUID as a fallback when the auth lookup is unavailable.
  }
  return { userId, email };
};

const resolveReadState = (row) => {
  if (typeof row?.is_read === 'boolean') return row.is_read;
  if (typeof row?.status === 'string') return row.status.toLowerCase() === 'read';
  return Boolean(row?.read_at);
};

const normalizePriority = (priority) => {
  const value = String(priority || 'normal').toLowerCase();
  if (value === 'low' || value === 'normal' || value === 'high' || value === 'urgent') {
    return value;
  }
  return 'normal';
};

const normalizeNotifications = ({ rows, source }) => {
  return (rows || []).map((row) => {
    let metadata = row.metadata;
    if (typeof metadata === 'string') {
      try {
        metadata = JSON.parse(metadata);
      } catch {
        metadata = null;
      }
    }

    const title =
      row.title ||
      row.notification_title ||
      row.subject ||
      'Notification';

    const message =
      row.message ||
      row.notification_message ||
      row.body ||
      '';

    const createdAt =
      row.created_at ||
      row.requested_at ||
      row.updated_at ||
      new Date().toISOString();

    const type =
      row.notification_type ||
      row.edit_type ||
      row.type ||
      source;

    const actionTab =
      row.action_tab ||
      (source === SOURCE.CMMS ? 'cmms' : source === SOURCE.LEGACY ? 'wallet' : source === SOURCE.GROWTH ? 'growth' : 'pitchin');

    const sourceLabel =
      source === SOURCE.CMMS
        ? 'CMMS'
        : source === SOURCE.LEGACY
        ? 'Wallet/Trust'
        : source === SOURCE.SHAREHOLDER
        ? 'IcanEra Trust'
        : source === SOURCE.GROWTH
        ? 'Prosperity Architect'
        : 'IcanEra';

    return {
      id: `${source}:${row.id}`,
      source,
      source_id: row.id,
      source_label: sourceLabel,
      notification_type: type,
      title,
      message,
      priority: normalizePriority(row.priority),
      action_url: row.action_url || row.action_link || null,
      action_label: row.action_label || null,
      action_tab: actionTab,
      group_id: metadata?.group_id || metadata?.groupId || row.group_id || row.groupId || null,
      created_at: createdAt,
      read_at: row.read_at || null,
      is_read: resolveReadState(row),
      raw: row
    };
  });
};

const safeFetch = async (queryFn) => {
  try {
    const { data, error } = await queryFn();
    if (error) {
      return [];
    }
    return data || [];
  } catch {
    return [];
  }
};

const updateWithFallback = async (sb, tableName, id, payloads) => {
  for (const payload of payloads) {
    const { error } = await sb.from(tableName).update(payload).eq('id', id);
    if (!error) {
      return { success: true };
    }
  }
  return { success: false };
};

export const getUserNotifications = async (userId, { unreadOnly = false, limit = 50 } = {}) => {
  const sb = getSupabase();
  if (!sb || !userId) {
    return { success: false, data: [] };
  }

  const { userId: authUserId, email: authEmail } = await getNotificationIdentity(sb, userId);

  const [investmentRows, shareholderRows, cmmsRows, legacyRows, growthRows] = await Promise.all([
    authUserId ? safeFetch(() =>
      sb
        .from(SOURCE.INVESTMENT)
        .select('*')
        .eq('recipient_id', authUserId)
        .order('created_at', { ascending: false })
        .limit(limit)
    ) : Promise.resolve([]),
    safeFetch(() => {
      let query = sb
        .from(SOURCE.SHAREHOLDER)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (authUserId && authEmail) {
        query = query.or(`shareholder_id.eq.${authUserId},shareholder_email.ilike.${authEmail}`);
      } else if (authEmail) {
        query = query.ilike('shareholder_email', authEmail);
      } else if (authUserId) {
        query = query.eq('shareholder_id', authUserId);
      } else {
        return Promise.resolve({ data: [], error: null });
      }

      return query;
    }),
    safeFetch(() =>
      sb
        .from(SOURCE.CMMS)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit)
    ),
    authUserId ? safeFetch(() =>
      sb
        .from(SOURCE.LEGACY)
        .select('*')
        .eq('recipient_id', authUserId)
        .order('created_at', { ascending: false })
        .limit(limit)
    ) : Promise.resolve([]),
    // Missing table (migration not applied) just yields no rows via safeFetch.
    authUserId ? safeFetch(() =>
      sb
        .from(SOURCE.GROWTH)
        .select('*')
        .eq('user_id', authUserId)
        .order('created_at', { ascending: false })
        .limit(limit)
    ) : Promise.resolve([])
  ]);

  let merged = [
    ...normalizeNotifications({ rows: investmentRows, source: SOURCE.INVESTMENT }),
    ...normalizeNotifications({ rows: shareholderRows, source: SOURCE.SHAREHOLDER }),
    ...normalizeNotifications({ rows: cmmsRows, source: SOURCE.CMMS }),
    ...normalizeNotifications({ rows: legacyRows, source: SOURCE.LEGACY }),
    ...normalizeNotifications({ rows: growthRows, source: SOURCE.GROWTH })
  ];

  if (unreadOnly) {
    merged = merged.filter((n) => !n.is_read);
  }

  merged.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return { success: true, data: merged.slice(0, limit) };
};

export const getUnreadNotificationCount = async (userId) => {
  const { data } = await getUserNotifications(userId, { unreadOnly: true, limit: 200 });
  return { success: true, count: (data || []).length };
};

export const markNotificationAsRead = async (notificationOrId) => {
  const sb = getSupabase();
  if (!sb) {
    return { success: false, error: 'Supabase not available' };
  }

  if (notificationOrId && typeof notificationOrId === 'object' && notificationOrId.source && notificationOrId.source_id) {
    const source = notificationOrId.source;
    const sourceId = notificationOrId.source_id;

    if (source === SOURCE.INVESTMENT) {
      return updateWithFallback(sb, SOURCE.INVESTMENT, sourceId, [
        { is_read: true, read_at: new Date().toISOString() },
        { read_at: new Date().toISOString() }
      ]);
    }

    if (source === SOURCE.CMMS) {
      return updateWithFallback(sb, SOURCE.CMMS, sourceId, [
        { is_read: true, read_at: new Date().toISOString() },
        { read_at: new Date().toISOString() }
      ]);
    }

    if (source === SOURCE.SHAREHOLDER) {
      return updateWithFallback(sb, SOURCE.SHAREHOLDER, sourceId, [
        { read_at: new Date().toISOString() },
        { is_read: true, read_at: new Date().toISOString() }
      ]);
    }

    if (source === SOURCE.LEGACY) {
      return updateWithFallback(sb, SOURCE.LEGACY, sourceId, [
        { status: 'read', read_at: new Date().toISOString() },
        { is_read: true, read_at: new Date().toISOString() },
        { status: 'read' }
      ]);
    }

    if (source === SOURCE.GROWTH) {
      return updateWithFallback(sb, SOURCE.GROWTH, sourceId, [
        { is_read: true, read_at: new Date().toISOString() }
      ]);
    }
  }

  const notificationId = String(notificationOrId || '');
  if (!notificationId) return { success: false };

  for (const tableName of [SOURCE.INVESTMENT, SOURCE.CMMS, SOURCE.SHAREHOLDER, SOURCE.LEGACY]) {
    const result = await updateWithFallback(sb, tableName, notificationId, [
      { is_read: true, read_at: new Date().toISOString() },
      { read_at: new Date().toISOString() },
      { status: 'read' }
    ]);
    if (result.success) return result;
  }

  return { success: false };
};

export const markAllNotificationsAsRead = async (userId, notifications = []) => {
  let targetNotifications = notifications;

  if (!targetNotifications.length) {
    const { data } = await getUserNotifications(userId, { unreadOnly: true, limit: 300 });
    targetNotifications = data || [];
  }

  const unread = targetNotifications.filter((n) => !n.is_read);
  if (!unread.length) {
    return { success: true, count: 0 };
  }

  await Promise.allSettled(unread.map((n) => markNotificationAsRead(n)));
  return { success: true, count: unread.length };
};

export const deleteNotification = async (notification) => {
  const sb = getSupabase();
  if (!sb || !notification?.source || !notification?.source_id) {
    return { success: false };
  }
  // Growth reminders live in a table the shared delete RPC does not know about;
  // row-level security already limits a user to their own rows.
  if (notification.source === SOURCE.GROWTH) {
    const { error: growthError } = await sb.from(SOURCE.GROWTH).delete().eq('id', notification.source_id);
    return { success: !growthError };
  }
  const { data, error } = await sb.rpc('ican_delete_notification', {
    p_source: notification.source,
    p_source_id: notification.source_id
  });
  if (error) return { success: false, error };
  return { success: Boolean(data) };
};

export const clearAllNotifications = async (userId, { readOnly = false } = {}) => {
  const sb = getSupabase();
  if (!sb || !userId) return { success: false, count: 0 };
  const { data, error } = await sb.rpc('ican_clear_notifications', { p_read_only: readOnly });
  if (error) return { success: false, count: 0, error };

  // Growth reminders are not covered by the shared RPC; clear them directly (RLS scopes to the user).
  const { userId: authUserId } = await getNotificationIdentity(sb, userId);
  let growthCount = 0;
  if (authUserId) {
    let growthQuery = sb.from(SOURCE.GROWTH).delete({ count: 'exact' }).eq('user_id', authUserId);
    if (readOnly) growthQuery = growthQuery.eq('is_read', true);
    const result = await growthQuery;
    growthCount = result.count || 0;
  }
  return { success: true, count: (data || 0) + (growthCount || 0) };
};

export const subscribeToUserNotifications = (userId, callback) => {
  const sb = getSupabase();
  if (!sb || !userId) {
    return () => {};
  }

  let channel = null;
  let cleanedUp = false;
  let cleanupPromise = null;

  // Auth-backed notification foreign keys are UUIDs. App profile IDs may use
  // another format, so prefer the signed-in Supabase user's UUID for Realtime.
  const setupSubscriptions = async () => {
    const { userId: authUserId, email: authEmail } = await getNotificationIdentity(sb, userId);
    if (cleanedUp || (!authUserId && !authEmail)) return;

    const seen = new Set();
    const deliver = (source, payload) => {
      const row = payload?.new;
      if (!row) return;
      const key = row.id ? `${source}:${row.id}` : null;
      if (key && seen.has(key)) return;
      if (key) {
        seen.add(key);
        if (seen.size > 500) seen.delete(seen.values().next().value);
      }
      const [normalized] = normalizeNotifications({ rows: [row], source });
      if (normalized) callback(normalized);
    };

    let nextChannel = sb.channel(`universal-notifications:${encodeURIComponent(authUserId || authEmail)}`);

    if (authUserId) {
      nextChannel = nextChannel
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: SOURCE.INVESTMENT,
          filter: `recipient_id=eq.${authUserId}`
        }, (payload) => deliver(SOURCE.INVESTMENT, payload))
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: SOURCE.SHAREHOLDER,
          filter: `shareholder_id=eq.${authUserId}`
        }, (payload) => deliver(SOURCE.SHAREHOLDER, payload))
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: SOURCE.LEGACY,
          filter: `recipient_id=eq.${authUserId}`
        }, (payload) => deliver(SOURCE.LEGACY, payload))
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: SOURCE.GROWTH,
          filter: `user_id=eq.${authUserId}`
        }, (payload) => deliver(SOURCE.GROWTH, payload));
    }

    if (authEmail) {
      nextChannel = nextChannel.on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: SOURCE.SHAREHOLDER,
        filter: `shareholder_email=eq.${authEmail}`
      }, (payload) => deliver(SOURCE.SHAREHOLDER, payload));
    }

    if (!cleanedUp) channel = nextChannel.subscribe();
  };

  void setupSubscriptions().catch(() => {});

  return () => {
    if (cleanedUp) return cleanupPromise;
    cleanedUp = true;
    cleanupPromise = channel
      ? sb.removeChannel(channel).catch(() => {})
      : Promise.resolve();
    channel = null;
    return cleanupPromise;
  };
};

export const getNotificationIcon = (type, source) => {
  const key = String(type || '').toLowerCase();

  if (source === SOURCE.CMMS) return '🛠️';
  if (source === SOURCE.LEGACY) return '💳';
  if (source === SOURCE.SHAREHOLDER) return '🤝';
  if (source === SOURCE.GROWTH) return '⏰';

  const icons = {
    new_investment: '💰',
    signature_request: '✍️',
    signature_completed: '✅',
    agreement_sealed: '🎉',
    document_review: '📄',
    escrow_released: '🔓',
    shareholder_added: '👥'
  };

  return icons[key] || '🔔';
};

export const getNotificationColor = (priority) => {
  const value = normalizePriority(priority);
  const colors = {
    low: 'text-gray-400 bg-gray-500/10 border-gray-500/30',
    normal: 'text-blue-400 bg-blue-500/10 border-blue-500/30',
    high: 'text-yellow-400 bg-yellow-500/10 border-yellow-500/30',
    urgent: 'text-red-400 bg-red-500/10 border-red-500/30'
  };
  return colors[value] || colors.normal;
};

export const formatTimeAgo = (timestamp) => {
  const now = new Date();
  const then = new Date(timestamp);
  const seconds = Math.floor((now - then) / 1000);

  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return then.toLocaleDateString();
};

export default {
  getUserNotifications,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
  clearAllNotifications,
  subscribeToUserNotifications,
  getNotificationIcon,
  getNotificationColor,
  formatTimeAgo
};
