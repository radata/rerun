import { ANDROID_PUSH_CHANNELS, mobileApi, pushDataSchema, type PushData } from '@rerun/contracts'
import * as Application from 'expo-application'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { AndroidImportance } from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

import { appBuild, hub, type Caller } from '@/api/client'
import { onCustomServer } from '@/config/environment'
import { translatorFor } from '@/i18n/translator'
import { clientPlatform } from '@/lib/client-platform'

import { registerPushCategories } from './categories'

const ASKED_KEY = 'rerun.push-asked'

const projectId: string | undefined = Constants.expoConfig?.extra?.eas?.projectId

// An Android token comes from Firebase, which a build without google-services.json does not have.
const tokenProviderConfigured = Platform.OS !== 'android' || Boolean(Constants.expoConfig?.android?.googleServicesFile)

// Pushes go out through Rerun's Expo project, which only Rerun Cloud sends with: on a server of the
// person's own, or in a build with no project to get a token from, the app never asks for them.
export const pushAvailable = !onCustomServer && Boolean(projectId) && tokenProviderConfigured

let registeredToken: string | null = null

// The conversation on screen: a push about it is not shown while the person is reading it.
let conversationOnScreen: string | null = null

export function setConversationOnScreen(id: string | null) {
    conversationOnScreen = id
}

export function pushDataOf(notification: Notifications.Notification): PushData | null {
    const parsed = pushDataSchema.safeParse(notification.request.content.data)
    return parsed.success ? parsed.data : null
}

Notifications.setNotificationHandler({
    handleNotification: async notification => {
        const id = pushDataOf(notification)?.conversationId
        const visible = !(id && id === conversationOnScreen)
        return { shouldShowBanner: visible, shouldShowList: visible, shouldPlaySound: visible, shouldSetBadge: false }
    },
})

// Android 13 only shows its permission prompt once a channel exists, and a push naming a channel the
// phone does not know is dropped. Set again on every launch: it renames them in the current language.
async function createAndroidChannels(): Promise<void> {
    if (Platform.OS !== 'android') return
    const t = translatorFor('mobileSettings')
    await Promise.all([
        Notifications.setNotificationChannelAsync(ANDROID_PUSH_CHANNELS.messages, {
            name: t('notifications.channels.messages.name'),
            description: t('notifications.channels.messages.description'),
            importance: AndroidImportance.HIGH,
            sound: 'default',
        }),
        Notifications.setNotificationChannelAsync(ANDROID_PUSH_CHANNELS.silent, {
            name: t('notifications.channels.silent.name'),
            description: t('notifications.channels.silent.description'),
            importance: AndroidImportance.LOW,
            sound: null,
            enableVibrate: false,
        }),
    ])
}

// Expo answers with no token when the phone cannot reach Firebase (no Play Services) or a build was
// made without it: push is then off for this phone, quietly, as where it is not offered at all.
async function expoPushToken(): Promise<string | null> {
    try {
        return (await Notifications.getExpoPushTokenAsync({ projectId })).data
    } catch {
        return null
    }
}

async function allowedPushToken(): Promise<string | null> {
    const { status } = await Notifications.getPermissionsAsync()
    return status === 'granted' ? expoPushToken() : null
}

// Whether this phone rings for a workspace (RER-840), one copy for every screen that shows it and for the
// launch that registers the token. `on` is null where the phone has no token to give.
type PushSync = { workspaceId: number | null; on: boolean | null; loading: boolean; failed: boolean }
const NO_SYNC: PushSync = { workspaceId: null, on: null, loading: false, failed: false }
let pushSync = NO_SYNC
const pushListeners = new Set<() => void>()
// The calls to the hub go out one after the other, and a refresh answering while a toggle is on its way
// is dropped: it would put back what the toggle just changed.
let syncQueue: Promise<unknown> = Promise.resolve()
let toggles = 0

function setPushSync(next: Partial<PushSync>) {
    pushSync = { ...pushSync, ...next }
    pushListeners.forEach(listener => listener())
}

export function subscribePushSync(listener: () => void) {
    pushListeners.add(listener)
    return () => {
        pushListeners.delete(listener)
    }
}

export function pushSyncSnapshot(): PushSync {
    return pushSync
}

async function syncDevice(caller: Caller, push: boolean | undefined): Promise<boolean | null> {
    if (!pushAvailable) return null
    await registerPushCategories()
    if (!Device.isDevice) return null
    await createAndroidChannels()
    const token = await allowedPushToken()
    if (!token) return null
    const { on } = await hub(mobileApi.syncDevicePush, { ...caller, body: { token, platform: clientPlatform, appVersion: `${Application.nativeApplicationVersion ?? '0.0.0'} (${appBuild})`, ...(push === undefined ? {} : { push }) } })
    registeredToken = token
    return on
}

// Registered on every launch once allowed: Expo can rotate the token, and the hub keeps the last
// time it was seen. A simulator has no token to give. Without `push` the call only refreshes the token:
// the workspaces this phone rings for change when the person turns push on or off in one (RER-840).
// Answers whether it rings for the caller's workspace, null where this phone has no token.
export async function registerDevice(caller: Caller, push?: boolean): Promise<boolean | null> {
    const toggle = push !== undefined
    const before = pushSync.workspaceId === caller.workspaceId ? pushSync.on : null
    if (toggle) {
        toggles += 1
        setPushSync({ workspaceId: caller.workspaceId, on: push, loading: false, failed: false })
    } else if (pushSync.workspaceId !== caller.workspaceId || pushSync.on === null) {
        setPushSync({ workspaceId: caller.workspaceId, on: null, loading: true, failed: false })
    }
    const last = () => pushSync.workspaceId === caller.workspaceId && toggles === (toggle ? 1 : 0)
    const run = syncQueue.then(() => syncDevice(caller, push))
    syncQueue = run.catch(() => {})
    try {
        const on = await run
        if (last()) setPushSync({ on, loading: false, failed: false })
        return on
    } catch (error) {
        if (last()) setPushSync(toggle ? { on: before } : { loading: false, failed: true })
        throw error
    } finally {
        if (toggle) toggles -= 1
    }
}

// Asked once, after the first message the person sends: by then a coworker has something to say back.
// Allowed, push is on for the workspace the message was sent in.
export async function askForPushOnce(caller: Caller): Promise<void> {
    if (!pushAvailable) return
    if (await SecureStore.getItemAsync(ASKED_KEY)) return
    await SecureStore.setItemAsync(ASKED_KEY, '1')
    await createAndroidChannels()
    const { status } = await Notifications.requestPermissionsAsync()
    if (status === 'granted') await registerDevice(caller, true)
}

export async function pushPermission(): Promise<Notifications.PermissionStatus> {
    return (await Notifications.getPermissionsAsync()).status
}

export async function turnOnPush(caller: Caller): Promise<Notifications.PermissionStatus> {
    await SecureStore.setItemAsync(ASKED_KEY, '1')
    await createAndroidChannels()
    const { status } = await Notifications.requestPermissionsAsync()
    if (status === 'granted') await registerDevice(caller, true)
    return status
}

// The phone keeps ringing for the other workspaces it was turned on in.
export async function turnOffPush(caller: Caller): Promise<boolean | null> {
    return registerDevice(caller, false)
}

// The sign-out waits for Expo and the hub: one that does not answer must not keep the person signed in.
const UNREGISTER_TIMEOUT_MS = 5_000

// Signing out stops this phone ringing for that account. A token left behind kept the phone's next
// account silent (RER-675), so the token is asked again when this launch never registered it.
export async function unregisterDevice(caller: Pick<Caller, 'accessToken'>): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), UNREGISTER_TIMEOUT_MS)
    const givenUp = new Promise<null>(resolve => controller.signal.addEventListener('abort', () => resolve(null)))
    try {
        const token = registeredToken ?? (pushAvailable && Device.isDevice ? await Promise.race([allowedPushToken(), givenUp]) : null)
        registeredToken = null
        setPushSync(NO_SYNC)
        if (!token) return
        await hub(mobileApi.unregisterDevice, { ...caller, signal: controller.signal, body: { token, platform: clientPlatform } })
    } finally {
        clearTimeout(timer)
    }
}

// Android leaves the badge to the launcher: some show the count, some a dot, some nothing.
export async function setBadge(count: number): Promise<void> {
    await Notifications.setBadgeCountAsync(count)
}
