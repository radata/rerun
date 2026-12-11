import { callableEngineAgentIds, requireLightSessionActor, type Actor } from '@/app/api/_auth/access'
import { createSessionRow, resolveAgentTarget, updateSessionStatus } from '@/app/api/_services/chat.service'
import { participantIdOf, recordSessionParticipant } from '@/app/api/_services/notification-audience.service'
import type { Database } from '@/app/api/database.types'
import { generateSessionTitle } from '@/lib/ai/generate-title'
import { reformulateKickoff } from '@/lib/ai/reformulate-kickoff'
import { offersTeamRequests } from '@/lib/brand/connection'
import { seedSessionTitle } from '@/lib/chat/session-title'
import { chat, supportsCoworkerIntro } from '@/lib/engine/client'
import { turnRulesFor } from '@/lib/workspace/features.server'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { bestEffort, COWORKER_INTRO_MARKER, type MessageAuthor } from '@rerun/contracts'
import { discardBody } from '@/lib/net/discard-body'

export type KickoffResult = { ok: true; sessionId: string; runId: string | null } | { ok: false; error: string; agentGone: boolean }

// Sends a freshly created agent's first message entirely server-side, so delivery never depends
// on the chat panel mounting client-side. The engine pumps the run stream itself
// (registerRunStream), so the run completes even though nobody consumes the HTTP response here;
// the UI re-attaches to it afterwards via /api/chat/resume with the returned run id.
// `actor` is the v1 route's caller; omitted, the browser session's.
//
// A coworker created with a name and no job is given `intro`: the hidden marker then opens its chat, and
// it speaks first to ask what it should do, in `intro.language` (the language the person reads the app
// in). The conversation is named after the coworker, and keeps that name.
export type KickoffInput = { kickoff?: string; description?: string; intro?: { name: string; language?: string } }

export async function startKickoff(agentId: string, input: KickoffInput, author: MessageAuthor, actor?: Actor): Promise<KickoffResult> {
    let target: Awaited<ReturnType<typeof resolveAgentTarget>>
    try {
        target = await resolveAgentTarget(agentId, 'use', actor)
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Coworker not found', agentGone: true }
    }

    try {
        const kickoff = input.kickoff?.trim()
        const description = input.description?.trim()
        const brief = kickoff || (description ? await reformulateKickoff(description).catch(() => description) : '')
        // An engine that cannot read the cue would answer it as a message: its chat is left empty instead.
        const intro = !brief && input.intro && (await supportsCoworkerIntro(target.conn)) ? input.intro : null
        const message = brief || (intro ? COWORKER_INTRO_MARKER : '')
        if (!message) return { ok: false, error: 'Nothing to send', agentGone: true }

        const caller = actor ?? (await requireLightSessionActor())
        const [callableAgentIds, { privateSetup }] = await Promise.all([callableEngineAgentIds(caller), turnRulesFor(caller)])
        const engineRes = await chat(target.conn, target.engineAgentId, { message, source: 'dashboard', author, callableAgentIds, teamRequests: await offersTeamRequests(target.conn), ...(privateSetup ? { privateSetup } : {}), ...(intro?.language ? { userLanguage: intro.language } : {}) })
        if (!engineRes.ok) {
            const errBody = await engineRes.text().catch(() => '')
            return { ok: false, error: `Engine error: ${engineRes.status} ${errBody}`, agentGone: false }
        }

        const engineSessionId = engineRes.headers.get('x-session-id')
        const runId = engineRes.headers.get('x-run-id')
        discardBody(engineRes)
        if (!engineSessionId) return { ok: false, error: 'Engine did not return a session id', agentGone: false }

        const sessionId = await createSessionRow(agentId, engineSessionId, intro ? intro.name : message, null, undefined, 'thread', intro ? null : message)
        await updateSessionStatus(sessionId, 'working')
        if (caller.kind === 'user') await recordSessionParticipant(sessionId, participantIdOf(caller))
        if (intro) return { ok: true, sessionId, runId }

        bestEffort(
            generateSessionTitle(message).then(async title => {
                const supabase = createServiceRoleClient()
                await supabase.from('sessions').update<Database['public']['Tables']['sessions']['Update']>({ title }).eq('id', sessionId).eq('title', seedSessionTitle(message))
            }),
            'session title not written',
            { sessionId },
        )

        return { ok: true, sessionId, runId }
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to send the kickoff', agentGone: false }
    }
}
