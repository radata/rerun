'use client'

import { clearSearchParams } from '@/lib/clear-search-params'
import { templateLinkStepOf } from '@/lib/deep-links/template-link'
import { useForemanStore } from '@/stores/foreman.store'
import { useOnboardingStore } from '@/stores/onboarding.store'
import { useTemplateFlowStore } from '@/stores/template-flow.store'
import { useSession } from '@/supabase/session/SessionProvider'
import { useSearchParams } from 'next/navigation'
import { useEffect, useRef } from 'react'

function clearTemplateParam() {
    clearSearchParams('template')
}

export function useTemplateLinks() {
    const searchParams = useSearchParams()
    const { user, workspace } = useSession()
    const foremanFunnel = useForemanStore(state => state.funnel)
    const foremanWaitlisted = useForemanStore(state => state.waitlisted)

    // A template share link `?template=<slug>` skips the whole recruiting wizard and puts its page
    // alone on screen. The slug goes into the store BEFORE the param is cleared: it tells the board
    // an install flow holds the screen, and the slightest gap is enough for the library to open on
    // top. The ref guards the effect against a remount.
    //
    // Until the visitor has an account, the auth wall is alone on screen: the slug is kept aside
    // (persisted, since the return from Google loses the query string) and the effect replays by
    // itself once the session is real.
    const templateLinkStarted = useRef(false)
    useEffect(() => {
        const slug = searchParams.get('template') ?? useOnboardingStore.getState().pendingTemplateLink
        if (!slug || templateLinkStarted.current || !workspace || !user) return
        const step = templateLinkStepOf(workspace, { waitlisted: foremanWaitlisted, funnel: foremanFunnel })
        if (step === 'park') {
            useOnboardingStore.getState().setPendingTemplateLink(slug)
            clearTemplateParam()
            return
        }
        if (step === 'wait') return
        templateLinkStarted.current = true
        useOnboardingStore.getState().clearPendingTemplateLink()
        useTemplateFlowStore.getState().openLink(slug)
        clearTemplateParam()
    }, [searchParams, user, workspace, foremanFunnel, foremanWaitlisted])

    // Once the link is consumed the param must carry nothing, or a refresh asks for the import again.
    // One clean is not enough: the router commit of a server action can land after it and restore
    // the original URL, so it is cleaned again each time the param comes back.
    useEffect(() => {
        if (!templateLinkStarted.current || !searchParams.get('template')) return
        clearTemplateParam()
    }, [searchParams])
}
