/**
 * Opens the encrypted list of drafts (drafts.enc.json).
 *
 * The repository is public, so the list is stored only in encrypted form:
 * password -> PBKDF2-SHA256 -> AES-256-GCM. A wrong password simply fails to decrypt.
 * The file is written by the drafts editor, which is kept outside the repository.
 *
 * Throws Error with one of these messages: 'wrong', 'empty', 'network', 'unsupported'.
 */
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function openDrafts(url, password) {
  if (!globalThis.crypto?.subtle) throw new Error('unsupported');

  let file;
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (response.status === 404) throw new Error('empty');
    if (!response.ok) throw new Error('network');
    file = await response.json();
  } catch (err) {
    throw err.message === 'empty' ? err : new Error('network');
  }

  const secret = new TextEncoder().encode(password.normalize('NFKC').trim());
  const baseKey = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(file.salt), iterations: file.iterations },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(file.iv) }, key, fromBase64(file.data));
  } catch {
    throw new Error('wrong');
  }
  return JSON.parse(new TextDecoder().decode(plain)).drafts;
}
