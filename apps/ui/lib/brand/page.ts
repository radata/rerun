import 'server-only'
import { getServerSession } from '@/supabase/session/getServerSession'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { isWhiteLabel, type Brand } from '@rerun/contracts'
import { cache } from 'react'
import { getBrand } from './server'
import { workspaceBrand } from './workspace'

// The brand a page speaks under. On Rerun's own address, a workspace an organization runs keeps its
// brand: the desktop app opens every workspace there.
export const getPageBrand = cache(async (): Promise<Brand> => {
    const hostBrand = await getBrand()
    if (isWhiteLabel(hostBrand)) return hostBrand
    const { workspace } = await getServerSession()
    return workspace && isManagedWorkspace(workspace) ? workspaceBrand(workspace.id) : hostBrand
})
