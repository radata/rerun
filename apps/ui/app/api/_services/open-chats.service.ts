import 'server-only'

import { applyMoves, type ChangeOpenChats, type DeviceKind, type OpenChatChange, type OpenChats } from '@rerun/contracts'

import { assertAgentAccess, type AccessedAgent, type Actor } from '@/app/api/_auth/access'
import { ownerFilterOf } from '@/app/api/_services/session-history.service'
import type { Database } from '@/app/api/database.types'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { inBatches, selectAll, selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

type OpenChatInsert = Database['public']['Tables']['open_chats']['Insert']
type OpenChatStateInsert = Database['public']['Tables']['open_chat_states']['Insert']
type Caller = { userId: string; agent: AccessedAgent; actor: Actor }
type OpenRow = { session_id: string; opened_at: string; position: number }

const NOTHING_OPEN: OpenChats = { chats: [], last: null }

// Whose open chats are asked for: a person's. An API key or the workspace itself has none.
async function callerOf(agentId: string, actor?: Actor): Promise<Caller | null> {
    const { actor: resolved, agent } = await assertAgentAccess(agentId, 'use', actor)
    return resolved.kind === 'user' ? { userId: resolved.userId, agent, actor: resolved } : null
}

// The threads of this coworker the caller may read among those: one deleted, of another coworker, or
// held by another member is left out.
async function readableThreads({ agent, actor }: Caller, sessionIds: string[]): Promise<Map<string, string | null>> {
    const owner = ownerFilterOf(agent, actor)
    if (!owner || sessionIds.length === 0) return new Map()
    const supabase = createServiceRoleClient()
    const batches = await Promise.all(inBatches(sessionIds).map(batch => selectMany(supabase, 'sessions', ['id', 'title'] as const, { id: batch, agent_id: agent.id, kind: 'thread', ...owner.filter })))
    const failed = batches.find(({ error }) => error)
    if (failed) throw failed.error
    return new Map(batches.flatMap(({ data }) => data ?? []).map(row => [row.id, row.title]))
}

// In the order of the tabs.
async function openRows({ userId, agent }: Caller): Promise<OpenRow[]> {
    const { data, error } = await selectAll(createServiceRoleClient(), 'open_chats', ['session_id', 'opened_at', 'position'] as const, { user_id: userId, agent_id: agent.id }, { column: 'position', ascending: true })
    if (error) throw error
    return data ?? []
}

async function lastPicked({ userId, agent }: Caller) {
    const { data, error } = await selectMaybeSingle(createServiceRoleClient(), 'open_chat_states', ['active_session_id', 'device_id', 'device_kind', 'changed_at'] as const, { user_id: userId, agent_id: agent.id })
    if (error) throw error
    return data
}

async function readFor(caller: Caller): Promise<OpenChats> {
    const [rows, last] = await Promise.all([openRows(caller), lastPicked(caller)])
    const readable = await readableThreads(caller, rows.map(row => row.session_id))
    const chats = rows.filter(row => readable.has(row.session_id)).map(row => ({ id: row.session_id, title: readable.get(row.session_id) ?? null }))
    const activeId = chats.some(chat => chat.id === last?.active_session_id) ? (last?.active_session_id ?? null) : null
    return { chats, last: last ? { activeId, deviceId: last.device_id, deviceKind: last.device_kind as DeviceKind, changedAt: last.changed_at } : null }
}

// Each a moment after the one before it, and after those already open, at the end of the tabs.
async function open(caller: Caller, sessionIds: string[]): Promise<void> {
    if (sessionIds.length === 0) return
    const held = await openRows(caller)
    const from = Math.max(Date.now(), ...held.map(row => Date.parse(row.opened_at) + 1))
    const last = Math.max(Date.now(), ...held.map(row => row.position + 1))
    const rows = sessionIds.map((sessionId, index): OpenChatInsert => ({ user_id: caller.userId, agent_id: caller.agent.id, session_id: sessionId, opened_at: new Date(from + index).toISOString(), position: last + index }))
    const { error } = await createServiceRoleClient().from('open_chats').upsert<OpenChatInsert>(rows, { onConflict: 'user_id,session_id', ignoreDuplicates: true })
    if (error) throw error
}

async function close({ userId, agent }: Caller, sessionIds: string[]): Promise<void> {
    const supabase = createServiceRoleClient()
    for (const batch of inBatches(sessionIds)) {
        const { error } = await supabase.from('open_chats').delete().eq('user_id', userId).eq('agent_id', agent.id).in('session_id', batch)
        if (error) throw error
    }
}

// The order the changes leave, made one after the other: a thread moved after one closed next keeps its place.
function orderAfter(start: string[], changes: OpenChatChange[], readable: Map<string, string | null>): string[] {
    let order = start
    for (const change of changes) {
        if (change.type === 'move') order = applyMoves(order, [change])
        else if (change.type === 'close') order = order.filter(id => id !== change.sessionId)
        else if (change.sessionId !== null && readable.has(change.sessionId) && !order.includes(change.sessionId)) order = [...order, change.sessionId]
    }
    return order
}

// The threads take the places `wanted` gives them among the positions they already hold; one it does
// not name (merged meanwhile) stays after them.
async function place(caller: Caller, wanted: string[]): Promise<void> {
    const rows = await openRows(caller)
    const byId = new Map(rows.map(row => [row.session_id, row]))
    const order = [...wanted.filter(id => byId.has(id)), ...rows.map(row => row.session_id).filter(id => !wanted.includes(id))]
    const moved = order.flatMap((sessionId, index): OpenChatInsert[] => {
        const row = byId.get(sessionId)!
        const position = rows[index].position
        return row.position === position ? [] : [{ user_id: caller.userId, agent_id: caller.agent.id, session_id: sessionId, opened_at: row.opened_at, position }]
    })
    if (moved.length === 0) return
    const { error } = await createServiceRoleClient().from('open_chats').upsert<OpenChatInsert>(moved, { onConflict: 'user_id,session_id' })
    if (error) throw error
}

export async function readOpenChats(agentId: string, actor?: Actor): Promise<OpenChats> {
    const caller = await callerOf(agentId, actor)
    return caller ? readFor(caller) : NOTHING_OPEN
}

export async function changeOpenChats(agentId: string, { device, changes, merge = [] }: ChangeOpenChats, actor?: Actor): Promise<OpenChats> {
    const caller = await callerOf(agentId, actor)
    if (!caller) return NOTHING_OPEN

    const readable = await readableThreads(caller, [...new Set([...merge, ...changes.flatMap(change => change.sessionId ?? [])])])
    const wanted = changes.some(change => change.type === 'move') ? orderAfter((await openRows(caller)).map(row => row.session_id), changes, readable) : null
    const opened = new Set<string>()
    const closed = new Set<string>()
    let picked: string | null | undefined
    for (const change of changes) {
        if (change.type === 'move') continue
        if (change.type === 'close') {
            opened.delete(change.sessionId)
            closed.add(change.sessionId)
        } else if (change.sessionId === null || readable.has(change.sessionId)) {
            picked = change.sessionId
            if (picked === null) continue
            closed.delete(picked)
            opened.add(picked)
        }
    }

    await close(caller, [...closed])
    if (merge.length > 0) {
        const held = (await openRows(caller)).map(row => row.session_id)
        const missing = merge.filter(id => readable.has(id) && !held.includes(id) && !closed.has(id))
        await open(caller, missing)
    }
    await open(caller, [...opened])
    if (picked !== undefined) {
        const state: OpenChatStateInsert = { user_id: caller.userId, agent_id: caller.agent.id, active_session_id: picked, device_id: device.id, device_kind: device.kind, changed_at: new Date().toISOString() }
        const { error } = await createServiceRoleClient().from('open_chat_states').upsert<OpenChatStateInsert>(state, { onConflict: 'user_id,agent_id' })
        if (error) throw error
    }
    if (wanted) await place(caller, wanted)
    return readFor(caller)
}
