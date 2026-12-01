import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import englishCommon from '@rerun/i18n/messages/en/common.json'

vi.mock('@rerun/i18n/messages/nl/common.json', () => ({ default: { crash: { title: 'Vertaalde titel' } } }))
vi.unmock('next-intl')

import GlobalError from './global-error'

afterEach(() => vi.unstubAllGlobals())

describe('global error translations', () => {
    it('uses English for untranslated messages inside a partial Dutch group', () => {
        vi.stubGlobal('document', { documentElement: { className: 'h-full', lang: 'nl' } })
        const html = renderToStaticMarkup(createElement(GlobalError))
        expect(html).toContain('lang="nl"')
        expect(html).toContain('Vertaalde titel')
        expect(html).toContain(englishCommon.crash.body)
        expect(html).toContain(englishCommon.crash.reload)
    })
})
