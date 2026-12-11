'use server'

import { getLocale } from 'next-intl/server'

import type { Database } from '@/app/api/database.types'
import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { changelogCursorOf, emptyFeed, isChangelogFeedSide, readChangelogFeed, type ChangelogFeed, type ChangelogFeedSide } from '@/lib/changelog/feed.server'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { getSessionIdentity } from '@/supabase/session/getServerSession'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

// The app's feed: what Rerun ships, for Rerun's own customers. A workspace an organization runs has
// none, and an account still in onboarding waits for it.
export async function listChangelogAction(): Promise<ChangelogFeed> {
    const { supabase, userId, workspace } = await requireWorkspaceContext()
    if (isManagedWorkspace(workspace) || !workspace.onboarded_at) return emptyFeed('app')
    return readChangelogFeed(supabase, userId, 'app', await getLocale())
}

// The cursor never moves back: two tabs, or an action that comes back late, must not reopen what
// has already been read. It is the person's, not a workspace's: the team of an organization reads its
// feed in the console, where there is no workspace open. One cursor per feed.
export async function markChangelogSeenAction(seenAt: string, side: ChangelogFeedSide): Promise<void> {
    if (!isChangelogFeedSide(side)) return
    const identity = await getSessionIdentity()
    if (!identity || identity.is_anonymous) return
    const cursor = changelogCursorOf(side)
    const supabase = createServiceRoleClient()
    const { data: me } = await selectMaybeSingle(supabase, 'users', ['changelog_seen_at', 'organization_changelog_seen_at'] as const, { id: identity.id })
    if (!me) return
    if (Date.parse(seenAt) <= Date.parse(me[cursor])) return

    await supabase.from('users').update<Database['public']['Tables']['users']['Update']>({ [cursor]: seenAt }).eq('id', identity.id)
}
