/* עבודה ללא רשת + קבלת קבצים מ"שיתוף" בטלפון */
importScripts('js/store.js');
const VERSION = 'v1';
const APP = 'app-' + VERSION, LIB = 'lib-v1';   // LIB משתנה רק כשמעדכנים ספריות ב-vendor
const SHELL = [
  './', 'index.html', 'editor.html', 'manifest.webmanifest', 'css/scanner.css', 'css/editor.css',
  'js/store.js', 'js/imaging.js', 'js/ocr.js', 'js/scanner.js', 'js/editor.js',
  'icons/icon-192.png', 'icons/icon-512.png'
];
const CORE = [
  'vendor/pdf-lib.min.js', 'vendor/pdfjs/pdf.min.js', 'vendor/pdfjs/pdf.worker.min.js', 'vendor/jszip.min.js',
  'vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js'
];
self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(APP)).addAll(SHELL);
  await (await caches.open(LIB)).addAll(CORE);
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys())
    if ((k.startsWith('app-') || k.startsWith('lib-')) && k !== APP && k !== LIB) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method === 'POST' && u.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const files = (await e.request.formData()).getAll('files').filter(f => f && f.size);
        if (files.length) await Store.set('handoff', files);
      } catch (err) { console.error(err); }
      return Response.redirect('editor.html?from=share', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  const isLib = u.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const cache = await caches.open(isLib ? LIB : APP);
    const hit = () => cache.match(e.request, { ignoreSearch: true });
    if (isLib) { const c = await hit(); if (c) return c; }   // ספריות ומודלי שפה: מהמטמון
    try {                                                    // קבצי האפליקציה: קודם מהרשת, כדי לקבל עדכונים
      const r = await fetch(e.request);
      if (r.status === 200) e.waitUntil(cache.put(e.request, r.clone()).catch(() => {}));
      return r;
    } catch (err) {
      const c = await hit();
      if (c) return c;
      throw err;
    }
  })());
});
