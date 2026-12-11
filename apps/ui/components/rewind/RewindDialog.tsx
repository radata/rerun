'use client'

import { useTranslations } from 'next-intl'

import { useBrand } from '@/components/brand/BrandProvider'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { rewindPalettesFor } from '@/lib/rewind/palettes'
import { useRewindStore } from '@/stores/rewind.store'

import { RewindStory } from './RewindStory'
import { useRewindSharing } from './useRewindSharing'
import type { RewindYear } from './types'

// The story over the whole window, on a phone as on a computer: a viewer, not a form, so it opens
// neither as a sheet nor under the header every dialog shares.
export function RewindDialog() {
    const year = useRewindStore(s => s.year)
    const open = useRewindStore(s => s.open)
    if (!year) return null
    return <RewindDialogContent year={year} open={open} />
}

function RewindDialogContent({ year, open }: { year: RewindYear; open: boolean }) {
    const t = useTranslations('rewind')
    const brand = useBrand()
    const sharing = useRewindSharing(year.year)
    const close = () => {
        if (!sharing.asking) useRewindStore.getState().close()
    }

    return (
        <>
            <Dialog open={open} onOpenChange={next => !next && close()} asSheet={false}>
                <DialogContent
                    aria-describedby={undefined}
                    showCloseButton={false}
                    onEscapeKeyDown={event => event.preventDefault()}
                    className="inset-0 top-0 left-0 block h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 overflow-hidden rounded-none bg-black p-0 ring-0 sm:max-w-none"
                >
                    <DialogTitle className="sr-only">{t('story.label', { year: year.year })}</DialogTitle>
                    {open && <RewindStory year={year} palettes={rewindPalettesFor(brand)} share={sharing.actions} onClose={close} className="pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" />}
                </DialogContent>
            </Dialog>
            <ConfirmDialog
                open={sharing.asking}
                onOpenChange={next => !next && sharing.cancel()}
                title={t('share.publicTitle')}
                description={t('share.publicDescription')}
                confirmLabel={t('share.publicConfirm')}
                confirmVariant="default"
                pending={sharing.publishing}
                onConfirm={event => {
                    event.preventDefault()
                    void sharing.publish()
                }}
            />
        </>
    )
}
