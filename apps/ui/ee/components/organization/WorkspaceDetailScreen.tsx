'use client'

import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { Suspense, use } from 'react'
import { toast } from 'sonner'

import {
    allocateOrganizationCreditAction,
    archiveOrganizationWorkspaceAction,
    deleteOrganizationWorkspaceAction,
    inviteOrganizationWorkspaceMemberAction,
    listOrganizationWorkspaceMembersAction,
    loadOrganizationWorkspaceAction,
    loadWorkspaceProAppsAction,
    openOrganizationWorkspaceAction,
    readOrganizationWorkspaceInvitationUrlAction,
    removeOrganizationWorkspaceMemberAction,
    resendOrganizationWorkspaceInvitationAction,
    restartOrganizationWorkspaceAction,
    restoreOrganizationWorkspaceAction,
    revokeOrganizationWorkspaceInvitationAction,
    saveWorkspaceProAppsAction,
    setOrganizationWorkspaceMemberRoleAction,
    takeBackOrganizationCreditAction,
} from '@/ee/actions/organization.actions'
import { resizeOrganizationWorkspaceAction } from '@/ee/actions/organization-billing.actions'
import { installOrganizationTemplatesAction } from '@/ee/actions/organization-templates.actions'
import { creditBalance, type CreditUsage } from '@/ee/lib/billing/credit-usage'
import { CONSOLE_HOME } from '@/ee/lib/organizations/console-routes'
import type { OrganizationWorkspaceDetail } from '@/ee/services/organization-workspaces.service'
import { ReadError } from '@/components/ui/read-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useActionRead } from '@/hooks/useActionRead'
import { RefusalError } from '@/hooks/useErrorText'
import { randomUuid } from '@/lib/random-uuid'
import { clearTabWorkspace, readTabWorkspace } from '@/lib/workspace/tab-workspace'
import { enterActiveWorkspace } from '@/lib/workspace/workspace-switch'

import { attempt } from './attempt'
import { consoleMachineOf, consoleMachinePerformanceOf, consoleMembersOf, consoleWorkspaceOf, type WorkspacePeople } from './console-data'
import { useConsole, useWriteBlock } from './ConsoleProvider'
import { useBlockReason } from './useBlockReason'
import { WorkspaceProApps } from './ProApps'
import { Section } from './parts'
import { WorkspaceAccess } from './WorkspaceAccess'
import { consoleStatusOf, isBusy, type CreditTransfer, type WriteBlock } from './types'
import { useConsoleChange } from './useConsoleChange'
import { useConsoleData } from './useConsoleData'
import { useTakeBackNotice } from './useTakeBackNotice'
import { useBuyCredit } from './useBuyCredit'
import type { PickableTemplate } from './TemplatePicker'
import { WorkspaceDetailView, type DetailAction } from './WorkspaceDetailView'
import { WorkspaceModels } from './WorkspaceModels'
import { WorkspaceUsage } from './WorkspaceUsage'

type Loaded = { workspace: OrganizationWorkspaceDetail }

type WorkspaceDetailScreenProps = { initial: Loaded; initialPeople: WorkspacePeople; usage: Promise<CreditUsage | null>; templates: PickableTemplate[] }

// A machine being resized is read again until it runs at its new size.
const isWaiting = ({ workspace }: Loaded) => isBusy(consoleStatusOf(workspace)) || workspace.sizing.resizing

export function WorkspaceDetailScreen({ initial, initialPeople, usage, templates }: WorkspaceDetailScreenProps) {
    const workspaceId = initial.workspace.id
    const t = useTranslations('organization')
    const router = useRouter()
    const { userId, reserveMicros, reload: reloadConsole } = useConsole()
    const buy = useBuyCredit(workspaceId)
    const block = useWriteBlock()
    const { data, reload: reloadWorkspace } = useConsoleData(initial, () => loadOrganizationWorkspaceAction(workspaceId), { waiting: isWaiting })
    const people = useConsoleData(initialPeople, () => listOrganizationWorkspaceMembersAction(workspaceId))
    const reload = () => Promise.all([reloadWorkspace(), reloadConsole()])
    const { pending, run } = useConsoleChange<DetailAction>(reload)
    const templating = useConsoleChange(reload)
    const credit = useConsoleChange(reload)
    const resizeChange = useConsoleChange(reload)
    // A larger machine is billed to the organization: owners only, like its Pro apps.
    const resizeBlock = useBlockReason(useWriteBlock('owner'))
    const access = useConsoleChange(() => Promise.all([people.reload(), reload()]))
    const noticeTakeBack = useTakeBackNotice()

    const { workspace } = data
    const shown = consoleWorkspaceOf(workspace, t('workspaces.unnamed'))

    // A tab still on it would open the app on a workspace that is gone.
    const leaveDeleted = () => {
        toast.success(t('danger.deleted', { name: shown.name }))
        void reloadConsole()
        if (readTabWorkspace() !== workspaceId) return router.push(CONSOLE_HOME)
        clearTabWorkspace()
        window.location.assign(CONSOLE_HOME)
    }

    const takeBack = async (transfer: CreditTransfer) => {
        const result = await credit.submit(() => takeBackOrganizationCreditAction(transfer))
        if (result.ok) noticeTakeBack(transfer, result.micros)
        return result
    }

    const resend = () => {
        const { pendingAdmin } = workspace
        if (!pendingAdmin) return
        void run('resend', () => resendOrganizationWorkspaceInvitationAction(workspaceId, pendingAdmin.invitationId), { done: () => toast.success(t('people.resent', { email: pendingAdmin.email })) })
    }

    const copyLink = () => {
        const { pendingAdmin } = workspace
        if (!pendingAdmin) return
        // Handed to the clipboard before it is read: Safari only copies within the click.
        const copy = async () => {
            const reading = attempt(() => readOrganizationWorkspaceInvitationUrlAction(workspaceId, pendingAdmin.invitationId))
            // A refusal rejects it, which leaves the clipboard as it was.
            const link = reading.then(result => (result.ok ? new Blob([result.inviteUrl], { type: 'text/plain' }) : Promise.reject(new Error('refused'))))
            const [result, [written]] = await Promise.all([reading, Promise.allSettled([navigator.clipboard.write([new ClipboardItem({ 'text/plain': link })])])])
            if (result.ok && written.status === 'rejected') throw written.reason
            return result
        }
        void run('copyLink', copy, { done: () => toast.success(t('people.linkCopied')) })
    }

    const expectMembers = (change: (members: WorkspacePeople['members']) => WorkspacePeople['members']) => people.expect(current => ({ ...current, members: change(current.members) }))

    const openWorkspace = () => {
        let elsewhere: string | undefined
        const open = async () => {
            const result = await openOrganizationWorkspaceAction(workspaceId)
            if (result.ok) elsewhere = result.url
            return result
        }
        return run('open', open, { leave: () => (elsewhere ? window.location.assign(elsewhere) : enterActiveWorkspace(workspaceId)) })
    }

    return (
        <WorkspaceDetailView
            workspace={shown}
            {...consoleMembersOf(people.data, userId)}
            reserveMicros={reserveMicros}
            machine={consoleMachineOf(workspace)}
            performance={consoleMachinePerformanceOf(workspace)}
            resize={{
                current: workspace.sizing.size,
                machine: workspace.sizing.reading,
                storagePacks: workspace.sizing.storagePacks,
                giftedStorageGib: workspace.sizing.giftedStorageGib,
                resizing: workspace.sizing.resizing,
                blockReason: resizeBlock,
                onResize: async size => {
                    const result = await resizeChange.change(() => resizeOrganizationWorkspaceAction(workspaceId, size, randomUuid()))
                    if (result.ok) toast.success(t('machine.size.resizing'))
                    return result
                },
            }}
            access={<AccessOfWorkspace workspaceId={workspace.id} block={block} />}
            models={<ModelsOfWorkspace workspaceId={workspace.id} />}
            proApps={<ProAppsOfWorkspace workspaceId={workspace.id} />}
            usage={
                <Suspense fallback={<WorkspaceUsage balance={null} usage={null} />}>
                    <SpentCredit usage={usage} usedMicros={workspace.usedMicros} leftMicros={workspace.leftMicros} />
                </Suspense>
            }
            pending={pending}
            block={block}
            onOpenWorkspace={openWorkspace}
            onInvite={(email, role) => access.submit(() => inviteOrganizationWorkspaceMemberAction(workspaceId, email, role))}
            onRoleChange={(person, role) => {
                const undo = expectMembers(members => members.map(member => (member.userId === person.userId ? { ...member, role } : member)))
                void access.change(() => setOrganizationWorkspaceMemberRoleAction(workspaceId, person.userId, role), undo)
            }}
            onRemove={person => {
                const undo = expectMembers(members => members.filter(member => member.userId !== person.userId))
                void access.change(() => removeOrganizationWorkspaceMemberAction(workspaceId, person.userId), undo)
            }}
            onRevoke={invitation => {
                const undo = people.expect(current => ({ ...current, invites: current.invites.filter(invite => invite.id !== invitation.id) }))
                void access.change(() => revokeOrganizationWorkspaceInvitationAction(workspaceId, invitation.id), undo)
            }}
            onResend={resend}
            onCopyLink={copyLink}
            onAllocate={transfer => credit.submit(() => allocateOrganizationCreditAction(transfer))}
            onBuy={buy}
            onTakeBack={takeBack}
            onRestart={() => run('restart', () => restartOrganizationWorkspaceAction(workspaceId), { done: () => toast.success(t('machine.restarting')) })}
            onArchive={() => run('archive', () => archiveOrganizationWorkspaceAction(workspaceId))}
            onRestore={() => run('restore', () => restoreOrganizationWorkspaceAction(workspaceId))}
            onDelete={() => run('delete', () => deleteOrganizationWorkspaceAction(workspaceId), { leave: leaveDeleted })}
            templates={templates}
            onInstallTemplates={templateIds => {
                const name = shown.name
                const installing = toast.loading(t('templates.install.started', { name }))
                void templating.change(() => installOrganizationTemplatesAction(workspaceId, templateIds)).then(result => {
                    toast.dismiss(installing)
                    if (result.ok && 'installed' in result) toast.success(t('templates.install.done', { count: Number(result.installed), name }))
                })
            }}
        />
    )
}

function SpentCredit({ usage, usedMicros, leftMicros }: { usage: Promise<CreditUsage | null>; usedMicros: number; leftMicros: number }) {
    const tErrors = useTranslations('errors')
    const spent = use(usage)
    if (!spent) return <p className="py-10 text-center text-sm text-muted-foreground">{tErrors('loadCreditUsageFailed')}</p>
    return <WorkspaceUsage balance={creditBalance({ budgetMicros: 0, usedMicros, topupMicros: leftMicros }, spent)} usage={spent} />
}

function AccessOfWorkspace({ workspaceId, block }: { workspaceId: number; block: WriteBlock | null }) {
    return <WorkspaceAccess workspaceId={workspaceId} blockReason={useBlockReason(block)} />
}

// Its models spend the organization's money: owners only, like the Models page.
function ModelsOfWorkspace({ workspaceId }: { workspaceId: number }) {
    return <WorkspaceModels workspaceId={workspaceId} blockReason={useBlockReason(useWriteBlock('owner'))} />
}

// The accounts it gives the workspace are billed to the organization: owners only, like its models.
function ProAppsOfWorkspace({ workspaceId }: { workspaceId: number }) {
    const t = useTranslations('organization.proApps')
    const blockReason = useBlockReason(useWriteBlock('owner'))
    const read = useActionRead(String(workspaceId), async () => {
        const result = await loadWorkspaceProAppsAction(workspaceId)
        if (!result.ok) throw new RefusalError(result)
        return result.proApps
    })
    if (!read.data)
        return (
            <Section title={t('title')}>
                <div className="pt-4">{read.error ? <ReadError error={read.error} onRetry={read.retry} /> : <Skeleton className="h-28 w-full rounded-md" />}</div>
            </Section>
        )
    const save = async (slots: Parameters<typeof saveWorkspaceProAppsAction>[1]) => {
        const result = await saveWorkspaceProAppsAction(workspaceId, slots, randomUuid())
        if (result.ok) read.update(() => result.proApps)
        return result
    }
    return <WorkspaceProApps apps={read.data.apps} manual={read.data.manual} blockReason={blockReason} onSave={save} />
}
