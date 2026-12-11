import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { CrispChat } from '@rerun/cloud/support'
import { CoworkerLooks } from '@/components/agent/CoworkerLooks'
import { BoardChatSplit } from '@/components/layout/BoardChatSplit'
import { FeatureFlagsProvider } from '@/components/layout/FeatureFlagsProvider'
import { WorkspaceMenuReadsProvider, type WorkspaceMenuReads } from '@/components/layout/WorkspaceMenuReads'
import { WorkspaceSwitchLoader } from '@/components/layout/WorkspaceSwitchLoader'
import { QuickAskReceiver } from '@/components/desktop-shell/QuickAskReceiver'
import { paidAppFlags } from '@rerun/cloud/apps.server'
import { startBackgroundSchedules } from '@rerun/cloud/tasks'
import { WorkspaceViewProvider } from '@/components/workspace-view/WorkspaceViewProvider'
import { FOREMAN_PLACEMENT_COOKIE, parseForemanPlacement } from '@/lib/foreman-layout'
import { FOREMAN_OPEN_COOKIE, parseForemanOpen } from '@/lib/foreman-open'
import { parseWorkspaceView, WORKSPACE_VIEW_COOKIE } from '@/lib/workspace-view'
import { isTeamSession, TEAM_SESSION_COOKIE } from '@/lib/auth/team-session'
import { getServerSession } from '@/supabase/session/getServerSession'
import { supportChatTokenOf } from '@/app/api/_services/support-token.service'
import { vaultSignedOutCount } from '@/app/api/_services/vault.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { SessionProvider, type InitialSession } from '@/supabase/session/SessionProvider'
import { getBrand } from '@/lib/brand/server'
import { requestHostScope } from '@/lib/brand/host-scope'
import { NoHostAccess } from '@/components/brand/NoHostAccess'
import { getPageBrand } from '@/lib/brand/page'
import { RerunOnly } from '@/components/brand/RerunOnly'
import { WorkspaceBrandProvider } from '@/components/brand/WorkspaceBrandProvider'
import { WorkspaceFeaturesProvider, type InitialWorkspaceFeatures } from '@/components/workspace/WorkspaceFeaturesProvider'
import { workspaceFeaturesOf } from '@/lib/workspace/features.server'
import { runsOnOrganizationKey } from '@/ee/services/organization-workspace-models.service'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { FULL_ACCESS, isWhiteLabel } from '@rerun/contracts'
import { getTranslations } from 'next-intl/server'

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations('layout.dashboard')
    return { title: t('metaTitle'), description: t('metaDescription') }
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
    // Once per server process, on the first board anyone opens: the crons a self-hosted app runs itself.
    startBackgroundSchedules()
    // A client workspace's apps are read from the database: a failed read hides them, never the board.
    const flags = paidAppFlags().catch((err): Awaited<ReturnType<typeof paidAppFlags>> => {
        console.error('[apps] could not read the paid apps offered', err)
        return {}
    })
    const [apps, session, hostBrand, hostScope] = await Promise.all([flags, getServerSession(), getBrand(), requestHostScope()])
    if (hostScope?.organizationId && session.session && !session.user) return <NoHostAccess organizationId={hostScope.organizationId} userId={session.session.id} />
    const cookieStore = await cookies()
    // The team on a customer's account must not open that customer's conversation. On Rerun's address the
    // key is there whatever the workspace: going from a managed one to another reloads nothing.
    const opensAccountChat = !isWhiteLabel(hostBrand) && !isTeamSession(cookieStore.get(TEAM_SESSION_COOKIE)?.value, session.user?.id)
    const managedWorkspace = session.workspace && isManagedWorkspace(session.workspace) ? session.workspace : null
    const [brand, supportChatToken, features, modelsOnOrganizationKey] = await Promise.all([
        getPageBrand(),
        session.user && opensAccountChat ? supportChatTokenOf(createServiceRoleClient(), session.user.id) : null,
        managedWorkspace ? (session.membership?.organization_staff ? FULL_ACCESS : workspaceFeaturesOf(managedWorkspace.id)) : null,
        managedWorkspace ? runsOnOrganizationKey(managedWorkspace) : false,
    ])
    const initialFeatures: InitialWorkspaceFeatures = managedWorkspace && features ? { workspaceId: managedWorkspace.id, features, modelsOnOrganizationKey } : null
    // The session this request already verified, so the browser does not read it again before the board.
    const initialSession: InitialSession | null = session.user && session.workspace && session.membership ? { user: session.user, workspace: session.workspace, role: session.membership.role, boxScope: session.membership.box_scope, organizationStaff: session.membership.organization_staff, notificationPrefs: session.membership.notification_prefs } : null
    // The mirrors of the column's preferences, open state and placement, to render it already in place.
    const foremanOpen = parseForemanOpen(cookieStore.get(FOREMAN_OPEN_COOKIE)?.value)
    const foremanPlacement = parseForemanPlacement(cookieStore.get(FOREMAN_PLACEMENT_COOKIE)?.value)
    const workspaceView = parseWorkspaceView(cookieStore.get(WORKSPACE_VIEW_COOKIE)?.value)
    // Started here and left running: the page streams on, and the workspace menu reads them when it opens.
    const menuWorkspace = session.user ? session.workspace : null
    const menuReads: WorkspaceMenuReads = {
        workspaceId: menuWorkspace?.id ?? null,
        vaultSignedOut: menuWorkspace ? vaultSignedOutCount() : Promise.resolve(0),
    }

    return (
        <SessionProvider initial={initialSession} hostScope={hostScope}>
            <WorkspaceBrandProvider initial={brand}>
                <WorkspaceFeaturesProvider initial={initialFeatures}>
                    <FeatureFlagsProvider apps={apps}>
                        <WorkspaceMenuReadsProvider reads={menuReads}>
                            <WorkspaceViewProvider initialView={workspaceView}>
                                <CoworkerLooks>
                                    <BoardChatSplit initialOpen={foremanOpen} initialPlacement={foremanPlacement}>{children}</BoardChatSplit>
                                </CoworkerLooks>
                                <RerunOnly>
                                    <CrispChat tokenId={supportChatToken} hideLauncher position="left" />
                                </RerunOnly>
                                <WorkspaceSwitchLoader />
                                <QuickAskReceiver />
                            </WorkspaceViewProvider>
                        </WorkspaceMenuReadsProvider>
                    </FeatureFlagsProvider>
                </WorkspaceFeaturesProvider>
            </WorkspaceBrandProvider>
        </SessionProvider>
    )
}
