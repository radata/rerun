import type { Me } from '@rerun/contracts'

const mockOpenURL = jest.fn()
let mockCustomServer = false
jest.mock('react-native', () => ({ Alert: { alert: jest.fn() }, Linking: { openURL: (url: string) => mockOpenURL(url) }, TurboModuleRegistry: { get: () => null } }))
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }))
jest.mock('@/api/account', () => ({ deleteAccount: jest.fn(), fetchDeletionBlockers: jest.fn() }))
jest.mock('@/api/client', () => ({ ApiError: class extends Error {} }))
jest.mock('@/i18n/translator', () => ({ translatorFor: () => (key: string) => key }))
jest.mock('@/config/custom-server', () => ({ switchServer: jest.fn() }))
jest.mock('@/config/environment', () => ({
    webHost: 'app.rerun.build',
    get onCustomServer() {
        return mockCustomServer
    },
}))

const { supportAction } = require('./account-actions') as typeof import('./account-actions')

const meUnder = (brand: Me['workspace']['brand']) => ({ user: { email: 'ada@example.com' }, workspace: { brand } }) as unknown as Me
const NORDLYS = { name: 'Nordlys', supportEmail: 'help@nordlys.example', privacyUrl: null, termsUrl: null }

beforeEach(() => {
    mockOpenURL.mockReset()
    mockCustomServer = false
})

describe('where the people of a workspace ask for help', () => {
    it('is the organization’s address under its brand, never Rerun’s chat', () => {
        supportAction(meUnder(NORDLYS))?.()
        expect(mockOpenURL).toHaveBeenCalledWith('mailto:help@nordlys.example')
    })

    it('is nowhere under a brand that set no address', () => {
        expect(supportAction(meUnder({ ...NORDLYS, supportEmail: null }))).toBeNull()
    })

    it('is Rerun’s chat elsewhere, and nothing on a server of one’s own', () => {
        expect(supportAction(meUnder(undefined))).toEqual(expect.any(Function))
        mockCustomServer = true
        expect(supportAction(meUnder(undefined))).toBeNull()
        expect(supportAction(meUnder(NORDLYS))).toEqual(expect.any(Function))
    })
})
