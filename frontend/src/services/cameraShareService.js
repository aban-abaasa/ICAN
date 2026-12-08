import { supabase } from '../lib/supabase/client';

const firstRow = (value) => Array.isArray(value) ? value[0] || null : value || null;

export const createCameraSharePage = async ({ title, layout, visibility, password, expiresAt, cameraSources }) => {
  try {
    const { data, error } = await supabase.rpc('fn_create_camera_share_page', {
      p_title: title,
      p_layout: layout,
      p_visibility: visibility,
      p_password: password || null,
      p_expires_at: expiresAt || null,
      p_camera_sources: cameraSources,
    });
    if (error) return { success: false, error: error.message };
    return { success: true, data: firstRow(data) };
  } catch (error) {
    return { success: false, error: error?.message || 'Could not create the camera share link.' };
  }
};

export const listCameraSharePages = async () => {
  try {
    const { data, error } = await supabase.rpc('fn_list_camera_share_pages');
    if (error) return { success: false, error: error.message, data: [] };
    return { success: true, data: data || [] };
  } catch (error) {
    return { success: false, error: error?.message || 'Could not load camera share links.', data: [] };
  }
};

export const revokeCameraSharePage = async (id) => {
  try {
    const { data, error } = await supabase.rpc('fn_revoke_camera_share_page', { p_id: id });
    if (error) return { success: false, error: error.message };
    return { success: Boolean(data), error: data ? null : 'Share link not found.' };
  } catch (error) {
    return { success: false, error: error?.message || 'Could not revoke the camera share link.' };
  }
};

export const getCameraShareAccess = async (shareToken) => {
  try {
    const { data, error } = await supabase.rpc('fn_get_camera_share_page', { p_share_token: shareToken });
    if (error) return { success: false, error: error.message };
    return { success: true, data: firstRow(data) };
  } catch (error) {
    return { success: false, error: error?.message || 'Could not open this camera page.' };
  }
};

export const verifyCameraSharePassword = async (shareToken, password) => {
  try {
    const { data, error } = await supabase.rpc('fn_verify_camera_share_page_password', {
      p_share_token: shareToken,
      p_password: password,
    });
    if (error) return { success: false, error: error.message };
    return { success: true, data: firstRow(data) };
  } catch (error) {
    return { success: false, error: error?.message || 'Could not verify that password.' };
  }
};
