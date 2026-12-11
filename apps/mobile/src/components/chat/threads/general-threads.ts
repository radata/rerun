import { isRunOf, needsHuman, routineRefOf, threadOriginOf, type Conversation, type RoutineRef, type SessionStatus, type ThreadOrigin, type ThreadRoutine } from '@rerun/contracts'

export type ThreadItem = Pick<Conversation, 'title' | 'status' | 'source' | 'automationName' | 'outcome' | 'originAgentName'> & { id: string; createdAt: string; firstMessage?: string | null }

/**
 * The threads General hangs between its messages, as the web lists them: the coworker's
 * conversations other than General that the hub keeps a row of. One another coworker opened on the
 * Box and nobody adopted yet has no id and stays in the Threads menu only.
 */
export function generalThreadsOf(conversations: readonly Conversation[]): ThreadItem[] {
    return conversations
        .flatMap(conversation =>
            conversation.kind === 'thread' && conversation.id && conversation.createdAt
                ? [{ id: conversation.id, title: conversation.title, status: conversation.status, source: conversation.source, automationName: conversation.automationName, outcome: conversation.outcome, originAgentName: conversation.originAgentName, createdAt: conversation.createdAt, firstMessage: conversation.firstMessage }]
                : []
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

// The threads read further back, below the newest ones the list holds, never twice.
export function withOlderThreads(held: readonly ThreadItem[], older: readonly ThreadItem[]): ThreadItem[] {
    const known = new Set(held.map(thread => thread.id))
    return [...held, ...older.filter(thread => !known.has(thread.id))]
}

export type ThreadState = 'live' | 'needs' | 'error' | 'done'

export function threadStateOf(status: SessionStatus): ThreadState {
    if (status === 'working') return 'live'
    if (status === 'error') return 'error'
    if (needsHuman(status)) return 'needs'
    return 'done'
}

function waitsOnPerson(thread: ThreadItem): boolean {
    const state = threadStateOf(thread.status)
    return state === 'needs' || state === 'error'
}

// What waits on the person: a question, an approval, a failure.
export const waitingThreads = (threads: readonly ThreadItem[]) => threads.filter(waitsOnPerson)

export const waitingThreadCount = (threads: readonly ThreadItem[]) => waitingThreads(threads).length

// The threads of one place of the Threads sheet: those one kind of event started, or the runs of one
// routine. An empty filter keeps them all.
export type ThreadFilter = { origin?: ThreadOrigin; routine?: RoutineRef }

export const threadsIn = (threads: readonly ThreadItem[], filter: ThreadFilter) => threads.filter(thread => (!filter.origin || threadOriginOf(thread.source) === filter.origin) && (!filter.routine || isRunOf(thread, filter.routine)))

export type HeldRoutine = Omit<ThreadRoutine, 'runs'>

// The places the threads a list holds show by themselves, for when the hub could not count them (a hub
// older than the places, no network): whether another coworker opened any, and each routine from its
// newest run. No counts: the list may not hold every thread.
export function placesHeld(threads: readonly ThreadItem[]): { fromCoworkers: boolean; routines: HeldRoutine[] } {
    const routines = new Map<string, HeldRoutine>()
    for (const thread of threads) {
        if (thread.source !== 'schedule' && thread.source !== 'trigger') continue
        const ref = routineRefOf(thread)
        const key = `${ref.byTitle}:${ref.name}`
        if (!routines.has(key)) routines.set(key, { ...ref, source: thread.source, lastFailed: thread.outcome === 'failed' })
    }
    return { fromCoworkers: threads.some(thread => threadOriginOf(thread.source) === 'coworker'), routines: [...routines.values()] }
}
