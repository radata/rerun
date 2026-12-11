import type { Me } from '@rerun/contracts'
import * as WebBrowser from 'expo-web-browser'
import { Alert, Linking, TurboModuleRegistry } from 'react-native'

import { deleteAccount, fetchDeletionBlockers } from '@/api/account'
import { ApiError } from '@/api/client'
import { translatorFor } from '@/i18n/translator'
import { switchServer } from '@/config/custom-server'
import { onCustomServer, webHost } from '@/config/environment'

// The same Crisp website as the web, so the app and the web share the account's conversation.
const CRISP_WEBSITE_ID = 'fa9be3a1-b3f1-4813-840f-d6e235a05179'

type CrispSdk = typeof import('react-native-crisp-chat-sdk')

let crispConfigured = false

// The package looks its native module up as it loads, and throws in a development build made before
// it was added: it is only loaded once the module is known to be there.
function nativeCrisp(): CrispSdk | null {
    if (!TurboModuleRegistry.get('NativeCrispModule')) return null
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const crisp = require('react-native-crisp-chat-sdk') as CrispSdk
    if (!crispConfigured) {
        crisp.configure(CRISP_WEBSITE_ID)
        crispConfigured = true
    }
    return crisp
}

const supportEmail = (user: Me['user'] | undefined) => (user?.email && !user.email.endsWith('@phone.rerun.build') ? user.email : null)

export function initialsOf(user: Me['user'] | undefined): string | null {
    const words = user?.name?.trim().split(/\s+/).filter(Boolean) ?? []
    if (words.length) return words.slice(0, 2).map(word => word[0].toUpperCase()).join('')
    return user?.email?.[0]?.toUpperCase() ?? null
}

// The account's key opens the conversation it has on the web. Crisp only takes it before the chat
// shows, and keeps the session past a sign-out until forgetSupportChat unbinds it.
export async function contactSupport(user: Me['user'] | undefined) {
    const email = supportEmail(user)
    const crisp = nativeCrisp()
    if (crisp) {
        crisp.setTokenId(user?.supportChatToken ?? null)
        if (email) crisp.setUserEmail(email, null)
        crisp.show()
        return
    }
    // No session_merge here: the in-app browser keeps its cookies past a sign-out, and the next
    // account would inherit that conversation.
    const emailParameter = email ? `&user_email=${encodeURIComponent(email)}` : ''
    const token = user?.supportChatToken ? `&token_id=${encodeURIComponent(user.supportChatToken)}` : ''
    await WebBrowser.openBrowserAsync(`https://go.crisp.chat/chat/embed/?website_id=${CRISP_WEBSITE_ID}${emailParameter}${token}`)
}

// Where the people of the open workspace ask for help: under an organization's brand, its own address
// (nowhere when it set none); elsewhere Rerun's chat, which a server of one's own does not have.
export function supportAction(me: Me | null | undefined): (() => void) | null {
    const brand = me?.workspace.brand
    if (brand) return brand.supportEmail ? () => void Linking.openURL(`mailto:${brand.supportEmail}`) : null
    if (onCustomServer) return null
    return () => void contactSupport(me?.user)
}

// At a sign-out, or a session lost on its own: the conversation stays on Crisp's side and comes back
// through the account's key, but the next account to sign in on this phone must not read it.
export function forgetSupportChat() {
    const crisp = nativeCrisp()
    if (!crisp) return
    crisp.setTokenId(null)
    crisp.resetSession()
}

const confirm = (title: string, message: string, action: string, cancel: string) =>
    new Promise<boolean>(resolve =>
        Alert.alert(title, message, [
            { text: cancel, style: 'cancel', onPress: () => resolve(false) },
            { text: action, style: 'destructive', onPress: () => resolve(true) },
        ])
    )

export async function askToLeaveServer(signOut: () => Promise<void>) {
    const t = translatorFor('mobileHome')
    const confirmed = await confirm(t('account.leaveServerTitle', { host: webHost }), t('account.leaveServerMessage'), t('account.leaveServer'), t('account.cancel'))
    if (!confirmed) return
    await signOut()
    await switchServer(null)
}

// Same rule as the web: a workspace only this account holds and that still bills stops the deletion,
// and is named so it can be cancelled first.
export async function askToDeleteAccount(accessToken: string, signOut: () => Promise<void>) {
    const t = translatorFor('mobileHome')
    try {
        const blockers = await fetchDeletionBlockers({ accessToken })
        if (blockers.length) {
            Alert.alert(t('account.subscriptionTitle'), t('account.subscriptionMessage', { workspaces: blockers.map(blocker => blocker.name).join(', ') }))
            return
        }
        const confirmed = await confirm(t('account.deleteTitle'), t('account.deleteMessage'), t('account.delete'), t('account.cancel'))
        if (!confirmed) return
        await deleteAccount({ accessToken })
        await signOut()
    } catch (error) {
        // The hub wants a sign-in from the last minutes behind an irreversible step: the person signs
        // in again and asks once more.
        if (error instanceof ApiError && error.status === 403) {
            Alert.alert(t('account.reauthTitle'), t('account.reauthMessage'), [{ text: t('account.signOut'), onPress: () => void signOut() }, { text: t('account.cancel'), style: 'cancel' }])
            return
        }
        Alert.alert(t('account.deleteFailedTitle'), t('account.deleteFailedMessage'))
    }
}
