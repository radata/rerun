'use client'

import * as React from 'react'
import type { TemplateBrief } from '@/lib/templates/describe'
import type { TemplateImageFolder } from '@/lib/templates/images'
import type { AltTextResult, ContentPrefillResult, FaqPrefillResult, MetaPrefillResult, UploadResult } from '@/lib/templates/authoring'

// The server actions the editorial sections call, injected by the admin editor that mounts them.
export type TemplateAuthoringActions = {
    uploadImage: (formData: FormData, folder: TemplateImageFolder) => Promise<UploadResult>
    prefillContent: (brief: TemplateBrief) => Promise<ContentPrefillResult>
    prefillMeta: (brief: TemplateBrief) => Promise<MetaPrefillResult>
    prefillFaq: (input: { brief: TemplateBrief; longDescription: string }) => Promise<FaqPrefillResult>
    prefillAltText: (input: { brief: TemplateBrief; imageUrl: string; isCover: boolean }) => Promise<AltTextResult>
}

type TemplateAuthoringContext = { actions: TemplateAuthoringActions }

const Context = React.createContext<TemplateAuthoringContext | null>(null)

export function TemplateAuthoringProvider({ actions, children }: { actions: TemplateAuthoringActions; children: React.ReactNode }) {
    const value = React.useMemo(() => ({ actions }), [actions])
    return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useTemplateAuthoring(): TemplateAuthoringContext {
    const context = React.useContext(Context)
    if (!context) throw new Error('Template authoring sections must be mounted inside a TemplateAuthoringProvider')
    return context
}
