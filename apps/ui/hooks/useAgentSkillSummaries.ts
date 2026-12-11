'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { listSkillSummariesAction } from '@/app/api/_actions/agent.actions'
import type { EngineSkillSummary } from '@/lib/engine/types'

// The `/` menu of every conversation tab of an agent lists the same skills. One store per agent
// reads them once; what changes them says so: a run that ended (the agent may have written one),
// a proposal that landed, the Skills tab after its own listing. `null` until a listing has answered.
// The Skills tab keeps the full list, files included, and reads it again on every invalidation.

const snapshots = new Map<string, EngineSkillSummary[] | null>()
const revisions = new Map<string, number>()
const listeners = new Map<string, Set<() => void>>()
const inflight = new Set<string>()

function emit(agentId: string) {
    for (const listener of listeners.get(agentId) ?? []) listener()
}

async function load(agentId: string) {
    if (inflight.has(agentId)) return
    inflight.add(agentId)
    try {
        snapshots.set(agentId, await listSkillSummariesAction(agentId))
    } finally {
        inflight.delete(agentId)
    }
    emit(agentId)
}

function listen(agentId: string, listener: () => void) {
    let set = listeners.get(agentId)
    if (!set) {
        set = new Set()
        listeners.set(agentId, set)
    }
    set.add(listener)
    return () => {
        set.delete(listener)
    }
}

function subscribe(agentId: string, listener: () => void) {
    const unsubscribe = listen(agentId, listener)
    if (!snapshots.has(agentId)) void load(agentId)
    return unsubscribe
}

export function invalidateAgentSkillSummaries(agentId: string) {
    revisions.set(agentId, (revisions.get(agentId) ?? 0) + 1)
    emit(agentId)
    if (snapshots.has(agentId) || listeners.get(agentId)?.size) void load(agentId)
}

// A skill of the Brain is in every agent's menu: changing one reads every menu again.
export function invalidateAllAgentSkillSummaries() {
    for (const agentId of new Set([...snapshots.keys(), ...listeners.keys()])) invalidateAgentSkillSummaries(agentId)
}

export function setAgentSkillSummaries(agentId: string, skills: EngineSkillSummary[]) {
    snapshots.set(agentId, skills.map(({ slug, name, description }) => ({ slug, name, description })))
    emit(agentId)
}

export function useAgentSkillsRevision(agentId: string): number {
    const listenToAgent = useCallback((listener: () => void) => listen(agentId, listener), [agentId])
    return useSyncExternalStore(
        listenToAgent,
        () => revisions.get(agentId) ?? 0,
        () => 0,
    )
}

export function useAgentSkillSummaries(agentId: string): EngineSkillSummary[] | null {
    const subscribeToAgent = useCallback((listener: () => void) => subscribe(agentId, listener), [agentId])
    return useSyncExternalStore(
        subscribeToAgent,
        () => snapshots.get(agentId) ?? null,
        () => null,
    )
}
