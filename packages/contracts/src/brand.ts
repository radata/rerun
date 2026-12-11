import type { BrandTheme } from './theme-variables.js'

// What the product calls itself in front of a reader: Rerun, or the organization that resells it.
// `organizationId` is what tells them apart: null is Rerun's own brand, with its own pages and offers.
export type Brand = {
    organizationId: string | null
    name: string
    // A square image with its own background. Null draws Rerun's mark.
    iconUrl: string | null
    // Null is the neutral palette for an organization, Rerun's indigo for Rerun.
    color: string | null
    supportEmail: string | null
    // The domain of its own its emails leave from, once Resend verified it.
    emailDomain: string | null
    // Where its people open the app, without a trailing slash. Null is Rerun's own address.
    appUrl: string | null
    // `billing` is where its clients pay it: served with the brand to anyone, shown to the admins of a workspace it runs.
    links: { docs: string | null; terms: string | null; privacy: string | null; billing: string | null }
    // The organization's full theme, when it set one: served as a stylesheet of its own.
    theme: BrandTheme | null
}

export const RERUN_BRAND: Brand = {
    organizationId: null,
    name: 'Rerun',
    iconUrl: null,
    color: null,
    supportEmail: null,
    emailDomain: null,
    appUrl: null,
    links: { docs: null, terms: null, privacy: null, billing: null },
    theme: null,
}

// Rerun's own pages, community, offers and programs show on Rerun's brand only.
export function isWhiteLabel(brand: Brand): boolean {
    return brand.organizationId !== null
}

// The Chief of Staff is Rerun's own: an organization that wants such an assistant makes it a coworker.
export function hasChiefOfStaff(brand: Brand): boolean {
    return !isWhiteLabel(brand)
}

// On <html>, for what runs before React: the page belongs to an organization, not to Rerun.
export const WHITE_LABEL_ATTRIBUTE = 'data-white-label'

// The domain of the example addresses shown in an empty email field.
export function exampleEmailDomain(brand: Brand): string {
    return isWhiteLabel(brand) ? 'company.com' : 'rerun.build'
}
