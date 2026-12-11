'use client'

import { hasChiefOfStaff } from '@rerun/contracts'

import { useBrand } from '@/components/brand/BrandProvider'
import { selectForemanVisible, useForemanStore } from '@/stores/foreman.store'

// The store knows whether the workspace's machine has a Chief of Staff, the brand whether the workspace
// has one at all: an organization's has none. The brand is known from the first paint, so the column
// and the orb never flash in before the machine was asked.
export function useForemanVisible(): boolean {
    const chiefOfStaff = hasChiefOfStaff(useBrand())
    const visible = useForemanStore(selectForemanVisible)
    return chiefOfStaff && visible
}
