import { ORGANIZATION_AUTHOR_ID, SESSION_ARCHIVED, parseApprovalDecisions, sleep, type MessageAuthor } from '@rerun/contracts'

import { recordAudit, type AuditAuthor, type AuditBy } from '@/app/api/_services/audit.service'
import { offersTeamRequests } from '@/lib/brand/connection'
import { chat } from '@/lib/engine/client'
import type { EngineConnection } from '@/lib/engine/types'
import { emitReplyWebhook } from '@/lib/webhooks/hub-events'
import { discardBody } from '@/lib/net/discard-body'

export type ChatParams = Parameters<typeof chat>[2]

// A queued message leaves the moment the conversation reads as free on the client, but the engine
// only drops its session claim once the run has written its transcript and torn its provider down,
// which takes seconds on a CLI provider. So a 409 here is the normal path, not an incident.
export const QUEUED_RETRY_DELAYS_MS = [250, 500, 1_000, 1_500, 2_500, 4_000, 4_000, 4_000, 4_000, 4_000]

// `auditBy`: who decided, for a message with no author (an API key's), when it answers a card.
export async function startChat(conn: EngineConnection, engineAgentId: string, chatParams: ChatParams, delays: readonly number[] | null, auditBy?: AuditAuthor): Promise<Response> {
    const params = { ...chatParams, teamRequests: await offersTeamRequests(conn) }
    let res = await chat(conn, engineAgentId, params)
    for (const delay of delays ?? []) {
        if (res.status !== 409 || (await refusedAsArchived(res))) break
        discardBody(res)
        await sleep(delay)
        res = await chat(conn, engineAgentId, params)
    }
    // Every answer to a card goes through here, from the web, the app and the API alike.
    if (res.ok) {
        void emitReplyWebhook({ workspaceId: conn.workspaceId, engineAgentId, engineSessionId: chatParams.sessionId, text: chatParams.message, author: chatParams.author })
        const by = chatParams.author ? authorOf(chatParams.author) : auditBy
        if (conn.workspaceId && by) recordDecisions(conn.workspaceId, engineAgentId, chatParams.message, by)
    }
    return res
}

const authorOf = (author: MessageAuthor): AuditBy => (author.id === ORGANIZATION_AUTHOR_ID ? { kind: 'organization' } : { kind: 'member', userId: author.id })

// One line of the audit log per action a person approved or denied on a coworker's card.
function recordDecisions(workspaceId: number, engineAgentId: string, text: string, by: AuditAuthor) {
    const decisions = parseApprovalDecisions(text)
    if (!decisions) return
    for (const { action, decision } of decisions) {
        void recordAudit(workspaceId, by, { action: decision === 'approved' ? 'actionApproved' : 'actionDenied', target: action, about: { engineAgentId } })
    }
}

// An archived conversation the machine refused: waiting does not free it, only restoring it does.
export async function refusedAsArchived(res: Response): Promise<boolean> {
    if (res.status !== 409) return false
    const body = (await res.clone().json().catch(() => null)) as { code?: string } | null
    return body?.code === SESSION_ARCHIVED
}
