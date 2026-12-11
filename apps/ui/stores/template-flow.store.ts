import { create } from 'zustand'
import type { LibraryTemplate } from '@/lib/templates/library'

// The install flow that takes over the screen: the sheet of a shared link (`?template=<slug>`). It
// lives in a store rather than in HomeContent because the board must know that it holds the screen,
// otherwise it opens its library on top.
//
// Not persisted: what must survive a round trip to Google or Stripe is parked in onboarding.store,
// not here.
type TemplateFlowState = {
    // Set as soon as the param is read, before the template fetch: otherwise the library's auto-open
    // slips into the time of the request.
    linkSlug: string | null
    linkTemplate: LibraryTemplate | null
    openLink: (slug: string) => void
    resolveLink: (template: LibraryTemplate) => void
    closeLink: () => void
}

export const useTemplateFlowStore = create<TemplateFlowState>()(set => ({
    linkSlug: null,
    linkTemplate: null,
    // A template already resolved for this slug is kept: the onboarding flow preloads it during the
    // survey, and throwing it away here would send the sheet back to its skeleton.
    openLink: slug => set(state => ({ linkSlug: slug, linkTemplate: state.linkTemplate?.slug === slug ? state.linkTemplate : null })),
    resolveLink: template => set({ linkTemplate: template }),
    closeLink: () => set({ linkSlug: null, linkTemplate: null }),
}))

// The install flow is on screen, or on its way: nothing else must open, and whatever already is
// closes. The sheet always wins, it is the only one carrying an explicit intent.
export function isTemplateFlowBusy(state: Pick<TemplateFlowState, 'linkSlug'>): boolean {
    return !!state.linkSlug
}
