self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
// Ask a tab which thread it shows: a main thread's address names only its mission or bot
function shown(tab) {
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(null), 500);
        channel.port1.onmessage = (event) => {
            clearTimeout(timer);
            resolve(event.data);
        };
        tab.postMessage({ type: 'viewing' }, [channel.port2]);
    });
}
self.addEventListener('push', (event) => {
    const data = event.data?.json() || {};
    event.waitUntil(
        (async () => {
            const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            const focused = tabs.filter((tab) => tab.focused);
            const viewing = await Promise.all(focused.map(shown));
            if (focused.some((tab, i) => viewing[i] === data.thread || tab.url.includes(data.thread))) return;
            await self.registration.showNotification(data.title || 'Rally', {
                body: data.body,
                data,
                tag: data.run || data.thread,
                icon: '/icon-192.png',
            });
        })(),
    );
});
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification.data;
    event.waitUntil(
        self.clients.openWindow(
            '/threads/' +
                encodeURIComponent(data.thread) +
                (data.run ? '?run=' + encodeURIComponent(data.run) : ''),
        ),
    );
});
