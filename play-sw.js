/**
 * Serves the files of an opened draft to the game window.
 * It works only for addresses under play/ and keeps nothing itself: every file
 * comes from the site tab where the draft was decrypted (see drafts.js).
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const notFound = () => new Response('Open this game from the site.', { status: 404, headers: { 'Content-Type': 'text/plain' } });

const ask = (page, id, path) => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = (event) => resolve(event.data);
  page.postMessage({ type: 'draft-file', id, path }, [channel.port2]);
});

const serve = async (pathname, root) => {
  const [id, ...rest] = decodeURIComponent(pathname.slice(root.length)).split('/');
  const path = rest.join('/') || 'index.html';
  const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter((page) => !new URL(page.url).pathname.startsWith(root));
  if (!pages.length) return notFound();

  // Only the tab that has this draft open answers.
  const timeout = new Promise((resolve) => setTimeout(resolve, 60000, null));
  const file = await Promise.race([timeout, ...pages.map((page) => ask(page, id, path))]);
  if (!file) return notFound();
  return new Response(file.blob, {
    headers: { 'Content-Type': file.type, 'Content-Length': String(file.blob.size), 'Cache-Control': 'no-store' }
  });
};

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const root = new URL(self.registration.scope).pathname;
  if (url.origin === self.location.origin && url.pathname.startsWith(root)) {
    event.respondWith(serve(url.pathname, root));
  }
});
