'use client'

import { hasChiefOfStaff } from '@rerun/contracts'

import { useBrand } from '@/components/brand/BrandProvider'
import { takeQuickAsk, QUICK_ASK_STORAGE_KEY } from '@/lib/desktop-shell/quick-ask'
import { useForemanStore } from '@/stores/foreman.store'
import { useEffect } from 'react'

// The main window of the desktop app takes what the Quick ask window handed over and asks the Chief
// of Staff in General, like anything asked from outside the column.
// A workspace with no Chief of Staff (an organization's) leaves what was typed where it is.
export function QuickAskReceiver() {
    const chiefOfStaff = hasChiefOfStaff(useBrand())
    useEffect(() => {
        if (!chiefOfStaff) return
        const ask = () => {
            const text = takeQuickAsk()
            if (!text) return
            useForemanStore.getState().askForeman(text)
        }
        ask()
        const onStorage = (event: StorageEvent) => {
            if (event.key === QUICK_ASK_STORAGE_KEY && event.newValue) ask()
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [chiefOfStaff])
    return null
}
