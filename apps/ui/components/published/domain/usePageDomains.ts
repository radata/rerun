'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { addPageDomainAction, changePageDomainPageAction, checkPageDomainAction, listPageDomainsAction, removePageDomainAction, type PageDomains } from '@/app/api/_actions/publish.actions'
import type { ActionResult } from '@/app/api/_actions/space.actions'
import { useErrorText } from '@/hooks/useErrorText'

// The domains of the workspace's pages, read again after every change and when the tab comes back: the
// hourly check may have put one online meanwhile.
export function usePageDomains() {
    const errorText = useErrorText()
    const [state, setState] = useState<PageDomains | null>(null)
    const [checkingId, setCheckingId] = useState<string | null>(null)

    const reload = useCallback(
        () =>
            listPageDomainsAction().then(result => {
                if (result.ok) setState({ available: result.available, blocked: result.blocked, domains: result.domains })
            }),
        []
    )

    useEffect(() => {
        let cancelled = false
        const read = () =>
            listPageDomainsAction().then(result => {
                if (!cancelled && result.ok) setState({ available: result.available, blocked: result.blocked, domains: result.domains })
            })
        void read()
        const onVisible = () => document.visibilityState === 'visible' && void read()
        document.addEventListener('visibilitychange', onVisible)
        return () => {
            cancelled = true
            document.removeEventListener('visibilitychange', onVisible)
        }
    }, [])

    const run = useCallback(
        async (change: () => Promise<ActionResult>): Promise<boolean> => {
            const result = await change()
            if (!result.ok) toast.error(errorText(result))
            await reload()
            return result.ok
        },
        [errorText, reload]
    )

    const check = useCallback(
        async (id: string) => {
            setCheckingId(id)
            await run(() => checkPageDomainAction(id))
            setCheckingId(null)
        },
        [run]
    )

    return {
        available: state?.available ?? false,
        blocked: state?.blocked ?? null,
        domains: state?.domains ?? [],
        checkingId,
        reload,
        add: (hostname: string, slug: string) => run(() => addPageDomainAction(hostname, slug)),
        check,
        remove: (id: string) => run(() => removePageDomainAction(id)),
        changePage: (id: string, slug: string) => run(() => changePageDomainPageAction(id, slug)),
    }
}
