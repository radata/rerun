'use client'

import { useRouter } from 'next/navigation'

import { loadOrganizationBrandAction, updateOrganizationBrandAction, uploadOrganizationCoworkerImageAction } from '@/ee/actions/organization.actions'
import type { OrganizationBrandSettings } from '@/ee/services/organization-settings.service'

import { BrandView, type CoworkerImagesDraft } from './BrandView'
import { useConsole, useWriteBlock } from './ConsoleProvider'
import type { BrandFields } from './types'
import { useConsoleChange } from './useConsoleChange'
import { useConsoleData } from './useConsoleData'

// The pictures of a save, each hosted in its own call before the save names them by their address.
type HostedImages = { library: { id: string; name: string; url?: string }[] }

async function hostImage(file: File) {
    const form = new FormData()
    form.append('folder', 'library')
    form.append('image', file)
    return uploadOrganizationCoworkerImageAction(form)
}

async function hostImages({ library }: CoworkerImagesDraft) {
    const hosted: HostedImages = { library: [] }
    for (const { id, name, file } of library) {
        if (!file) {
            hosted.library.push({ id, name })
            continue
        }
        const result = await hostImage(file)
        if (!result.ok) return result
        hosted.library.push({ id, name, url: result.url })
    }
    return { ok: true as const, ...hosted }
}

function formOf(fields: BrandFields, icon: File | null, images: HostedImages | null): FormData {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.append(key, value)
    if (icon) form.append('icon', icon)
    if (images) form.append('coworkerImages', JSON.stringify(images.library))
    return form
}

export function BrandScreen({ initial }: { initial: OrganizationBrandSettings }) {
    const router = useRouter()
    const { brand } = useConsole()
    const block = useWriteBlock('owner')
    const { data, reload } = useConsoleData(initial, loadOrganizationBrandAction)
    const { submit } = useConsoleChange(reload)

    return (
        <BrandView
            {...data}
            brand={brand}
            block={block}
            onSave={async (fields, icon, images) => {
                const result = await submit(async () => {
                    const hosted = images && (await hostImages(images))
                    if (hosted && !hosted.ok) return hosted
                    return updateOrganizationBrandAction(formOf(fields, icon, hosted))
                })
                // The console wears the brand too.
                if (result.ok) router.refresh()
                return result
            }}
        />
    )
}
