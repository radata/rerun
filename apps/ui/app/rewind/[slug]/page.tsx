import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getTranslations } from 'next-intl/server'

import { readSharedRewind } from '@/app/api/_services/rewind.service'
import { PublicRewind } from '@/components/rewind/PublicRewind'
import { workspaceAppUrl, workspaceBrand } from '@/lib/brand/workspace'

// The public page of a Rewind a member chose to share. It answers not found once it is taken down.
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { slug } = await params
    const shared = await readSharedRewind(slug)
    if (!shared) return { robots: { index: false, follow: false } }

    const [t, brand, origin] = await Promise.all([getTranslations('rewind.publicPage'), workspaceBrand(shared.workspaceId), workspaceAppUrl(shared.workspaceId)])
    const title = t('title', { workspace: shared.year.workspaceName, year: shared.year.year })
    const description = t('description', { hours: shared.year.hoursWorked, runs: shared.year.runs })
    const url = `${origin}/rewind/${slug}`
    const image = `${origin}/og/rewind/${slug}`

    return {
        metadataBase: new URL(origin),
        title: { absolute: title },
        description,
        robots: { index: false, follow: false },
        openGraph: { type: 'website', siteName: brand.name, title, description, url, images: [{ url: image, width: 1200, height: 630 }] },
        twitter: { card: 'summary_large_image', title, description, images: [image] },
    }
}

export default async function PublicRewindPage({ params }: Props) {
    const { slug } = await params
    const shared = await readSharedRewind(slug)
    if (!shared) notFound()
    return <PublicRewind year={shared.year} brand={await workspaceBrand(shared.workspaceId)} />
}
