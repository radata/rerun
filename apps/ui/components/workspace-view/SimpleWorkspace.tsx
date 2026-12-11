'use client'

import { byRecency } from '@rerun/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useCoworkerMenu } from '@/components/agent/CoworkerMenuItems'
import type { ChatsFilter } from '@/components/agent/sheet/AgentChatsList'
import { AgentDesktopView } from '@/components/desktop/AgentDesktopView'
import { SidePanelResizeHandle } from '@/components/layout/SidePanelResizeHandle'
import { SimpleChatPane } from '@/components/workspace-view/SimpleChatPane'
import { SimpleDetailsPane } from '@/components/workspace-view/SimpleDetailsPane'
import { SimpleSidebar } from '@/components/workspace-view/SimpleSidebar'
import { useDetailsBesideChat, useDetailsColumn, useDetailsOpen } from '@/components/workspace-view/useDetailsOpen'
import { useForemanInCenter } from '@/components/workspace-view/useForemanInCenter'
import { useAgentSheetView, type AgentSheetRequest } from '@/hooks/useAgentSheetView'
import { cn } from '@/lib/utils'
import { FOREMAN_OPENED, SIMPLE_LIST_WIDTH, initialOpenOf } from '@/lib/workspace-view'
import { useBoardStore } from '@/stores/board.store'
import { useCoworkerPreviewsStore } from '@/stores/coworker-previews.store'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useForemanVisible } from '@/components/foreman/useForemanVisible'
import { useSession } from '@/supabase/session/SessionProvider'

const lastOpenedKey = (workspaceId: number) => `rerun:simple-view-coworker:${workspaceId}`

function readLastOpened(workspaceId: number): string | null {
    try {
        return localStorage.getItem(lastOpenedKey(workspaceId))
    } catch {
        return null
    }
}

function rememberLastOpened(workspaceId: number, agentId: string) {
    try {
        localStorage.setItem(lastOpenedKey(workspaceId), agentId)
    } catch {}
}

// The most recently active coworker, for the place of one deleted while open.
function mostRecentCoworker(): string | null {
    const { agents } = useBoardStore.getState()
    const previews = useCoworkerPreviewsStore.getState().byAgent
    return [...agents].map(agent => ({ id: agent.id, latest: previews[agent.id] ?? null })).sort(byRecency)[0]?.id ?? null
}

// The list's width is also the track BoardChatSplit gives it beside the Chief of Staff: both read it from there.
const splitOf = (list: HTMLElement) => list.closest<HTMLElement>('[data-foreman-split]') ?? list

/**
 * The Simple view: the coworkers listed on the left, the open one's chat in the middle, its card on
 * the right. It reads and
 * writes the same state as the 3D board (the selected coworker, its tabs), so switching between the two
 * keeps the conversation that was open.
 */
export function SimpleWorkspace() {
    const { workspace } = useSession()
    const workspaceId = workspace?.id
    const listRef = useRef<HTMLDivElement>(null)
    const selectedAgentId = useBoardStore(s => s.selectedAgentId)
    const agents = useBoardStore(s => s.agents)
    const previewsLoaded = useCoworkerPreviewsStore(s => s.loaded)
    // The list of conversations floating over the chat belongs to one coworker: another one opens on its thread.
    const [chatsOf, setChatsOf] = useState<{ agentId: string; filter: ChatsFilter } | null>(null)
    const chats = chatsOf && chatsOf.agentId === selectedAgentId ? chatsOf.filter : null
    const [newThreadFor, setNewThreadFor] = useState<string | null>(null)
    const [openSessionRequest, setOpenSessionRequest] = useState<{ sessionId: string; title: string; runId: string | null } | null>(null)
    const menu = useCoworkerMenu()
    const besideChat = useDetailsBesideChat()
    const detailsOpen = useDetailsOpen()
    const setDetailsWanted = useSimpleDetailsStore(s => s.setWanted)
    const agent = agents.find(a => a.id === selectedAgentId)
    useEffect(() => () => useSimpleDetailsStore.getState().setWanted(false), [])

    // A link, a notification or the search asks for a coworker on a precise place: a screen opens the
    // card's column on it, the list of what waits on the person floats over the chat.
    const handleRequest = useCallback((request: AgentSheetRequest) => {
        const agentId = useBoardStore.getState().selectedAgentId
        if (request.kind === 'screen' || request.kind === 'card') useSimpleDetailsStore.getState().setWanted(true)
        else if (request.kind === 'chats' && agentId) setChatsOf({ agentId, filter: request.filter })
        else if (request.kind === 'newThread' && agentId) setNewThreadFor(agentId)
    }, [])
    const { displayedTab, setViewTab } = useAgentSheetView(handleRequest)

    const foremanVisible = useForemanVisible()
    const foremanInCenter = useForemanInCenter()

    // Once per workspace: what was open last on this device (`initialOpenOf`). A coworker a link already
    // opened stays, and so does the Chief of Staff when it was just asked something. Its column being
    // open says nothing: on a desktop it is until someone closes it.
    const [restoredFor, setRestoredFor] = useState<number | null>(null)
    useEffect(() => {
        if (!workspaceId || !previewsLoaded || restoredFor === workspaceId) return
        setRestoredFor(workspaceId)
        const foreman = useForemanStore.getState()
        if (useBoardStore.getState().selectedAgentId || foreman.pendingPrompt !== null || foreman.activity !== 'idle') return
        const initial = initialOpenOf({ remembered: readLastOpened(workspaceId), agentIds: useBoardStore.getState().agents.map(a => a.id), foremanVisible, mostRecent: mostRecentCoworker() })
        if (initial?.kind === 'coworker') useBoardStore.getState().selectAgent(initial.agentId)
        else if (initial?.kind === 'foreman') foreman.openInCenter()
    }, [workspaceId, previewsLoaded, restoredFor, foremanVisible])
    const settled = !!workspaceId && restoredFor === workspaceId

    const details = useDetailsColumn(selectedAgentId, detailsOpen, !!agent && detailsOpen)

    // Written only once the workspace has been restored: before that, the Chief of Staff's column open
    // by default would replace what is about to be read.
    useEffect(() => {
        if (!workspaceId || restoredFor !== workspaceId) return
        if (foremanInCenter) rememberLastOpened(workspaceId, FOREMAN_OPENED)
        else if (selectedAgentId && agents.some(a => a.id === selectedAgentId)) rememberLastOpened(workspaceId, selectedAgentId)
    }, [workspaceId, restoredFor, selectedAgentId, agents, foremanInCenter])

    // The open coworker was deleted: the next one takes its place rather than an empty middle. Only
    // one the list had: a coworker just created is selected before realtime brings its row.
    const listedIds = useRef<Set<string>>(new Set())
    useEffect(() => {
        const listed = new Set(agents.map(a => a.id))
        const deleted = !!selectedAgentId && listedIds.current.has(selectedAgentId) && !listed.has(selectedAgentId)
        listedIds.current = listed
        if (workspaceId && deleted) useBoardStore.getState().selectAgent(mostRecentCoworker())
    }, [workspaceId, selectedAgentId, agents])

    const openCoworker = useCallback((agentId: string, unseen?: { sessionId: string; title: string }) => {
        useBoardStore.getState().selectAgent(agentId)
        if (unseen) setOpenSessionRequest({ ...unseen, runId: null })
    }, [])

    const consumeNewThread = useCallback(() => setNewThreadFor(null), [])
    const consumeOpenSession = useCallback(() => setOpenSessionRequest(null), [])
    const changeChats = useCallback((filter: ChatsFilter | null) => setChatsOf(filter && selectedAgentId ? { agentId: selectedAgentId, filter } : null), [selectedAgentId])

    return (
        <div className="relative flex h-full min-h-0 w-full overflow-hidden">
            {/* Its widths are the list's track in BoardChatSplit, where the Chief of Staff takes the rest. */}
            {/* With the Chief of Staff in the middle the card is the list's width: its own edge is the line. */}
            <div ref={listRef} className={cn('relative h-full w-[var(--simple-list-w,18rem)] shrink-0 bg-sidebar', !foremanInCenter && 'border-e border-border')}>
                <SimpleSidebar onOpenCoworker={openCoworker} actionsFor={menu.actionsFor} />
                <SidePanelResizeHandle panelRef={listRef} config={SIMPLE_LIST_WIDTH} widthVar="--simple-list-w" edge="right" look="line" varTarget={splitOf} />
            </div>
            {/* Hidden rather than unmounted while the Chief of Staff has the middle: a reply streaming keeps going. */}
            <div className={foremanInCenter ? 'hidden' : 'contents'}>
                <SimpleChatPane
                    chats={chats}
                    onChatsChange={changeChats}
                    newThreadFor={newThreadFor}
                    onNewThreadConsumed={consumeNewThread}
                    openSessionRequest={openSessionRequest}
                    onOpenSessionConsumed={consumeOpenSession}
                    settling={!settled}
                />
            </div>
            {/* Open with the page, before the workspace is restored, it is simply there. */}
            {agent && details.mounted && (
                <SimpleDetailsPane
                    agent={agent}
                    open={detailsOpen}
                    slideIn={settled && details.slides}
                    screen={displayedTab}
                    onScreenChange={setViewTab}
                    onClose={() => setDetailsWanted(false)}
                    onOpenSession={(sessionId, title, runId) => {
                        setOpenSessionRequest({ sessionId, title, runId })
                        setViewTab(null)
                        if (!besideChat) setDetailsWanted(false)
                    }}
                    onShare={() => menu.openShare(agent.id)}
                    onDelete={() => menu.openDelete(agent.id)}
                />
            )}
            {menu.dialogs}
            <AgentDesktopView />
        </div>
    )
}
