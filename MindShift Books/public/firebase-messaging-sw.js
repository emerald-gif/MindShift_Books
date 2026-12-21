/* firebase-messaging-sw.js — shows MindShift Books push notifications while the site isn't open on screen.
   Served from the site root (/firebase-messaging-sw.js) so it can cover every page. The server sends DATA-only pushes
   (see server/push.js); this file turns them into the system notification. When a MindShift tab is open and visible,
   Firebase hands the message to that page instead (it shows the in-app popup), so nobody gets both. */
importScripts('/speed-sw.js');   // instant page loads
importScripts('https://www.gstatic.com/firebasejs/10.11.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.11.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDTn70s1_uIiSOR6lPLY_nKh8Ff1FViFCs',
  authDomain: 'mindshiftbooks-c4451.firebaseapp.com',
  projectId: 'mindshiftbooks-c4451',
  storageBucket: 'mindshiftbooks-c4451.firebasestorage.app',
  messagingSenderId: '388697987853',
  appId: '1:388697987853:web:f023df9412c22285012e44'
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(payload => {
  const d = (payload && payload.data) || {};
  if (!d.type) return;
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    // Belt and braces: a visible MindShift tab already shows the in-app popup.
    if (list.some(c => c.visibilityState === 'visible')) return;
    return self.registration.showNotification(d.title || 'MindShift Books', {
      body: d.body || '',
      icon: '/icon-192.png',             // always the MindShift Books logo, so people know it's from the platform
      badge: '/badge-96.png',          // small one-colour logo (Android status bar)
      tag: d.tag || 'msb-message',          // one notification per chat: a newer message replaces the older one
      renotify: true,
      data: { url: d.url || '/messages' }
    });
  });
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/messages', self.location.origin).href;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).origin !== self.location.origin) continue;
      try { await c.focus(); } catch (e) {}
      try { if ('navigate' in c) { await c.navigate(target); return; } } catch (e) {}
      c.postMessage({ type: 'msb-push-open', url: target });     // page-side fallback (push.js listens)
      return;
    }
    await self.clients.openWindow(target);
  })());
});
