import type { Me } from '@rerun/contracts'
import { DEFAULT_BRAND_NAME } from '@rerun/i18n'

import { useAuth } from '@/auth/AuthProvider'

// What the app calls the product in the open workspace: the organization's name where one runs it. A hub
// older than the field, or an account not read yet, says nothing: Rerun.
export function useBrandName(): string {
    return useWorkspaceBrand()?.name ?? DEFAULT_BRAND_NAME
}

// Whether an organization runs the open workspace: Rerun's own offers and addresses are not for its people.
export function useUnderBrand(): boolean {
    return useWorkspaceBrand() !== null
}

// The organization that runs the open workspace, or null under Rerun's own.
function useWorkspaceBrand(): NonNullable<Me['workspace']['brand']> | null {
    return useAuth().me?.workspace.brand ?? null
}

const RERUN_LEGAL = { privacy: 'https://rerun.build/privacy', terms: 'https://rerun.build/terms' } as const

// A legal page of the open workspace: the organization's own, none when it has not set it, Rerun's otherwise.
export function useLegalUrl(page: keyof typeof RERUN_LEGAL): string | null {
    const brand = useWorkspaceBrand()
    if (!brand) return RERUN_LEGAL[page]
    return page === 'privacy' ? brand.privacyUrl : brand.termsUrl
}
