'use client'

import { useBrand } from '@/components/brand/BrandProvider'
import { appIconUrl } from '@/lib/brand/icons'
import { cn } from '@/lib/utils'

// Every template is signed by the team behind the app, drawn with the app's own icon: the brand's
// under an organization.
export function TemplateCreatorAvatar({ size, className }: { size: number; className?: string }) {
    const brand = useBrand()
    return (
        <span className={cn('inline-flex shrink-0 overflow-hidden rounded-full bg-white ring-1 ring-border', className)} style={{ width: size, height: size }}>
            <img src={appIconUrl(brand)} alt="" className="size-full object-cover" />
        </span>
    )
}
