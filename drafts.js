/**
 * "In Development" tab: opens the encrypted list of drafts and runs the encrypted games in it.
 *
 * The repository is public, so everything about the drafts is stored only in encrypted form:
 *   drafts.enc.json           the list: password -> PBKDF2-SHA256 -> AES-256-GCM
 *   drafts/<folder>/<n>.bin   a game build, cut into pieces. Its own random key is inside the list.
 *                             Every upload gets a new folder, the game id stays, so saves are kept.
 * Both are written by drafts-editor.html.
 *
 * A game is decrypted into the memory of this page. play-sw.js then hands its files
 * to the game window at play/<id>/, as if they were ordinary files on the site.
 */
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// ---- List of drafts ----

/** Throws Error with one of these messages: 'wrong', 'empty', 'network', 'unsupported'. */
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

// ---- Games ----

const IV_LENGTH = 12;
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json',
  wasm: 'application/wasm', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', txt: 'text/plain; charset=utf-8', xml: 'text/xml'
};

const loaded = new Map(); // game id -> { folder, files: Map(path -> { blob, gzip }) }

const readFile = async (files, path) => {
  const file = files.get(path);
  if (!file) return null;
  if (file.gzip) {
    // Unpacked once, on first use.
    file.blob = await new Response(file.blob.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
    file.gzip = false;
  }
  const extension = path.replace(/\.gz$/, '').split('.').pop().toLowerCase();
  return { blob: file.blob, type: TYPES[extension] || 'application/octet-stream' };
};

const answerWorker = async (event) => {
  if (event.data?.type !== 'draft-file') return;
  const game = loaded.get(event.data.id);
  if (!game) return; // the game runs from another tab, that tab will answer
  let file = null;
  try {
    file = await readFile(game.files, event.data.path);
  } catch (err) {
    console.error('Draft file is broken:', event.data.path, err);
  }
  event.ports[0].postMessage(file);
};

let workerReady = null;
const startWorker = () => {
  workerReady ??= (async () => {
    navigator.serviceWorker.addEventListener('message', answerWorker);
    navigator.serviceWorker.startMessages();
    const registration = await navigator.serviceWorker.register('play-sw.js', { scope: 'play/' });
    const worker = registration.installing || registration.waiting || registration.active;
    if (worker.state === 'activated') return;
    await new Promise((resolve, reject) => {
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject(new Error('worker'));
      });
    });
  })().catch((err) => {
    workerReady = null;
    throw err;
  });
  return workerReady;
};

/**
 * Downloads and decrypts a game, returns the address to open in the game window.
 * onProgress gets a number from 0 to 1.
 * Throws Error with one of these messages: 'network', 'unsupported', 'broken'.
 */
export async function loadGame(game, onProgress) {
  if (!navigator.serviceWorker || !globalThis.DecompressionStream) throw new Error('unsupported');
  try {
    await startWorker();
  } catch {
    throw new Error('unsupported');
  }

  if (loaded.get(game.id)?.folder !== game.folder) {
    const key = await crypto.subtle.importKey('raw', fromBase64(game.key), 'AES-GCM', false, ['decrypt']);
    const pieces = [];
    let received = 0;
    for (let i = 0; i < game.pieces; i++) {
      const parts = [];
      try {
        const response = await fetch(`drafts/${game.folder}/${i}.bin`);
        if (!response.ok) throw new Error('network');
        const reader = response.body.getReader();
        for (let step = await reader.read(); !step.done; step = await reader.read()) {
          parts.push(step.value);
          received += step.value.length;
          onProgress?.(Math.min(1, received / game.size));
        }
      } catch {
        throw new Error('network');
      }
      try {
        const bytes = await new Blob(parts).arrayBuffer();
        // The piece number is part of the check, so pieces cannot be swapped.
        pieces.push(new Blob([await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: new Uint8Array(bytes, 0, IV_LENGTH), additionalData: new Uint8Array([i]) },
          key,
          new Uint8Array(bytes, IV_LENGTH)
        )]));
      } catch {
        throw new Error('broken');
      }
    }
    const pack = new Blob(pieces);
    const files = new Map(game.files.map(([path, start, length, gzip]) =>
      [path, { blob: pack.slice(start, start + length), gzip: Boolean(gzip) }]));
    loaded.set(game.id, { folder: game.folder, files });
  }
  return `play/${game.id}/index.html`;
}
