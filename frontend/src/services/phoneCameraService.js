const bytesToHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const createPhoneCameraPublisherToken = () => {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure pairing needs a modern browser. Reopen IcanEra over HTTPS and try again.');
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
};

export const phoneCameraScopeFromToken = async (token) => {
  if (!/^[a-f0-9]{64}$/i.test(String(token || ''))) return '';
  if (!globalThis.crypto?.subtle) {
    throw new Error('Secure camera pairing needs HTTPS in a modern browser.');
  }
  const bytes = new TextEncoder().encode(String(token).toLowerCase());
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return `camera-phone:${bytesToHex(new Uint8Array(digest))}`;
};

export const createPhoneCameraPublisherUrl = (token) => {
  const base = `${window.location.origin}/camera-publish`;
  return `${base}#${encodeURIComponent(token)}`;
};
