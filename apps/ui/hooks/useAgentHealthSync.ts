'use client'

import type { AgentHealthResult } from '@/app/api/_services/gateway.service'
import { reloadUnreadAgentContexts } from '@/hooks/useAgentContext'
import { useLastInteraction } from '@/hooks/useLastInteraction'
import { useVisibleInterval } from '@/hooks/useVisibleInterval'
import { isIdle } from '@/lib/notifications/presence'
import { translated } from '@/lib/i18n/toast-text'
import { useBoardStore } from '@/stores/board.store'
import { useMachineHealthStore } from '@/stores/machine-health.store'
import { settleMachineTransition } from '@rerun/contracts'
import { useCallback, useRef } from 'react'
import { toast } from 'sonner'

const POLL_INTERVAL = 10_000
// Nobody has touched the page for PRESENCE_IDLE_MS (a board left open on a second screen, a tab
// forgotten overnight): the poll slows down rather than stops, so a board watched without a click
// still moves, its sessions arriving through Realtime meanwhile. The first gesture reads at once and
// goes back to every ten seconds.
const IDLE_POLL_INTERVAL = 5 * 60_000
const GRACE_IDLE = 2
const GRACE_WORKING = 5
// A Box absent from the caller's reach this many polls in a row leaves the board: one miss can be a
// Box created a moment ago that the health read did not see yet.
const SPACE_GONE_STRIKES = 2

export function useAgentHealthSync(workspaceId: number | undefined) {
    const offlineStrikes = useRef<Record<string, number>>({})
    const restartStrikes = useRef(0)
    const missingSpaceStrikes = useRef<Record<string, number>>({})
    // A check longer than the interval must not start a second one on top.
    const inFlight = useRef(false)
    const lastSyncAt = useRef(0)

    const sync = useCallback(async () => {
        if (!workspaceId || inFlight.current) return
        inFlight.current = true
        lastSyncAt.current = Date.now()
        try {
            const res = await fetch('/api/agents/health', { cache: 'no-store' })
            if (!res.ok) return
            const { statuses, links, spaceIds, machine } = (await res.json()) as AgentHealthResult
            if (machine) applyMachineHealth(machine, restartStrikes)
            const { agents, agentOnlineMap, agentEngineBusyMap, setAgentOnline, setAgentEngineBusy, setLiveLinks } = useBoardStore.getState()

            setLiveLinks(links)
            if (Array.isArray(spaceIds)) dropUnreachableSpaces(new Set(spaceIds), missingSpaceStrikes.current)

            for (const agent of agents) {
                const health = statuses[agent.id]
                if (!health) continue

                const unreachable = health === 'offline'
                const wasWorking = agentEngineBusyMap[agent.id] ?? false
                const grace = wasWorking ? GRACE_WORKING : GRACE_IDLE
                const currentlyOnline = agentOnlineMap[agent.id] ?? true

                if (unreachable) {
                    const strikes = (offlineStrikes.current[agent.id] ?? 0) + 1
                    offlineStrikes.current[agent.id] = strikes
                    const shouldBeOnline = strikes < grace
                    if (currentlyOnline !== shouldBeOnline) setAgentOnline(agent.id, shouldBeOnline)
                    continue
                }

                offlineStrikes.current[agent.id] = 0
                if (!currentlyOnline) setAgentOnline(agent.id, true)

                const currentlyBusy = agentEngineBusyMap[agent.id] ?? false
                const shouldBeBusy = health === 'working'
                if (currentlyBusy !== shouldBeBusy) setAgentEngineBusy(agent.id, shouldBeBusy)
            }
        } catch {
        } finally {
            inFlight.current = false
        }
    }, [workspaceId])

    const { lastInteractionRef } = useLastInteraction(!!workspaceId, () => void sync())
    const tick = useCallback(() => {
        const now = Date.now()
        // Half a tick of slack, so a tick that lands a moment early does not stretch the wait by a tick.
        if (isIdle(lastInteractionRef.current, now) && now - lastSyncAt.current < IDLE_POLL_INTERVAL - POLL_INTERVAL / 2) return
        return sync()
    }, [sync, lastInteractionRef])

    useVisibleInterval(tick, POLL_INTERVAL)
}

// A first unexplained silence keeps what the board already said (nothing, or the backup that just
// ended), and only the engine answering again says the machine is back.
function applyMachineHealth(machine: NonNullable<AgentHealthResult['machine']>, restartStrikes: { current: number }) {
    const store = useMachineHealthStore.getState()
    const reading = machine.transition ?? null
    const settled = settleMachineTransition(reading, store.transition, restartStrikes.current)
    restartStrikes.current = settled.restartStrikes
    const transition = settled.transition
    const wasAway = store.transition !== null
    store.setMachineHealth({ resources: machine.resources, saturated: machine.saturated, transition })
    if (wasAway && !reading && !machine.saturated) {
        store.markBack()
        reloadUnreadAgentContexts()
    }
}

function dropUnreachableSpaces(reachable: Set<string>, strikes: Record<string, number>) {
    const { spaces, dropSpaces } = useBoardStore.getState()
    const gone: string[] = []
    for (const space of spaces) {
        if (reachable.has(space.id)) {
            delete strikes[space.id]
            continue
        }
        strikes[space.id] = (strikes[space.id] ?? 0) + 1
        if (strikes[space.id] >= SPACE_GONE_STRIKES) gone.push(space.id)
    }
    if (!gone.length) return
    for (const id of gone) delete strikes[id]
    if (dropSpaces(gone)) toast(translated('errors.boxAccessLost'))
}
