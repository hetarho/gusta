// Shows the notifications of the Hyper server and opens the conversation of a pressed one.
// It has no fetch handler and keeps no cache: the client has no offline mode.
self.addEventListener('install', () => self.skipWaiting())

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    const { title, body, room, conversation } = event.data.json()
    // The notice is already on the screen of a client in the foreground.
    if ((await windows()).some((client) => client.visibilityState === 'visible')) return
    // The tag is the conversation: a later notification of it replaces the earlier one, and alerts again.
    await self.registration.showNotification(title, {
      body, tag: conversation ?? room, renotify: true, icon: '/icon-192.png', data: { room, conversation },
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil((async () => {
    const { room, conversation } = event.notification.data
    // The one focused last comes first.
    const [client] = await windows()
    if (!client) {
      const asked = conversation ? `&conversation=${encodeURIComponent(conversation)}` : ''
      return self.clients.openWindow(`/?room=${encodeURIComponent(room)}${asked}`)
    }
    client.postMessage({ room, conversation })
    await client.focus()
  })())
})
