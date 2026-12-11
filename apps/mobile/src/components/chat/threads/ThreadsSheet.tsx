import { reportBestEffortFailure, type RoutineRef, type ThreadPlaces } from '@rerun/contracts'
import { router } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'use-intl'

import { fetchThreadPlaces } from '@/api/chat'
import { useAuth } from '@/auth/AuthProvider'

import { useConversationRename } from '../useConversationRename'
import { useCoworkerConversations } from '../useCoworkerConversations'
import { generalThreadsOf, placesHeld, waitingThreads, type HeldRoutine, type ThreadFilter } from './general-threads'
import { NEW_THREAD, threadHref } from './thread-navigation'
import type { PlaceChip } from './ThreadPlaceChips'
import { ThreadsSheetView } from './ThreadsSheetView'
import { useGeneralThreads } from './useGeneralThreads'

const routinePlace = (routine: RoutineRef) => `routine:${routine.byTitle ? 't' : 'n'}:${routine.name}`

function filterOf(place: string, routines: readonly RoutineRef[]): ThreadFilter {
    if (place === 'chat') return { origin: 'chat' }
    if (place === 'coworker') return { origin: 'coworker' }
    const routine = routines.find(candidate => routinePlace(candidate) === place)
    return routine ? { routine: { name: routine.name, byTitle: routine.byTitle } } : {}
}

// Every thread of a coworker, opened from its General, sorted into places as on the web: what waits on
// the person, the chats, what another coworker opened, then one place per routine. It opens on what
// waits when something does. A pick closes the sheet and opens the thread on top of General.
export function ThreadsSheet({ agentId, name }: { agentId: string; name: string }) {
    const t = useTranslations('mobileChat.threadsSheet')
    const { session, me } = useAuth()
    const caller = session && me ? { accessToken: session.access_token, workspaceId: me.workspace.id } : null
    const { conversations: listed, loaded, reload, complete } = useCoworkerConversations(agentId)
    const { titled } = useConversationRename(reload)
    const conversations = useMemo(() => listed.map(titled), [listed, titled])
    const held = useMemo(() => generalThreadsOf(conversations), [conversations])
    const waiting = useMemo(() => waitingThreads(held), [held])

    // Null until the hub has counted them. When it could not (a hub older than them, no network), the
    // places come from the threads the list holds, without counts.
    const [places, setPlaces] = useState<ThreadPlaces | null>(null)
    const [placesFailed, setPlacesFailed] = useState(false)
    // Read when the places are asked for: a token refreshed meanwhile is not a new list.
    const callerRef = useRef(caller)
    useEffect(() => {
        callerRef.current = caller
    })
    const signedIn = caller !== null
    useEffect(() => {
        const asker = callerRef.current
        if (!asker) return
        let alive = true
        fetchThreadPlaces(asker, agentId)
            .then(read => alive && setPlaces(read))
            .catch(err => {
                reportBestEffortFailure(err, 'thread places not read', { agentId })
                if (alive) setPlacesFailed(true)
            })
        return () => {
            alive = false
        }
    }, [agentId, signedIn])

    const [picked, setPicked] = useState<string | null>(null)
    const fallback = useMemo(() => placesHeld(held), [held])
    const routines: (HeldRoutine & { runs: number | null })[] = places ? places.routines : placesFailed ? fallback.routines.map(routine => ({ ...routine, runs: null })) : []
    const fromCoworkers = places ? places.fromCoworkers > 0 : placesFailed && fallback.fromCoworkers
    const place = picked ?? (waiting.length > 0 ? 'needs' : 'chat')
    const feed = useGeneralThreads(caller, agentId, conversations, complete, filterOf(place, routines))
    const threads = place === 'needs' ? waiting : feed.threads

    const chips: PlaceChip[] = [
        { key: 'needs', label: t('places.needsYou'), count: waiting.length, attention: waiting.length > 0 },
        { key: 'chat', label: t('places.chats'), count: places?.chats ?? null },
        ...(fromCoworkers ? [{ key: 'coworker', label: t('places.fromCoworkers'), count: places?.fromCoworkers ?? null }] : []),
        ...routines.map(routine => ({ key: routinePlace(routine), label: routine.name, count: routine.runs, failed: routine.lastFailed })),
    ]
    const empty = loaded && waiting.length === 0 && (places ? places.chats === 0 && places.fromCoworkers === 0 && places.routines.length === 0 : placesFailed && held.length === 0)

    const go = (id: string) => {
        router.back()
        router.push(threadHref(agentId, id))
    }

    return (
        <ThreadsSheetView
            name={name}
            threads={threads}
            loaded={loaded && (place === 'needs' || feed.settled)}
            empty={empty}
            chips={chips}
            place={place}
            onPlaceChange={setPicked}
            olderLeft={place !== 'needs' && feed.olderLeft}
            loadingOlder={feed.loadingOlder}
            onLoadOlder={() => void feed.loadOlder()}
            onOpen={go}
            onNew={() => go(NEW_THREAD)}
            onClose={() => router.back()}
        />
    )
}
