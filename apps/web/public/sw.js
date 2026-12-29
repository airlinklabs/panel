// Only receives push messages. Pages are never cached, so an update is visible at once.
self.addEventListener('push', (e) => {
  const d = e.data ? e.data.json() : {}
  e.waitUntil(
    self.registration.showNotification(d.title || 'Airlink', {
      body: d.body || '',
      icon: '/icon.svg',
      tag: d.id,
      data: { link: d.link || '/' },
    }),
  )
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  e.waitUntil(
    clients.matchAll({ type: 'window' }).then((l) => {
      for (const c of l)
        if ('focus' in c) {
          c.navigate(e.notification.data.link)
          return c.focus()
        }
      return clients.openWindow(e.notification.data.link)
    }),
  )
})
