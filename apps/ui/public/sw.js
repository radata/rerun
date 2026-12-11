self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  if (request.mode === 'navigate') return
  if (new URL(request.url).origin !== self.location.origin) return
  event.respondWith(fetch(request))
})

const DEFAULT_ICON = '/icon-192.png'
const TAB_CLICK_QUESTION = 'rerun:notification-click'
const TAB_CLICK_OPEN = 'rerun:notification-open'
const TAB_PUSH_QUESTION = 'rerun:push-shown-here'
const TAB_REPLY_MS = 1000

function windowClients() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
}

// The first tab that answers yes, or none once they all said no or the time ran out: a tab of the
// app that is not on its board never listens, and must not hold the others back.
function firstClientAnswering(clients, message) {
  return new Promise((resolve) => {
    let waiting = clients.length
    if (!waiting) return resolve(undefined)
    const timer = setTimeout(() => resolve(undefined), TAB_REPLY_MS)
    for (const client of clients) {
      const channel = new MessageChannel()
      channel.port1.onmessage = (reply) => {
        if (reply.data === true) {
          clearTimeout(timer)
          resolve(client)
        } else if (--waiting === 0) {
          clearTimeout(timer)
          resolve(undefined)
        }
      }
      client.postMessage(message, [channel.port2])
    }
  })
}

// A push from the hub (`sendToWebPush`). A tab on screen showing the board of that workspace already
// shows it as a toast, so the worker stays quiet then; any other tab on screen (another workspace, the
// sign-in page) does not, and the notification shows. Safari takes back the permission of a site that
// leaves a push without a notification: the hub marks those `mustShow`. A hidden tab may show the same
// one through `showBrowserNotification`: both carry the notification's id as their tag, and the second
// replaces the first instead of stacking beside it.
self.addEventListener('push', (event) => {
  let payload = null
  try {
    payload = event.data ? event.data.json() : null
  } catch {
    payload = null
  }
  if (!payload || !payload.title) return
  event.waitUntil(
    windowClients().then(async (clients) => {
      if (!payload.mustShow) {
        const visible = clients.filter((client) => client.visibilityState === 'visible')
        if (await firstClientAnswering(visible, { type: TAB_PUSH_QUESTION, workspaceId: payload.workspaceId })) return
      }
      return self.registration.showNotification(payload.title, {
        body: payload.body,
        tag: payload.tag,
        icon: payload.icon || payload.badge || DEFAULT_ICON,
        badge: payload.badge || DEFAULT_ICON,
        silent: Boolean(payload.silent),
        data: { url: payload.url, clickId: payload.tag },
      })
    }),
  )
})

// The tab that showed a notification answers for its click itself, without a reload: the first one
// to say it has it opens it, alone, and the worker brings it forward. A tab closed since, or a push no
// tab rang for, opens the page the notification names in an open window of the app, or in a new one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  event.waitUntil(
    windowClients().then(async (clients) => {
      if (data.clickId) {
        const owner = await firstClientAnswering(clients, { type: TAB_CLICK_QUESTION, id: data.clickId })
        if (owner) {
          owner.postMessage({ type: TAB_CLICK_OPEN, id: data.clickId })
          return owner.focus()
        }
      }
      const url = new URL(data.url || '/', self.location.origin)
      const tab = url.origin === self.location.origin ? clients.find((client) => client.visibilityState === 'visible') || clients[0] : undefined
      if (!tab) return self.clients.openWindow(url.href)
      // `navigate` only reaches a window this worker controls: an uncontrolled one gets a new window.
      try {
        const focused = await tab.focus()
        if (await focused.navigate(url.href)) return
      } catch {}
      return self.clients.openWindow(url.href)
    }),
  )
})
