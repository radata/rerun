'use client'

import { useTranslations } from 'next-intl'
import { useState } from 'react'
import { toast } from 'sonner'

import { shareRewindAction, unshareRewindAction } from '@/app/api/_actions/rewind.actions'
import { useRewindStore } from '@/stores/rewind.store'

import type { RewindShareActions } from './slides/ShareSlide'

type Pending = 'copyLink' | 'share'

async function downloadCard(year: number) {
    const res = await fetch('/api/v1/rewind/card?format=story')
    if (!res.ok) throw new Error(`the card answered ${res.status}`)
    const url = URL.createObjectURL(await res.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = `rewind-${year}.png`
    link.click()
    URL.revokeObjectURL(url)
}

// The buttons of the last slide in the app. The link is public, so the first copy or share asks
// first: the page only exists once a member agreed to it.
export function useRewindSharing(year: number) {
    const t = useTranslations('rewind.share')
    const shareUrl = useRewindStore(s => s.shareUrl)
    const [asking, setAsking] = useState<Pending | null>(null)
    const [publishing, setPublishing] = useState(false)

    const passOn = async (url: string, how: Pending) => {
        if (how === 'share' && typeof navigator.share === 'function') {
            await navigator.share({ url, title: t('shareTitle', { year }) }).catch(() => {})
            return
        }
        await navigator.clipboard.writeText(url).then(
            () => toast.success(t('copied')),
            () => toast.error(t('copyFailed')),
        )
    }

    const askOrPass = (how: Pending) => (shareUrl ? passOn(shareUrl, how) : setAsking(how))

    const publish = async () => {
        if (!asking) return
        const how = asking
        setPublishing(true)
        const url = await shareRewindAction().catch(() => null)
        setPublishing(false)
        if (!url) {
            toast.error(t('shareFailed'))
            return
        }
        useRewindStore.getState().setShareUrl(url)
        setAsking(null)
        await passOn(url, how)
    }

    const actions: RewindShareActions = {
        download: () =>
            downloadCard(year).catch(() => {
                toast.error(t('downloadFailed'))
            }),
        copyLink: () => askOrPass('copyLink'),
        share: () => askOrPass('share'),
        stopSharing: shareUrl
            ? async () => {
                  await unshareRewindAction()
                      .then(() => {
                          useRewindStore.getState().setShareUrl(null)
                          toast.success(t('stopped'))
                      })
                      .catch(() => toast.error(t('shareFailed')))
              }
            : undefined,
    }

    return { actions, asking: asking !== null, publishing, publish, cancel: () => setAsking(null) }
}
