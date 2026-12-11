'use client'

import { PortraitFace, initialsOf, type PortraitArt } from '@rerun/ui/inbox'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { FileDropzone } from '@/components/ui/file-dropzone'
import { Input } from '@/components/ui/input'
import { ImagesIcon, PlusIcon, Trash2Icon } from '@/lib/icons'
import { cn } from '@/lib/utils'

import { BRAND_ICON_ACCEPT } from './input'
import { Section } from './parts'

// An image of Rerun's base library or one the agency uploaded: both can be renamed and removed.
export type CoworkerImage = PortraitArt & { id: string; name: string }

type CoworkerImagesProps = {
    images: CoworkerImage[]
    disabled?: boolean
    // Why the last files dropped were not added.
    problem?: string | null
    onAdd: (files: File[]) => void
    onRename: (id: string, name: string) => void
    onRemove: (id: string) => void
}

// The images an organization offers its clients' coworkers.
export function CoworkerImages(props: CoworkerImagesProps) {
    return <Library {...props} />
}

function AddButton({ disabled, onAdd }: Pick<CoworkerImagesProps, 'disabled' | 'onAdd'>) {
    const t = useTranslations('organization.brand.images')
    return (
        <FileDropzone onFiles={onAdd} accept={BRAND_ICON_ACCEPT} multiple disabled={disabled} overlayLabel="">
            {({ inputId }) => (
                <Button asChild variant="outline" size="sm" disabled={disabled}>
                    <label htmlFor={inputId} className={cn(!disabled && 'cursor-pointer')}>
                        <PlusIcon />
                        {t('add')}
                    </label>
                </Button>
            )}
        </FileDropzone>
    )
}

function EmptyDrop({ disabled, onAdd, className }: Pick<CoworkerImagesProps, 'disabled' | 'onAdd'> & { className?: string }) {
    const t = useTranslations('organization.brand.images')
    return (
        <FileDropzone onFiles={onAdd} accept={BRAND_ICON_ACCEPT} multiple disabled={disabled} overlayLabel={t('drop')}>
            {({ inputId, dragOver }) => (
                <label
                    htmlFor={inputId}
                    className={cn(
                        'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground transition-colors',
                        dragOver && 'border-brand bg-brand/5 text-foreground',
                        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-muted/50',
                        className,
                    )}
                >
                    <ImagesIcon className="size-5" />
                    <span className="font-medium text-foreground">{t('emptyTitle')}</span>
                    <span className="max-w-64">{t('emptyHint')}</span>
                </label>
            )}
        </FileDropzone>
    )
}

function RemoveButton({ name, disabled, onClick, className }: { name: string; disabled?: boolean; onClick: () => void; className?: string }) {
    const t = useTranslations('organization.brand.images')
    return (
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t('remove', { name })} disabled={disabled} onClick={onClick} className={cn('shrink-0 text-muted-foreground', className)}>
            <Trash2Icon />
        </Button>
    )
}

function NameInput({ image, disabled, onRename, className }: { image: CoworkerImage; disabled?: boolean; onRename: CoworkerImagesProps['onRename']; className?: string }) {
    const t = useTranslations('organization.brand.images')
    return <Input aria-label={t('name')} placeholder={t('namePlaceholder')} value={image.name} disabled={disabled} maxLength={40} onChange={event => onRename(image.id, event.target.value)} className={className} />
}

// Tiles the size of what a client will pick from, with their name under each.
function Library({ images, disabled, problem, onAdd, onRename, onRemove }: CoworkerImagesProps) {
    const t = useTranslations('organization.brand.images')
    return (
        <Section title={t('title')} meta={images.length || undefined} actions={images.length > 0 && <AddButton disabled={disabled} onAdd={onAdd} />}>
            <p className="pt-3 text-sm text-muted-foreground">{t('hint')}</p>
            {problem && <p className="pt-2 text-sm text-destructive">{problem}</p>}
            {images.length === 0 ? (
                <EmptyDrop disabled={disabled} onAdd={onAdd} className="mt-4" />
            ) : (
                <FileDropzone onFiles={onAdd} accept={BRAND_ICON_ACCEPT} multiple disabled={disabled} overlayLabel={t('drop')} className="mt-4 rounded-xl">
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-x-3 gap-y-4">
                        {images.map(image => (
                            <li key={image.id} className="group relative flex min-w-0 flex-col gap-1.5">
                                <span className="relative block aspect-square w-full overflow-hidden rounded-xl text-3xl ring-1 ring-foreground/10">
                                    <PortraitFace imageUrl={image.imageUrl} initials={initialsOf(image.name, 64)} />
                                </span>
                                <RemoveButton name={image.name} disabled={disabled} onClick={() => onRemove(image.id)} className="absolute end-1.5 top-1.5 bg-background/80 backdrop-blur-sm transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100" />
                                <NameInput image={image} disabled={disabled} onRename={onRename} className="h-7 border-transparent bg-transparent px-1.5 text-xs shadow-none hover:border-border focus-visible:border-ring" />
                            </li>
                        ))}
                    </ul>
                </FileDropzone>
            )}
        </Section>
    )
}
