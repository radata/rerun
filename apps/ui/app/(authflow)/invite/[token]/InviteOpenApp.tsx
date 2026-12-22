'use client'

// After a phone joins a workspace from the invitation e-mail, offer the app instead of leaving the
// person in the phone's browser: the page opens the app's shortcut link for the joined workspace
// (rerun://chat/last?workspace=<id>). What the app does with it is the app's part. When the app does
// not open (not installed), the page stays: install it, or go on in the browser.

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { MobileOs } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'

/** How long the page waits for the app to take over before it offers the other ways. */
const APP_WAIT_MS = 1500

export function InviteOpenApp({
    workspaceId,
    workspaceName,
    os,
    storeUrl,
    webUrl,
}: {
    workspaceId: number
    workspaceName: string | null
    os: MobileOs
    storeUrl: string
    webUrl: string
}) {
    const t = useTranslations('auth.invite.openApp')
    const appUrl = `rerun://chat/last?workspace=${workspaceId}`
    const [waited, setWaited] = useState(false)

    useEffect(() => {
        window.location.href = appUrl
        // The app took over when the page went to the background; only a page still in view offers more.
        const timer = window.setTimeout(() => setWaited(true), APP_WAIT_MS)
        const hidden = () => document.visibilityState === 'hidden' && window.clearTimeout(timer)
        document.addEventListener('visibilitychange', hidden)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener('visibilitychange', hidden)
        }
    }, [appUrl])

    return (
        <Card className="space-y-4 p-8">
            <div className="space-y-2">
                <h1 className="text-xl font-semibold tracking-tight">{workspaceName ? t('title', { workspace: workspaceName }) : t('titleUnnamed')}</h1>
                <p className="text-sm text-muted-foreground">{waited ? t('notOpened') : t('opening')}</p>
            </div>
            <div className="space-y-2">
                <Button className="w-full" onClick={() => (window.location.href = appUrl)}>
                    {t('open')}
                </Button>
                {waited && (
                    <>
                        <Button className="w-full" variant="outline" onClick={() => (window.location.href = storeUrl)}>
                            {os === 'ios' ? t('installIos') : t('installAndroid')}
                        </Button>
                        <Button className="w-full" variant="ghost" onClick={() => (window.location.href = webUrl)}>
                            {t('browser')}
                        </Button>
                    </>
                )}
            </div>
        </Card>
    )
}
