import type { Database, Json } from '@/app/api/database.types'
import type { StoredNotification } from '@/lib/notifications/inbound'
import { appIconUrl } from '@/lib/brand/icons'
import { brandAppUrl, brandNotificationUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { recipientLocale } from '@/lib/i18n/recipient-locale'
import { translatorFor } from '@/lib/i18n/server-translator'
import { coworkerPortraitUrl, whiteLabelPortraitUrl } from '@/lib/og/coworker-portrait'
import { warmImage } from '@/lib/og/warm'
import { noticeText } from '@/lib/notifications/notice-copy'
import { mentionPushCopyOf, pushCopyOf } from '@/lib/notifications/push-copy'
import { pushButtonsOf } from '@/lib/notifications/push-buttons'
import { pushAllowed, pushWindowStart } from '@/lib/notifications/push-limits'
import { wantsPush, type NotificationRecipients, type RoutedMember } from '@/lib/notifications/routing'
import { isApplePushEndpoint, WEB_PUSH_PLATFORM, webPushKeys } from '@/lib/notifications/web-push-config'
import { conversationUrl } from '@/lib/webhooks/payload'
import { selectCount, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { ANDROID_PUSH_CHANNELS, FOREMAN_AGENT_ID, isWhiteLabel, parseCoworkerLook, type AndroidPushChannel, type Brand, type PushCategory, type PushData, type PushSender } from '@rerun/contracts'
import type { SupabaseClient } from '@supabase/supabase-js'
import webpush from 'web-push'

type DispatchInsert = Database['public']['Tables']['notification_push_dispatches']['Insert']
type DeviceTokenUpdate = Database['public']['Tables']['device_tokens']['Update']

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
const PORTRAIT_WARM_MS = 20_000
// A question still waiting a day later is better read in the app than popped up out of nowhere.
const WEB_PUSH_TTL_SECONDS = 24 * 60 * 60
// The engine's webhook waits for the push: a push service that does not answer must not hold it.
const WEB_PUSH_TIMEOUT_MS = 10_000
const DEVICE_COLUMNS = ['token', 'platform', 'web_push_p256dh', 'web_push_auth', 'workspace_ids'] as const

// Expo holds the APNs and FCM credentials, so the hub sends a plain POST rather than keeping an HTTP/2
// connection open to Apple, which a route handler is in no position to do.
type ExpoMessage = { to: string; title: string; subtitle?: string; body?: string; sound?: 'default'; channelId?: AndroidPushChannel; priority?: 'high'; categoryId?: PushCategory; _contentAvailable?: true; mutableContent?: true; data: PushData }

// On Android the channel, not the message, decides whether a push rings, and a normal-priority FCM
// message waits for a sleeping phone to wake on its own: a question would sit unseen for minutes.
function androidFieldsOf(silent: boolean): Pick<ExpoMessage, 'channelId' | 'priority'> {
    return silent ? { channelId: ANDROID_PUSH_CHANNELS.silent } : { channelId: ANDROID_PUSH_CHANNELS.messages, priority: 'high' }
}

export type PushContext = {
    workspaceId: number
    agentId: string | null
    agentName: string
    // The hub's conversation the notification is about, which the app opens on a tap.
    conversationId: string | null
    sourceKey: string
    notification: StoredNotification
    recipients: NotificationRecipients
    members: RoutedMember[]
    // A teammate's `@` rather than the coworker's news: their name heads the push, and the tap
    // scrolls to the message they wrote.
    mention?: { authorName: string; messageId: string | null }
    // The row of `notifications` each recipient's tab rings for: the browser push takes the same tag,
    // so a hidden tab and the service worker showing it both leave one notification on screen.
    notificationIds?: Record<string, string>
}

type Device = { token: string; platform: string; web_push_p256dh: string | null; web_push_auth: string | null; workspace_ids: number[] | null }

// A phone rings only for the workspaces it was turned on in; null is every workspace (RER-840).
function ringsFor(device: Device, workspaceId: number): boolean {
    return device.workspace_ids === null || device.workspace_ids.includes(workspaceId)
}

// What the service worker reads (`public/sw.js`). A browser has no subtitle: the title carries the state.
// A tab showing `workspaceId` on screen shows it as a toast instead; `mustShow` overrides that.
type WebPushPayload = { title: string; body?: string; tag: string; icon?: string; badge: string; url: string; silent: boolean; workspaceId: number; mustShow?: boolean }

// Beside the email, and just as best-effort: the notification is already stored, and a push that
// fails to leave must never fail the webhook that recorded it.
export async function pushNotification(supabase: SupabaseClient<Database>, context: PushContext): Promise<void> {
    try {
        const prefsOf = new Map(context.members.map(member => [member.id, member.prefs]))
        const userIds = Object.entries(context.recipients)
            .filter(([userId, reason]) => wantsPush(prefsOf.get(userId), reason, context.notification.kind, context.agentId))
            .map(([userId]) => userId)
        if (!userIds.length) return
        const now = new Date()
        const portrait = await portraitOf(supabase, context.agentId, context.agentName, await workspaceBrand(context.workspaceId))
        // Not waited for: the push leaves at once, and the phone asking for the picture joins the capture.
        if (portrait) void warmImage(portrait, PORTRAIT_WARM_MS)
        await Promise.allSettled(userIds.map(userId => pushToUser(supabase, userId, now, context, portrait)))
    } catch (err) {
        console.error('[push] failed to dispatch', err)
    }
}

// The Chief of Staff wears no look: it is drawn as its orb, and a white label workspace has none. There
// a coworker wears its picture or its initials. A look that cannot be read costs the push its own
// portrait, never the push.
async function portraitOf(supabase: SupabaseClient<Database>, agentId: string | null, name: string, brand: Brand): Promise<string | null> {
    if (!agentId) return null
    const whiteLabel = isWhiteLabel(brand)
    if (agentId === FOREMAN_AGENT_ID) return coworkerPortraitUrl(agentId, null)
    const { data: agent, error } = await selectMaybeSingle(supabase, 'agents', ['look'] as const, { id: agentId })
    if (error) console.error('[push] failed to read the look of a coworker', error)
    if (!agent) return null
    const look = parseCoworkerLook(agent.look)
    return whiteLabel ? whiteLabelPortraitUrl({ imageUrl: look?.image?.url ?? null, name, color: brand.color }, brandAppUrl(brand)) : coworkerPortraitUrl(agentId, look)
}

async function pushToUser(supabase: SupabaseClient<Database>, userId: string, now: Date, context: PushContext, portrait: string | null): Promise<void> {
    const since = pushWindowStart(now).toISOString()
    const [sourceCount, userCount] = await Promise.all([
        selectCount(supabase, 'notification_push_dispatches', { user_id: userId, source_key: context.sourceKey, created_at: { gte: since } }),
        selectCount(supabase, 'notification_push_dispatches', { user_id: userId, created_at: { gte: since } }),
    ])
    if (!pushAllowed({ sourceCount: sourceCount.data ?? 0, userCount: userCount.data ?? 0 })) return

    const { data: active } = await selectMany(supabase, 'device_tokens', DEVICE_COLUMNS, { user_id: userId, revoked_at: { isNull: true } })
    const devices = active?.filter(device => ringsFor(device, context.workspaceId))
    if (!devices?.length) return

    const { notification } = context
    const [locale, brand] = await Promise.all([recipientLocale(supabase, userId, context.workspaceId), workspaceBrand(context.workspaceId)])
    const [t, tErrors, tNotices] = await Promise.all([translatorFor(locale, 'push', brand.name), translatorFor(locale, 'chatErrors', brand.name), translatorFor(locale, 'notifications.notices', brand.name)])
    const { mention } = context
    // A notice the hub wrote itself reads in the recipient's language.
    const read = { ...notification, message: noticeText({ message: notification.message, metadata: (notification.metadata ?? null) as Json }, tNotices) }
    const { title, subtitle, androidTitle, body, silent } = mention ? mentionPushCopyOf({ authorName: mention.authorName, agentName: context.agentName, message: notification.message, t }) : pushCopyOf({ agentName: context.agentName, notification: read, t, tErrors })
    const buttons = mention ? null : pushButtonsOf(notification, context.conversationId)
    const sender: PushSender | null = portrait && !mention ? { name: context.agentName, image: portrait, state: subtitle } : null
    const data: PushData = {
        workspaceId: context.workspaceId,
        agentId: context.agentId,
        conversationId: context.conversationId,
        kind: mention ? 'mention' : notification.kind,
        ...(buttons?.toolCallId ? { toolCallId: buttons.toolCallId } : {}),
        ...(mention?.messageId ? { messageId: mention.messageId } : {}),
        ...(sender ? { sender } : {}),
    }
    const category = buttons ? { categoryId: buttons.categoryId } : {}
    // iOS wakes the app a moment for each push, which reads the crew again for its widgets. A mutable
    // push goes through the app's notification service first, which puts the portrait on it.
    const iosMessage = { title, subtitle, body, ...(silent ? {} : { sound: 'default' as const }), ...category, _contentAvailable: true as const, ...(sender ? { mutableContent: true as const } : {}), data }
    const androidMessage = { title: androidTitle, body, ...androidFieldsOf(silent), ...category, data }
    const phones = devices.filter(device => device.platform !== WEB_PUSH_PLATFORM)
    const browsers = devices.filter(device => device.platform === WEB_PUSH_PLATFORM)
    const notificationId = context.notificationIds?.[userId]
    const webPayload: WebPushPayload = { title: androidTitle, body, tag: notificationId ?? context.sourceKey, ...(portrait ? { icon: portrait } : {}), badge: appIconUrl(brand), url: webPushUrl(context, notificationId, brand), silent, workspaceId: context.workspaceId }
    const [sentToPhones, sentToBrowsers] = await Promise.all([
        phones.length ? sendToExpo(supabase, phones.map(device => ({ ...(device.platform === 'android' ? androidMessage : iosMessage), to: device.token }))) : false,
        browsers.length ? sendToWebPush(supabase, browsers, webPayload) : false,
    ])
    if (!sentToPhones && !sentToBrowsers) return

    const { error } = await supabase.from('notification_push_dispatches').insert<DispatchInsert>({ user_id: userId, source_key: context.sourceKey })
    if (error) console.error('[push] failed to record the dispatch', error)
}

// A token Expo reports as dead is revoked rather than retried: the app was uninstalled, and keeping
// it would spend the person's cap on a device that no longer exists.
async function sendToExpo(supabase: SupabaseClient<Database>, messages: ExpoMessage[]): Promise<boolean> {
    const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(messages),
    }).catch(err => {
        console.error('[push] Expo request failed', err)
        return null
    })
    if (!response?.ok) {
        console.error('[push] Expo refused the batch', response?.status)
        return false
    }

    const tickets = ((await response.json().catch(() => null)) as { data?: { status?: string; details?: { error?: string } }[] } | null)?.data ?? []
    const dead = tickets.flatMap((ticket, index) => (ticket?.details?.error === 'DeviceNotRegistered' && messages[index] ? [messages[index].to] : []))
    if (dead.length) {
        const { error } = await supabase.from('device_tokens').update<DeviceTokenUpdate>({ revoked_at: new Date().toISOString() }).in('token', dead)
        if (error) console.error('[push] failed to revoke dead tokens', error)
    }
    return tickets.some(ticket => ticket?.status === 'ok')
}

// The page a click opens: the notification itself, as the email links it, or else its conversation.
function webPushUrl(context: PushContext, notificationId: string | undefined, brand: Brand): string {
    if (notificationId) return brandNotificationUrl(notificationId, context.workspaceId, brand)
    const origin = brandAppUrl(brand)
    const sessionId = context.notification.sessionId
    if (context.agentId && context.agentId !== FOREMAN_AGENT_ID && sessionId) return conversationUrl(origin, context.agentId, sessionId)
    return `${origin}/`
}

// Sent one by one, each to its own push service (FCM, Mozilla, Apple). A subscription the service
// answers 404 or 410 for is gone for good (permission withdrawn, site data cleared): revoked like a
// dead Expo token. Without the VAPID pair nothing leaves, and no browser was ever subscribed anyway.
async function sendToWebPush(supabase: SupabaseClient<Database>, devices: Device[], payload: WebPushPayload): Promise<boolean> {
    const keys = webPushKeys()
    if (!keys) return false
    const outcomes = await Promise.all(
        devices.map(async device => {
            if (!device.web_push_p256dh || !device.web_push_auth) return 'failed'
            try {
                const body = JSON.stringify({ ...payload, ...(isApplePushEndpoint(device.token) ? { mustShow: true } : {}) })
                await webpush.sendNotification({ endpoint: device.token, keys: { p256dh: device.web_push_p256dh, auth: device.web_push_auth } }, body, { vapidDetails: keys, TTL: WEB_PUSH_TTL_SECONDS, urgency: payload.silent ? 'normal' : 'high', timeout: WEB_PUSH_TIMEOUT_MS })
                return 'sent'
            } catch (err) {
                const status = (err as { statusCode?: number }).statusCode
                if (status === 404 || status === 410) return 'gone'
                console.error('[push] the push service refused a browser push', status ?? err)
                return 'failed'
            }
        }),
    )
    const gone = devices.filter((_, index) => outcomes[index] === 'gone').map(device => device.token)
    if (gone.length) {
        const { error } = await supabase.from('device_tokens').update<DeviceTokenUpdate>({ revoked_at: new Date().toISOString() }).in('token', gone)
        if (error) console.error('[push] failed to revoke dead browser subscriptions', error)
    }
    return outcomes.includes('sent')
}
