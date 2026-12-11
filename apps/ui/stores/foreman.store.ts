import type { AgentViewTab } from '@/lib/board/agent-sheet-views'
import { create } from 'zustand'

import type { OrbActivity } from '@/components/foreman/Orb'
import { type ForemanPlacement, rememberForemanPlacement } from '@/lib/foreman-layout'
import { IDLE_DOCK_FEED, type ForemanDockFeed } from '@/lib/foreman/dock-feed'
import type { ForemanSurface } from '@/lib/foreman/surface'
import { rememberForemanOpen } from '@/lib/foreman-open'
import { useBoardStore } from '@/stores/board.store'
import { useSimpleDetailsStore } from '@/stores/simple-details.store'
import type { ForemanTab } from '@rerun/ui/foreman'

// A screen of its card: one a coworker's card has too, or its check-ins, which only it has.
export type ForemanCardScreen = AgentViewTab | 'checkins'

// An engine from before `foreman.agent` refuses the Chief of Staff's activity and settings.
export const FOREMAN_AGENT_SCREENS = ['monitoring', 'settings'] as const satisfies readonly AgentViewTab[]
import { randomUuid } from '@/lib/random-uuid'

export type ForemanFunnel = 'unknown' | 'companion'

export type { ForemanTab }

type ForemanState = {
    /** `null` until the client has decided: the first render then follows what the cookie says. */
    open: boolean | null
    /** The column stepped aside for an agent sheet: it comes back when the sheet closes. */
    yieldedToSheet: boolean
    /** Where the column sits. `null` until the client has decided, like `open`. */
    placement: ForemanPlacement | null
    /** The place the column would take if dropped, while its header holds it. */
    dropTarget: ForemanPlacement | null
    /** A screen preference like the place: a change of account does not touch it. */
    tab: ForemanTab
    /** The engine's foreman keeps things of its own, so its card has screens to open. */
    hasCard: boolean
    /** Its engine also opens the activity and the settings a coworker's card opens. */
    hasAgentScreens: boolean
    /** The screen open on its card, null on the card itself. In the store so a routine picked in a list opens it. */
    cardScreen: ForemanCardScreen | null
    /**
     * `unknown` until the phase has come back from the server: deep-link sheets wait for it to know
     * whether they may open.
     */
    funnel: ForemanFunnel
    /**
     * The engine pool is empty and this account has no machine yet: the waitlist wall covers the
     * board and nothing goes to the Foreman. Read again at each identity, like the phase.
     */
    waitlisted: boolean
    /** The onboarding just ended and the Chief of Staff of the engine owes them its first words. */
    greetPending: boolean
    /** What the workspace calls its Chief of Staff, null until someone gave it a name. */
    name: string | null
    activity: OrbActivity
    /** The run the engine foreman is streaming or was reattached to, so it can be stopped or picked up again. */
    engineRunId: string | null
    /** The conversation on screen: General, or one of its threads. Changing it swaps the chat. */
    sessionId: string
    /**
     * This person's General, the conversation that never closes. A draft id until they first speak in
     * it, then the server's.
     */
    generalId: string
    /** A thread "New conversation" just opened: the server has nothing of it yet, there is nothing to read. */
    draftId: string | null
    /**
     * The Chief of Staff the workspace talks to: the engine's once the machine is claimed, none
     * without a machine. `unknown` until the phase has come back from the server: the column then
     * renders as the cookie says.
     */
    surface: ForemanSurface | 'unknown'
    /**
     * A message handed to the Foreman from outside the column (a step of the board checklist). The
     * column sends it itself, once the conversation is restored and the turn is over.
     */
    pendingPrompt: string | null
    /**
     * The parked Foreman was called on with the column closed: the conversation is fetched without
     * waiting for the column to open, so what is typed or said in the pill has somewhere to go.
     */
    engaged: boolean
    /** What the column tells the parked Foreman about the conversation it cannot show. */
    dock: ForemanDockFeed
    /** The pill is there to take a message: a desktop, a companion, the column closed. */
    pillAvailable: boolean
    /** Bumped to send the caret to whichever composer is on screen, the pill's or the column's. */
    composerFocusRequest: number
    /** Moves on each time a thread is asked for, the one on screen included. */
    threadOpenRequest: number
    /** The board checklist exists for this user, even hidden: the profile menu reopens it. */
    gettingStartedAvailable: boolean
    // Bumped by the profile menu: the pill opens (and shows again) on every change.
    gettingStartedOpenRequest: number
    /** Bumped by `reset`: the column's key, so a change of account remounts it fresh. */
    accountSwitches: number
    toggle: () => void
    close: () => void
    yieldToSheet: () => void
    reclaimFromSheet: () => void
    openInCenter: () => void
    restoreOpen: (open: boolean) => void
    setPlacement: (placement: ForemanPlacement) => void
    restorePlacement: (placement: ForemanPlacement) => void
    setDropTarget: (target: ForemanPlacement | null) => void
    setTab: (tab: ForemanTab) => void
    setCardCapabilities: (capabilities: { card: boolean; agent: boolean }) => void
    setCardScreen: (screen: ForemanCardScreen | null) => void
    setFunnel: (funnel: ForemanFunnel) => void
    setWaitlisted: (waitlisted: boolean) => void
    setGreetPending: (pending: boolean) => void
    setName: (name: string | null) => void
    /** « New conversation »: a thread of its own beside General, on the engine. */
    newChat: () => void
    /** Brings General back on screen, read again from the server. */
    showGeneral: () => void
    /** Slides a thread of General in. */
    openThread: (sessionId: string) => void
    /** General's id, once the server named it: the one it reopened, or the one a send landed in. */
    setGeneral: (sessionId: string) => void
    /** General was cleared: the column opens on an empty one, which the next message starts anew. */
    startGeneralOver: () => void
    setActivity: (activity: OrbActivity) => void
    setEngineRunId: (engineRunId: string | null) => void
    setSurface: (surface: ForemanSurface) => void
    /** Open the column and hand it a message, as if it had been typed. */
    askForeman: (text: string) => void
    /** Hand the Foreman a message and leave the column closed: the parked Foreman shows the turn. */
    sendToForeman: (text: string) => void
    engage: () => void
    setDock: (dock: ForemanDockFeed) => void
    setPillAvailable: (available: boolean) => void
    requestComposerFocus: () => void
    clearPendingPrompt: () => void
    setGettingStartedAvailable: (available: boolean) => void
    openGettingStarted: () => void
    /**
     * Change account without reloading (an anonymous user signing in): the conversation was the
     * left-behind visitor's. Openness and place stay, they are screen preferences.
     */
    reset: () => void
}

// What a conversation leaves behind when another one takes the screen: its run, its orb.
const CONVERSATION_SWITCH = { tab: 'assistant', activity: 'idle', engineRunId: null, dock: IDLE_DOCK_FEED } as const satisfies Partial<ForemanState>

// Threads only exist beside the Chief of Staff of the engine.
const onEngine = (state: ForemanState) => state.surface === 'engine'

// The conversation itself is not persisted: it lives server-side, and the column fetches it on
// mount. Only openness is, and only when it comes from a gesture (lib/foreman-open).
export const useForemanStore = create<ForemanState>()((set, get) => ({
    open: null,
    yieldedToSheet: false,
    placement: null,
    dropTarget: null,
    tab: 'assistant',
    hasCard: false,
    hasAgentScreens: false,
    cardScreen: null,
    funnel: 'unknown',
    waitlisted: false,
    greetPending: false,
    name: null,
    activity: 'idle',
    engineRunId: null,
    ...freshGeneral(),
    surface: 'unknown',
    pendingPrompt: null,
    engaged: false,
    dock: IDLE_DOCK_FEED,
    pillAvailable: false,
    composerFocusRequest: 0,
    threadOpenRequest: 0,
    gettingStartedAvailable: false,
    gettingStartedOpenRequest: 0,
    accountSwitches: 0,
    // One window at a time: opening the column closes the selection, and a sheet that opens sets the
    // column back (BoardChatSplit) without really closing it, even when the Foreman opens it to show
    // what it just did.
    toggle: () => {
        const next = get().open !== true
        applyOpen(set, next)
        rememberForemanOpen(next)
    },
    close: () => {
        set({ open: false, yieldedToSheet: false })
        rememberForemanOpen(false)
    },
    // Not a preference: the column will come back by itself, neither the cookie nor localStorage know about it.
    yieldToSheet: () => set({ open: false, yieldedToSheet: true }),
    reclaimFromSheet: () => {
        if (get().yieldedToSheet) set({ open: true, yieldedToSheet: false })
    },
    // The Simple view puts it in the middle: no gesture on the board's column, so no preference written.
    openInCenter: () => applyOpen(set, true),
    // What the client read on mount. A kickoff that already decided keeps the lead.
    restoreOpen: open => {
        if (get().open !== null) return
        set({ open })
    },
    setPlacement: placement => {
        set({ placement })
        rememberForemanPlacement(placement)
    },
    restorePlacement: placement => {
        if (get().placement !== null) return
        set({ placement })
    },
    setDropTarget: dropTarget => set({ dropTarget }),
    setTab: tab => set({ tab }),
    setCardCapabilities: ({ card, agent }) => set({ hasCard: card, hasAgentScreens: card && agent }),
    setCardScreen: cardScreen => set({ cardScreen }),
    setFunnel: funnel => set({ funnel }),
    setWaitlisted: waitlisted => set({ waitlisted }),
    setGreetPending: greetPending => set({ greetPending }),
    setName: name => set({ name }),
    newChat: () => {
        const sessionId = randomUuid()
        set({ ...CONVERSATION_SWITCH, sessionId, draftId: sessionId })
    },
    // Left, a "New conversation" stops being a draft: written in, it is read from the server when it comes back.
    showGeneral: () => {
        if (get().sessionId !== get().generalId) set({ ...CONVERSATION_SWITCH, sessionId: get().generalId, draftId: null })
    },
    openThread: sessionId => {
        set(state => ({ threadOpenRequest: state.threadOpenRequest + 1 }))
        if (get().sessionId !== sessionId) set({ ...CONVERSATION_SWITCH, sessionId, draftId: null })
    },
    setGeneral: sessionId => set({ generalId: sessionId, sessionId }),
    // A thread on screen stays there: only the General it goes back to is new.
    startGeneralOver: () => {
        const { sessionId, generalId } = get()
        const fresh = freshGeneral()
        set(sessionId === generalId ? { ...CONVERSATION_SWITCH, ...fresh } : { generalId: fresh.generalId })
    },
    setActivity: activity => set({ activity }),
    setEngineRunId: engineRunId => set({ engineRunId }),
    setSurface: surface => set({ surface }),
    // A gesture, like `toggle`: the opening becomes the preference.
    // What is asked from outside the column goes to General, whatever thread is on screen.
    askForeman: text => {
        applyOpen(set, true)
        rememberForemanOpen(true)
        if (onEngine(get())) get().showGeneral()
        set({ pendingPrompt: text, tab: 'assistant' })
    },
    sendToForeman: text => {
        if (onEngine(get())) get().showGeneral()
        set({ pendingPrompt: text, engaged: true })
    },
    engage: () => set({ engaged: true }),
    setDock: dock => set({ dock }),
    setPillAvailable: pillAvailable => set({ pillAvailable }),
    requestComposerFocus: () => set(state => ({ composerFocusRequest: state.composerFocusRequest + 1 })),
    clearPendingPrompt: () => set({ pendingPrompt: null }),
    setGettingStartedAvailable: gettingStartedAvailable => set({ gettingStartedAvailable }),
    openGettingStarted: () => set(state => ({ gettingStartedOpenRequest: state.gettingStartedOpenRequest + 1 })),
    reset: () =>
        set(state => ({
            accountSwitches: state.accountSwitches + 1,
            yieldedToSheet: false,
            funnel: 'unknown',
            waitlisted: false,
            greetPending: false,
            name: null,
            activity: 'idle',
            engineRunId: null,
            ...freshGeneral(),
            surface: 'unknown',
            pendingPrompt: null,
            engaged: false,
            dock: IDLE_DOCK_FEED,
            gettingStartedAvailable: false,
        })),
}))

function freshGeneral() {
    const sessionId = randomUuid()
    return { sessionId, generalId: sessionId, draftId: null }
}

function applyOpen(set: (partial: Partial<ForemanState>) => void, open: boolean) {
    if (open) {
        useBoardStore.getState().selectAgent(null)
        useBoardStore.getState().selectSpace(null)
    }
    set({ open, yieldedToSheet: false })
}

/**
 * Puts its card in front of the user, on one of its screens or on the card itself (`null`): in the Simple
 * view the card is the column beside the chat, which takes the middle back from a coworker; elsewhere it
 * takes the column's place, which opens if it was parked.
 */
export function showForemanCardScreen(screen: ForemanCardScreen | null, simpleView: boolean) {
    const store = useForemanStore.getState()
    store.setCardScreen(screen)
    if (simpleView) {
        store.openInCenter()
        return useSimpleDetailsStore.getState().setWanted(true)
    }
    if (store.open !== true) applyOpen(useForemanStore.setState, true)
    store.setTab('routines')
}

/** No Chief of Staff on an engine yet (no machine, or a workspace still owing its onboarding): neither column nor orb. */
export const selectForemanVisible = (state: ForemanState): boolean => state.surface !== 'none' && state.surface !== 'onboarding'

/** A thread of General is on screen, rather than General itself. */
export const selectForemanInThread = (state: ForemanState): boolean => onEngine(state) && state.sessionId !== state.generalId

/** For everyone who has no use for `null`: undecided, the column is not open. */
export const selectForemanOpen = (state: ForemanState) => state.open === true

/**
 * The state the buddy shows. Work in progress always wins; otherwise the panel's opening speaks:
 * parked in the corner it dozes, deployed it waits to be spoken to, eyes open. Without this the
 * Foreman's two moments looked alike.
 */
export function foremanOrbState({ open, activity }: { open: boolean; activity: OrbActivity }): OrbActivity {
    if (activity !== 'idle') return activity
    return open ? 'listening' : 'idle'
}
