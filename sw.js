// שומר את האפליקציה כדי שתיפתח גם בלי אינטרנט.
// גרסה חדשה יורדת בשלמותה וממתינה; היא נכנסת לפעולה רק כשהמשתמש לוחץ "עדכון" (app.js).
// VERSION משתנה יחד עם app.js: tools/bump.py
const VERSION = 10;
const CACHE = 'mishna-carro-v' + VERSION;
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'db.js', 'text.js', 'audio.js', 'shinun.js', 'match.js', 'metric.js', 'lesson.js', 'data.js',
  'lessons.json', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

async function install() {
  const c = await caches.open(CACHE);
  await Promise.all(FILES.map(async f => {
    // ?v= : שלא תגיע עותק ישן מהשרת (CDN). נשמר בכתובת הרגילה.
    const r = await fetch(new Request(f + '?v=' + VERSION, { cache: 'reload' }));
    if (!r.ok) throw new Error(f + ' ' + r.status);
    // הפריסה עוד לא הסתיימה: לא שומרים גרסה מעורבת, ננסה שוב בבדיקה הבאה
    if (f === 'app.js' && !(await r.clone().text()).includes(`const VERSION = ${VERSION};`)) throw new Error('app.js version mismatch');
    await c.put(f, r);
  }));
  // עד v6 לא היה כפתור עדכון: משם עוברים ישר
  if ((await caches.keys()).some(k => /^mishna-carro-v[1-6]$/.test(k))) await self.skipWaiting();
}

self.addEventListener('install', e => e.waitUntil(install().catch(async err => { await caches.delete(CACHE); throw err; })));

self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('mishna-carro-v') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// קבצי האפליקציה: מהשמור, כדי שכל הקבצים יהיו מאותה גרסה. lessons.json: מהרשת אם יש.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    if (url.pathname.endsWith('/lessons.json')) {
      try {
        const r = await fetch(e.request, { cache: 'no-cache' });
        if (r.ok) { await c.put('lessons.json', r.clone()); return r; }
      } catch {}
    }
    return (await c.match(e.request, { ignoreSearch: true })) || fetch(e.request);
  })());
});
