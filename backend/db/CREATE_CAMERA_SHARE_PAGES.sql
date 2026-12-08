-- Share a browser camera layout by link. Camera stream bytes are never stored
-- here; only each camera's safe viewer configuration and the viewer layout
-- are saved so the link can work on another device. Passwords are bcrypt hashes and are only
-- checked by the SECURITY DEFINER RPCs below.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.ican_camera_share_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  share_token TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT 'Camera view',
  layout TEXT NOT NULL DEFAULT 'scroll',
  visibility TEXT NOT NULL DEFAULT 'public',
  camera_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  password_hash TEXT,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  view_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ican_camera_share_pages_layout_chk CHECK (layout IN ('scroll', 'grid')),
  CONSTRAINT ican_camera_share_pages_visibility_chk CHECK (visibility IN ('public', 'password')),
  CONSTRAINT ican_camera_share_pages_password_chk CHECK (
    (visibility = 'password' AND password_hash IS NOT NULL)
    OR (visibility = 'public' AND password_hash IS NULL)
  ),
  CONSTRAINT ican_camera_share_pages_sources_chk CHECK (
    jsonb_typeof(camera_sources) = 'array' AND jsonb_array_length(camera_sources) > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_ican_camera_share_pages_token
  ON public.ican_camera_share_pages(share_token);
CREATE INDEX IF NOT EXISTS idx_ican_camera_share_pages_owner
  ON public.ican_camera_share_pages(owner_id, created_at DESC);

ALTER TABLE public.ican_camera_share_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ican_camera_share_pages FROM PUBLIC, anon, authenticated;

-- The owner creates a new immutable snapshot of the camera list/layout.
CREATE OR REPLACE FUNCTION public.fn_create_camera_share_page(
  p_title TEXT,
  p_layout TEXT,
  p_visibility TEXT,
  p_password TEXT,
  p_expires_at TIMESTAMPTZ,
  p_camera_sources JSONB
)
RETURNS TABLE (id UUID, share_token TEXT, title TEXT, layout TEXT, visibility TEXT, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_owner UUID := auth.uid();
  v_token TEXT;
  v_hash TEXT := NULL;
  v_sources JSONB;
  v_id UUID;
  v_title TEXT := NULLIF(TRIM(COALESCE(p_title, '')), '');
BEGIN
  IF v_owner IS NULL THEN RAISE EXCEPTION 'Sign in to share a camera layout'; END IF;
  IF p_layout NOT IN ('scroll', 'grid') THEN RAISE EXCEPTION 'Choose a valid camera layout'; END IF;
  IF p_visibility NOT IN ('public', 'password') THEN RAISE EXCEPTION 'Choose a valid privacy setting'; END IF;
  IF p_camera_sources IS NULL OR jsonb_typeof(p_camera_sources) != 'array' THEN
    RAISE EXCEPTION 'Camera list must be an array';
  END IF;
  IF jsonb_array_length(p_camera_sources) = 0 THEN
    RAISE EXCEPTION 'Add at least one camera before creating a share link';
  END IF;
  IF octet_length(p_camera_sources::TEXT) > 1000000 THEN RAISE EXCEPTION 'Camera list is too large to share'; END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= NOW() THEN RAISE EXCEPTION 'Expiry must be in the future'; END IF;
  IF p_visibility = 'password' THEN
    IF p_password IS NULL OR length(p_password) < 8 OR length(p_password) > 128 THEN
      RAISE EXCEPTION 'Password must be between 8 and 128 characters';
    END IF;
    v_hash := crypt(p_password, gen_salt('bf'));
  END IF;

  -- Store only the fields the viewer needs. Phone streams carry a live scope,
  -- never the local publisher pairing key. Reject malformed rows before any
  -- source is exposed to a visitor.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_camera_sources) AS items(source)
    WHERE jsonb_typeof(source) != 'object'
      OR NULLIF(TRIM(source->>'name'), '') IS NULL
      OR length(source->>'name') > 100
      OR COALESCE(source->>'source_type', 'network') NOT IN ('network', 'phone-live')
      OR (source ? 'recording_allowed' AND jsonb_typeof(source->'recording_allowed') != 'boolean')
      OR (
        COALESCE(source->>'source_type', 'network') = 'network'
        AND (
          COALESCE(source->>'url', '') !~* '^https?://[^[:space:]]+$'
          OR length(source->>'url') > 4096
          OR COALESCE(source->>'playback_mode', 'video') NOT IN ('video', 'iframe')
        )
      )
      OR (
        source->>'source_type' = 'phone-live'
        AND COALESCE(source->>'live_scope', '') !~ '^camera-phone:[a-f0-9]{64}$'
      )
  ) THEN
    RAISE EXCEPTION 'Each camera needs a name and a valid network viewer URL or paired-phone live scope';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'id', COALESCE(NULLIF(source->>'id', ''), gen_random_uuid()::TEXT),
    'name', TRIM(source->>'name'),
    'source_type', COALESCE(source->>'source_type', 'network'),
    'recording_allowed', COALESCE((source->>'recording_allowed')::BOOLEAN, TRUE),
    'url', NULLIF(TRIM(source->>'url'), ''),
    'playback_mode', COALESCE(source->>'playback_mode', 'video'),
    'live_scope', NULLIF(source->>'live_scope', '')
  )) INTO v_sources
  FROM jsonb_array_elements(p_camera_sources) AS items(source);

  v_token := encode(gen_random_bytes(24), 'hex');
  INSERT INTO public.ican_camera_share_pages(owner_id, share_token, title, layout, visibility, camera_sources, password_hash, expires_at)
  VALUES (
    v_owner,
    v_token,
    left(COALESCE(v_title, 'Camera view'), 120),
    p_layout,
    p_visibility,
    v_sources,
    v_hash,
    p_expires_at
  )
  RETURNING ican_camera_share_pages.id INTO v_id;

  RETURN QUERY SELECT s.id, s.share_token, s.title, s.layout, s.visibility, s.expires_at, s.created_at
  FROM public.ican_camera_share_pages s WHERE s.id = v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_create_camera_share_page(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_create_camera_share_page(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_list_camera_share_pages()
RETURNS TABLE (id UUID, share_token TEXT, title TEXT, layout TEXT, visibility TEXT, expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, view_count INT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to view your camera share links'; END IF;
  RETURN QUERY
  SELECT s.id, s.share_token, s.title, s.layout, s.visibility, s.expires_at, s.revoked_at, s.view_count, s.created_at
  FROM public.ican_camera_share_pages s
  WHERE s.owner_id = auth.uid()
  ORDER BY s.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_list_camera_share_pages() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_list_camera_share_pages() TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_revoke_camera_share_page(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_count INT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to revoke a camera share link'; END IF;
  UPDATE public.ican_camera_share_pages
  SET revoked_at = COALESCE(revoked_at, NOW()), updated_at = NOW()
  WHERE id = p_id AND owner_id = auth.uid();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_revoke_camera_share_page(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_revoke_camera_share_page(UUID) TO authenticated;

-- Public links only receive camera URLs when no password is set. For a
-- password-protected link this RPC returns just enough metadata to render the
-- password gate. Password failures are locked for 15 minutes after five tries.
CREATE OR REPLACE FUNCTION public.fn_get_camera_share_page(p_share_token TEXT)
RETURNS TABLE (status TEXT, requires_password BOOLEAN, title TEXT, layout TEXT, expires_at TIMESTAMPTZ, camera_sources JSONB, locked_until TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_share public.ican_camera_share_pages%ROWTYPE;
BEGIN
  SELECT * INTO v_share
  FROM public.ican_camera_share_pages s
  WHERE s.share_token = p_share_token;

  IF NOT FOUND OR v_share.revoked_at IS NOT NULL OR (v_share.expires_at IS NOT NULL AND v_share.expires_at <= NOW()) THEN
    RETURN QUERY SELECT 'unavailable'::TEXT, FALSE, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;
  IF v_share.visibility = 'password' THEN
    IF v_share.locked_until IS NOT NULL AND v_share.locked_until > NOW() THEN
      RETURN QUERY SELECT 'locked'::TEXT, TRUE, v_share.title, v_share.layout, v_share.expires_at, NULL::JSONB, v_share.locked_until;
    ELSE
      RETURN QUERY SELECT 'password_required'::TEXT, TRUE, v_share.title, v_share.layout, v_share.expires_at, NULL::JSONB, NULL::TIMESTAMPTZ;
    END IF;
    RETURN;
  END IF;

  UPDATE public.ican_camera_share_pages SET view_count = view_count + 1, updated_at = NOW() WHERE id = v_share.id;
  RETURN QUERY SELECT 'ok'::TEXT, FALSE, v_share.title, v_share.layout, v_share.expires_at, v_share.camera_sources, NULL::TIMESTAMPTZ;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_get_camera_share_page(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_get_camera_share_page(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_verify_camera_share_page_password(p_share_token TEXT, p_password TEXT)
RETURNS TABLE (status TEXT, title TEXT, layout TEXT, expires_at TIMESTAMPTZ, camera_sources JSONB, locked_until TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_share public.ican_camera_share_pages%ROWTYPE;
  v_attempts INT;
  v_lock TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_share FROM public.ican_camera_share_pages s
  WHERE s.share_token = p_share_token AND s.visibility = 'password'
  FOR UPDATE;
  IF NOT FOUND OR v_share.revoked_at IS NOT NULL OR (v_share.expires_at IS NOT NULL AND v_share.expires_at <= NOW()) THEN
    RETURN QUERY SELECT 'unavailable'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::JSONB, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;
  IF v_share.locked_until IS NOT NULL AND v_share.locked_until > NOW() THEN
    RETURN QUERY SELECT 'locked'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::JSONB, v_share.locked_until;
    RETURN;
  END IF;
  IF v_share.locked_until IS NOT NULL AND v_share.locked_until <= NOW() THEN
    UPDATE public.ican_camera_share_pages SET failed_attempts = 0, locked_until = NULL WHERE id = v_share.id;
    v_share.failed_attempts := 0;
    v_share.locked_until := NULL;
  END IF;

  IF p_password IS NULL OR v_share.password_hash IS NULL OR crypt(p_password, v_share.password_hash) != v_share.password_hash THEN
    v_attempts := v_share.failed_attempts + 1;
    v_lock := CASE WHEN v_attempts >= 5 THEN NOW() + INTERVAL '15 minutes' ELSE NULL END;
    UPDATE public.ican_camera_share_pages
    SET failed_attempts = v_attempts, locked_until = v_lock, updated_at = NOW()
    WHERE id = v_share.id;
    RETURN QUERY SELECT CASE WHEN v_lock IS NULL THEN 'invalid_password' ELSE 'locked' END::TEXT,
      NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::JSONB, v_lock;
    RETURN;
  END IF;

  UPDATE public.ican_camera_share_pages
  SET failed_attempts = 0, locked_until = NULL, view_count = view_count + 1, updated_at = NOW()
  WHERE id = v_share.id;
  RETURN QUERY SELECT 'ok'::TEXT, v_share.title, v_share.layout, v_share.expires_at, v_share.camera_sources, NULL::TIMESTAMPTZ;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_verify_camera_share_page_password(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_verify_camera_share_page_password(TEXT, TEXT) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
