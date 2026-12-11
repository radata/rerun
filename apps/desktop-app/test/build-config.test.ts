import { describe, expect, it } from 'vitest'
import { buildDefines, buildSettings, desktopIdentity, updateFeedOf } from '../build-config'
import { CHANNEL_IDENTITIES } from '../src/shared/channels'

describe('who a build is', () => {
    it('is one of Rerun’s three apps, by its channel, when nothing names another', () => {
        expect(desktopIdentity('stable', {})).toEqual(CHANNEL_IDENTITIES.stable)
        expect(desktopIdentity('staging', {})).toEqual({ appId: 'build.rerun.desktop.staging', productName: 'Rerun Staging', executableName: 'rerun-staging', iconDir: 'resources/icons/staging' })
    })

    it('is an organization’s own app when its build names it, piece by piece', () => {
        const env = { RERUN_DESKTOP_PRODUCT_NAME: 'Nordlys', RERUN_DESKTOP_APP_ID: 'no.nordlys.desktop', RERUN_DESKTOP_EXECUTABLE: 'nordlys', RERUN_DESKTOP_ICONS: 'brands/nordlys' }
        expect(desktopIdentity('stable', env)).toEqual({ appId: 'no.nordlys.desktop', productName: 'Nordlys', executableName: 'nordlys', iconDir: 'brands/nordlys' })
        expect(desktopIdentity('stable', { RERUN_DESKTOP_PRODUCT_NAME: 'Nordlys' })).toEqual({ ...CHANNEL_IDENTITIES.stable, productName: 'Nordlys' })
    })

    it('keeps the channel’s for a name left blank', () => {
        expect(desktopIdentity('stable', { RERUN_DESKTOP_PRODUCT_NAME: '  ' }).productName).toBe('Rerun')
    })

    it('bakes the name into the app', () => {
        const previous = { ...process.env }
        try {
            process.env.RERUN_DESKTOP_CHANNEL = 'stable'
            process.env.RERUN_DESKTOP_PRODUCT_NAME = 'Nordlys'
            delete process.env.RERUN_DESKTOP_UPDATE_URL
            expect(buildSettings().identity.productName).toBe('Nordlys')
            expect(buildDefines().__RERUN_PRODUCT_NAME__).toBe('"Nordlys"')
            expect(buildDefines().__RERUN_UPDATES__).toBe('false')
        } finally {
            process.env = previous
        }
    })

    it('updates from Rerun’s feed only when it is Rerun’s app, or from the one its build names', () => {
        const nordlys = desktopIdentity('stable', { RERUN_DESKTOP_PRODUCT_NAME: 'Nordlys', RERUN_DESKTOP_APP_ID: 'no.nordlys.desktop' })
        expect(updateFeedOf('stable', CHANNEL_IDENTITIES.stable, {})).toBe('https://downloads.rerun.build/desktop/stable')
        expect(updateFeedOf('stable', nordlys, {})).toBeNull()
        expect(updateFeedOf('stable', nordlys, { RERUN_DESKTOP_UPDATE_URL: 'https://downloads.nordlys.example/desktop' })).toBe('https://downloads.nordlys.example/desktop')
    })
})
