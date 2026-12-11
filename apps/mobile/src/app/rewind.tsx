import { REWIND_EMBED_ACTIONS, reportBestEffortFailure, type RewindEmbedAction, type RewindView } from '@rerun/contracts'
import * as Clipboard from 'expo-clipboard'
import * as Sharing from 'expo-sharing'
import { router } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, Share, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { useTranslations } from 'use-intl'

import { downloadRewindCard, fetchRewind, rewindStoryUrl, shareRewind, unshareRewind } from '@/api/rewind'
import { useAuth } from '@/auth/AuthProvider'
import { environment } from '@/config/environment'
import * as Haptics from '@/lib/haptics'
import { keepRewind, keptRewind } from '@/rewind/latest'

const SCREEN_BACKGROUND = '#000000'

function actionOf(data: string): RewindEmbedAction | null {
    try {
        const parsed: unknown = JSON.parse(data)
        const action = typeof parsed === 'object' && parsed !== null && 'action' in parsed ? parsed.action : null
        return REWIND_EMBED_ACTIONS.find(known => known === action) ?? null
    } catch {
        return null
    }
}

// What the page needs to draw the story, as it reads it: the year, the brand, whether it is public.
const embeddedOf = (view: RewindView) => JSON.stringify({ year: view.year, brand: view.brand, shared: view.shareUrl !== null })

// The year's story, drawn by the hub's page in a web view: the same story as the web app, from the
// year read here with the person's session. Its buttons come back here, where the picture goes to the
// share sheet and the public link is made, after asking, since anyone with it sees the story.
export default function RewindScreen() {
    const t = useTranslations('mobileHome.rewind')
    const insets = useSafeAreaInsets()
    const { session, me } = useAuth()
    const caller = session && me ? { accessToken: session.access_token, workspaceId: me.workspace.id } : null
    const [view, setView] = useState<RewindView | null>(() => (me ? keptRewind(me.workspace.id) : null))
    const web = useRef<WebView<object>>(null)
    const busy = useRef(false)

    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const waiting = view === null
    useEffect(() => {
        if (!waiting || !accessToken || !workspaceId) return
        fetchRewind({ accessToken, workspaceId })
            .then(read => {
                if (!read.year) return router.back()
                keepRewind(workspaceId, read)
                setView(read)
            })
            .catch(() => {
                Alert.alert(t('failed'))
                router.back()
            })
    }, [waiting, accessToken, workspaceId, t])

    const update = (next: RewindView) => {
        if (caller) keepRewind(caller.workspaceId, next)
        setView(next)
        web.current?.postMessage(embeddedOf(next))
    }

    // The link only exists once someone agreed to make the story public.
    const publicUrl = (current: RewindView): Promise<string | null> =>
        current.shareUrl
            ? Promise.resolve(current.shareUrl)
            : new Promise(resolve => {
                  Alert.alert(t('publicTitle'), t('publicBody'), [
                      { text: t('cancel'), style: 'cancel', onPress: () => resolve(null) },
                      {
                          text: t('publicConfirm'),
                          onPress: () => {
                              if (!caller) return resolve(null)
                              shareRewind(caller)
                                  .then(url => {
                                      update({ ...current, shareUrl: url })
                                      resolve(url)
                                  })
                                  .catch(() => {
                                      Alert.alert(t('shareFailed'))
                                      resolve(null)
                                  })
                          },
                      },
                  ])
              })

    const act = async (action: RewindEmbedAction, current: RewindView) => {
        if (action === 'close') return router.back()
        if (!caller || !current.year) return
        if (action === 'download') {
            const uri = await downloadRewindCard(caller, current.year.year).catch(() => null)
            if (!uri) return Alert.alert(t('downloadFailed'))
            return Sharing.shareAsync(uri, { mimeType: 'image/png', UTI: 'public.png' }).catch(error => reportBestEffortFailure(error, 'mobile.rewind.shareCard'))
        }
        if (action === 'stopSharing') {
            return unshareRewind(caller)
                .then(() => {
                    update({ ...current, shareUrl: null })
                    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
                })
                .catch(() => Alert.alert(t('shareFailed')))
        }
        const url = await publicUrl(current)
        if (!url) return
        if (action === 'copyLink') {
            await Clipboard.setStringAsync(url)
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
            return
        }
        // iOS shares the url as it is; Android only carries the text.
        await Share.share(Platform.OS === 'ios' ? { url } : { message: url }).catch(error => reportBestEffortFailure(error, 'mobile.rewind.shareLink'))
    }

    const onMessage = (event: WebViewMessageEvent) => {
        const action = actionOf(event.nativeEvent.data)
        if (!action || !view || busy.current) return
        busy.current = true
        void act(action, view).finally(() => {
            busy.current = false
        })
    }

    return (
        <View style={{ flex: 1, backgroundColor: SCREEN_BACKGROUND, paddingTop: insets.top, paddingBottom: insets.bottom }}>
            {view?.year && (
                <WebView
                    ref={web}
                    source={{ uri: rewindStoryUrl() }}
                    injectedJavaScriptBeforeContentLoaded={`window.rerunRewind = ${embeddedOf(view)}; true;`}
                    onMessage={onMessage}
                    originWhitelist={[environment.apiUrl]}
                    mediaPlaybackRequiresUserAction={false}
                    allowsInlineMediaPlayback
                    bounces={false}
                    scrollEnabled={false}
                    style={{ flex: 1, backgroundColor: SCREEN_BACKGROUND }}
                />
            )}
        </View>
    )
}
