import { coworkerRuleOf, mergeNotificationPrefs, type CoworkerRule, type NotificationPrefs, type NotificationPrefsPatch } from '@rerun/contracts'
import { useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { Alert } from 'react-native'

import type { Caller } from '@/api/client'
import { fetchNotificationPrefs, patchNotificationPrefs } from '@/api/notifications'
import { useAuth } from '@/auth/AuthProvider'
import { cachedNotificationPrefs } from '@/data/local-cache'
import { translatorFor } from '@/i18n/translator'

// The settings are the account's in one workspace: `owner` names both, so a switch never shows the
// settings of the workspace left behind.
type Owner = { userId: string; workspaceId: number; key: string }
type Store = { owner: string | null; prefs: NotificationPrefs | null; failed: boolean }

// One copy for every screen that shows a rule (the settings, a coworker's page, an inbox row), so a
// change made on one is already there when the next opens.
let store: Store = { owner: null, prefs: null, failed: false }
const listeners = new Set<() => void>()
// Writes go out one after the other, and the hub's answer is only taken once none is left on its way:
// an earlier answer would put back what a later tap just changed. A read that left before a write
// is dropped the same way, even if it lands after the write answered.
let queue: Promise<unknown> = Promise.resolve()
let pending = 0
let writes = 0

function set(next: Partial<Store>) {
    store = { ...store, ...next }
    listeners.forEach(listener => listener())
}

const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

const cacheOf = (owner: Owner) => cachedNotificationPrefs(owner.userId, owner.workspaceId)

function ownStore(owner: Owner) {
    if (store.owner !== owner.key) set({ owner: owner.key, prefs: cacheOf(owner).read(), failed: false })
}

async function reload(owner: Owner, caller: Caller) {
    ownStore(owner)
    const writesBefore = writes
    try {
        const prefs = await fetchNotificationPrefs(caller)
        if (store.owner !== owner.key || pending > 0 || writes !== writesBefore) return
        cacheOf(owner).save(prefs)
        set({ prefs, failed: false })
    } catch {
        if (store.owner === owner.key) set({ failed: true })
    }
}

function update(owner: Owner, caller: Caller, patch: NotificationPrefsPatch) {
    if (store.owner !== owner.key || !store.prefs) return
    set({ prefs: mergeNotificationPrefs(store.prefs, patch) })
    pending += 1
    writes += 1
    queue = queue
        .then(() => patchNotificationPrefs(caller, patch))
        .then(
            prefs => {
                pending -= 1
                if (pending > 0 || store.owner !== owner.key) return
                cacheOf(owner).save(prefs)
                set({ prefs })
            },
            err => {
                pending -= 1
                const t = translatorFor('mobileSettings')
                Alert.alert(t('notifications.saveFailed'), err instanceof Error && err.message ? err.message : t('notifications.tryAgainShortly'))
                if (pending === 0 && store.owner === owner.key) reload(owner, caller)
            }
        )
}

export function useNotificationPrefs() {
    const { session, me } = useAuth()
    const userId = me?.user.id
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const caller = useMemo(() => (accessToken && workspaceId ? { accessToken, workspaceId } : null), [accessToken, workspaceId])
    const owner = useMemo(() => (userId && workspaceId ? { userId, workspaceId, key: `${userId}:${workspaceId}` } : null), [userId, workspaceId])
    const snapshot = useSyncExternalStore(subscribe, () => store)
    const mine = owner !== null && snapshot.owner === owner.key
    const prefs = mine ? snapshot.prefs : owner ? cacheOf(owner).read() : null

    useFocusEffect(
        useCallback(() => {
            if (owner && caller) reload(owner, caller)
        }, [owner, caller])
    )

    const patch = useCallback(
        (next: NotificationPrefsPatch) => {
            if (owner && caller) update(owner, caller, next)
        },
        [owner, caller]
    )

    const setCoworkerRule = useCallback((agentId: string, rule: CoworkerRule) => patch({ coworkers: { [agentId]: rule } }), [patch])

    return {
        prefs,
        failed: mine && snapshot.failed && !prefs,
        update: patch,
        setCoworkerRule,
        ruleOf: (agentId: string) => (prefs ? coworkerRuleOf(prefs, agentId) : null),
    }
}
