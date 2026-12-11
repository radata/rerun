import { hubPath, mobilePages, type AgentView } from '@rerun/contracts'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useRef } from 'react'
import { View } from 'react-native'

import { fetchAgentView } from '@/api/chat'
import { useAuth } from '@/auth/AuthProvider'
import { coworkerEndpoints } from '@/chat/endpoints'
import { useChatBack } from '@/components/layout/useChatBack'
import { environment } from '@/config/environment'
import { useHub } from '@/data/hub-store'
import { coworkerScreenPart } from '@/data/local-cache'
import { useAgentModels } from '@/data/useAgentModels'
import { useTheme } from '@/theme/theme'

import { ChatHeader } from './ChatHeader'
import { ConversationPagePlaceholder } from './ConversationSkeleton'
import { ConversationPane, type ChatCoworker } from './ConversationPane'
import type { StartedBy } from './origins/StartedByBanner'
import { ResumeChatPill } from './ResumeChatPill'
import { useConversationPages } from './useConversationPages'
import { useCoworkerConversations } from './useCoworkerConversations'

function coworkerOf(agentId: string, view: AgentView | null): ChatCoworker {
    const agent = view?.agent
    return { id: agentId, kind: 'coworker', name: agent?.name ?? '', role: agent?.description ?? '', status: agent?.disabledAt ? 'offline' : (agent?.status ?? 'idle') }
}

/**
 * One screen of a coworker: its General, with its threads hanging between the messages, or one of
 * those threads, pushed on top of it. `sessionId` is `general` (or the General's id), a thread, or
 * null for a new thread: the first send creates it and the route learns its id.
 */
export function CoworkerChat({ agentId, sessionId, knownGeneralId = null, focusMessageId }: { agentId: string; sessionId: string | null; knownGeneralId?: string | null; focusMessageId?: string }) {
    const theme = useTheme()
    const chatBack = useChatBack()
    const { session, me } = useAuth()
    const accessToken = session?.access_token
    const workspaceId = me?.workspace.id
    const caller = accessToken && workspaceId !== undefined ? { accessToken, workspaceId } : null
    // The header opens on what the last visit read: name and title are there before the hub answers.
    const persistedView = useMemo(() => (workspaceId === undefined ? undefined : coworkerScreenPart(workspaceId, agentId, 'view')), [workspaceId, agentId])
    const viewRead = useHub(caller ? `view:${caller.workspaceId}:${agentId}` : null, () => fetchAgentView(caller!, agentId), { persisted: persistedView })
    const { models, reload: reloadModels } = useAgentModels(agentId)
    const coworker = coworkerOf(agentId, viewRead.value)
    const list = useCoworkerConversations(agentId, sessionId)
    const pages = useConversationPages(list, { agentId, sessionId, knownGeneralId })
    const { general, conversation } = pages

    // Read again when the screen comes back on a new name. The first focus is the opening, which the
    // read above already covers.
    const focusedBefore = useRef(false)
    const reloadView = viewRead.reload
    useFocusEffect(
        useCallback(() => {
            if (!focusedBefore.current) {
                focusedBefore.current = true
                return
            }
            reloadView()
        }, [reloadView])
    )

    const startedBy: StartedBy | null = conversation?.originAgentName ? { agentId: conversation.originAgentId ?? null, name: conversation.originAgentName } : null

    return (
        <View style={{ flex: 1, backgroundColor: theme.background }}>
            {pages.waitingForGeneral ? (
                <ConversationPagePlaceholder />
            ) : (
                <ConversationPane
                    key={pages.paneKey}
                    coworker={coworker}
                    makeEndpoints={() => coworkerEndpoints(agentId, { general })}
                    initialSessionId={pages.initialSessionId}
                    onSessionCreated={pages.onSessionCreated}
                    models={models}
                    status={conversation?.status ?? null}
                    limitResumesAt={conversation?.limitResumesAt ?? null}
                    updatedAt={list.fresh ? (conversation?.updatedAt ?? null) : null}
                    onStatusChange={list.reload}
                    onRunFinished={reloadModels}
                    webUrl={`${environment.apiUrl}${hubPath(mobilePages.webApp, {}, { agent: agentId })}`}
                    startedBy={startedBy}
                    threadFeed={pages.threadFeed}
                    onOpenThread={pages.openThread}
                    aboveComposer={pages.resumeOffer ? <ResumeChatPill {...pages.resumeOffer} /> : undefined}
                    focusMessageId={focusMessageId}
                />
            )}
            <ChatHeader
                coworker={coworker}
                conversation={pages.header}
                running={conversation?.status === 'working'}
                onBack={general ? chatBack : pages.backToGeneral}
                onOpenDetails={() => router.push({ pathname: '/coworker/[id]', params: { id: agentId, name: coworker.name, from: 'chat' } })}
                threads={general ? { waiting: pages.waitingThreads, onOpen: () => router.push({ pathname: '/threads', params: { to: agentId, name: coworker.name } }) } : undefined}
                {...pages.threadActions}
            />
        </View>
    )
}
