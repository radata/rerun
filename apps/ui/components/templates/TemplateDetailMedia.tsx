'use client'

import { Icon } from '@/components/ui/icon'
import { TemplateBoardPreview } from '@rerun/ui/iso-grid'
import { Badge } from '@rerun/ui/primitives'
import { templateStatusLabel, templateStatusTone } from '@/lib/templates/status'
import type { LibraryTemplate } from '@/lib/templates/library'
import { LayersIcon } from '@/lib/icons'
import { useTranslations } from 'next-intl'

export function TemplateDetailMedia({ template, showStatus }: { template: LibraryTemplate; showStatus: boolean }) {
    const tStatus = useTranslations('templates.status')
    return (
        // shrink-0: the banner holds only by its ratio. Without it, a flex ancestor stretches it over the
        // whole panel height and pushes the title, the price and the agents below the fold.
        <div className="relative flex aspect-video shrink-0 items-center justify-center overflow-hidden border-b bg-muted/40">
            {template.agents.length > 0 ? (
                <TemplateBoardPreview agents={template.agents} connectors={template.connectors} className="size-full" />
            ) : (
                <Icon icon={LayersIcon} size="lg" className="opacity-40" />
            )}
            {showStatus && template.status !== 'published' && (
                <span className="absolute start-3 top-3 z-10 flex rounded-full sm:start-12 bg-background/70 backdrop-blur">
                    <Badge size="xs" tone={templateStatusTone(template.status)} glow={false} className="font-medium">
                        {templateStatusLabel(template.status, tStatus)}
                    </Badge>
                </span>
            )}
        </div>
    )
}
