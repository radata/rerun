import 'server-only'
import type { VaultItemSummary } from '@rerun/contracts'
import { pushNotification } from '@rerun/cloud/email'
import type { SupabaseClient } from '@supabase/supabase-js'

import { selectWorkspaceMembers } from '@/app/api/_auth/workspace-members'
import type { Database } from '@/app/api/database.types'
import { brandAppUrl } from '@/lib/brand/urls'
import { workspaceBrand } from '@/lib/brand/workspace'
import { EngineRequestError } from '@/lib/engine/client'
import { getVaultItem } from '@/lib/engine/vault-client'
import type { NoticeCopy } from '@/lib/notifications/notice-copy'
import type { NotificationRecipients } from '@/lib/notifications/routing'
import { VAULT_ENTRY_PARAM, VAULT_LOST_EVENT } from '@/lib/vault/alert'
import { WORKSPACE_PARAM } from '@/lib/workspace/workspace-header'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import { adminsToAlert, resolveAlert, sendAlert } from './admin-alert.service'
import { sendAccountSignedOutEmail } from './email.service'
import { findWorkspaceEngine } from './workspace-engine.service'
import { readMembersNotificationPrefs } from '@/app/api/_services/notification-prefs.service'

type Client = SupabaseClient<Database>
type NotificationInsert = Database['public']['Tables']['notifications']['Insert']

// What closes an alert is a sign-in or a test that passes. Were neither ever to come, past a month an
// alert left open no longer counts.
const FORGOTTEN_AFTER_MS = 30 * 24 * 60 * 60_000

const alertKey = (workspaceId: number, itemId: string) => `workspace:${workspaceId}:vault:${itemId}`

/**
 * A connection of the Vault that worked stopped working: its sign-in was refused for good, or a test
 * found its server refusing it. The admins see it in the app and on their devices, and those away get
 * one email, until it works again. Never throws: the alert must not undo what reported it.
 */
export async function alertLostVaultEntry(workspaceId: number, itemId: string): Promise<void> {
    try {
        const engine = await findWorkspaceEngine(workspaceId)
        if (!engine) return
        const item = await getVaultItem(engine.conn, itemId).catch(err => {
            if (err instanceof EngineRequestError && err.status === 404) return null
            throw err
        })
        if (!item) return
        const supabase = createServiceRoleClient()
        const { data: admins } = await selectWorkspaceMembers(supabase, ['user_id'] as const, { workspace_id: workspaceId, role: 'admin' })
        const adminIds = (admins ?? []).map(admin => admin.user_id)
        if (!adminIds.length) return
        await notifyAdmins(supabase, workspaceId, item, adminIds)
        await emailAdmins(supabase, workspaceId, item)
    } catch (err) {
        console.error('[vault] failed to alert about a lost connection', workspaceId, itemId, err)
    }
}

// A sign-in or a test that passes: the next loss is heard of again. Never throws, like the alert.
export async function closeVaultAlert(workspaceId: number, itemId: string): Promise<void> {
    try {
        await resolveAlert(createServiceRoleClient(), alertKey(workspaceId, itemId))
    } catch (err) {
        console.error('[vault] failed to close the alert of a connection', workspaceId, itemId, err)
    }
}

async function notifyAdmins(supabase: Client, workspaceId: number, item: VaultItemSummary, adminIds: string[]): Promise<void> {
    const copy: NoticeCopy = { key: 'vaultLost', values: { app: item.name } }
    const message = `${item.name} stopped working. Reconnect it in the Vault so your coworkers can use it again.`
    const recipients: NotificationRecipients = Object.fromEntries(adminIds.map(id => [id, 'workspace' as const]))
    const notifiedAt = new Date().toISOString()
    const { data: stored, error } = await supabase
        .from('notifications')
        .insert<NotificationInsert>({
            workspace_id: workspaceId,
            space_id: null,
            agent_id: null,
            engine_agent_id: null,
            event: VAULT_LOST_EVENT,
            kind: 'connector',
            message,
            metadata: { vaultItemId: item.id, app: item.name, notice: copy },
            recipients,
            notified_at: notifiedAt,
        })
        .select('id')
        .single()
    if (error || !stored) throw new Error(error?.message ?? 'notification not stored')

    const members = await readMembersNotificationPrefs(supabase, workspaceId, adminIds)
    await pushNotification(supabase, {
        workspaceId,
        agentId: null,
        agentName: item.name,
        conversationId: null,
        sourceKey: alertKey(workspaceId, item.id),
        notification: { event: 'agent.notification', kind: 'connector', agentId: '', message, metadata: { notice: copy }, timestamp: notifiedAt },
        recipients,
        members,
        notificationIds: Object.fromEntries(adminIds.map(id => [id, stored.id])),
    })
}

async function emailAdmins(supabase: Client, workspaceId: number, item: VaultItemSummary): Promise<void> {
    const { data: workspace } = await selectMaybeSingle(supabase, 'workspaces', ['name'] as const, { id: workspaceId })
    if (!workspace) return
    const brand = await workspaceBrand(workspaceId)
    const alert = { workspaceId, key: alertKey(workspaceId, item.id), awayOnly: true, reopenAfterMs: FORGOTTEN_AFTER_MS, brand }
    const adminIds = await adminsToAlert(supabase, alert)
    if (!adminIds.length) return
    const coworkers = await holders(supabase, workspaceId, item)
    await sendAlert(supabase, alert, adminIds, ({ to, locale, unsubscribeUrl }) =>
        sendAccountSignedOutEmail({
            to,
            kind: 'app',
            account: item.name,
            coworkers,
            workspaceName: workspace.name,
            reconnectUrl: `${brandAppUrl(brand)}/?${WORKSPACE_PARAM}=${workspaceId}&${VAULT_ENTRY_PARAM}=${encodeURIComponent(item.id)}`,
            unsubscribeUrl,
            locale,
            brand,
        }),
    )
}

// The coworkers the entry is attached to. One shared with everyone names none: the email says "the
// coworkers that use it".
async function holders(supabase: Client, workspaceId: number, item: VaultItemSummary): Promise<string[]> {
    if (item.sharedWithAll || item.agentIds.length === 0) return []
    const { data } = await selectMany(supabase, 'agents', ['name'] as const, { workspace_id: workspaceId, engine_agent_id: item.agentIds, disabled_at: { isNull: true } })
    return (data ?? []).map(agent => agent.name.trim()).filter(Boolean)
}
