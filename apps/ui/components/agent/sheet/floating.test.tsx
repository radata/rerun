import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { TopVeil } from './floating'

describe('TopVeil', () => {
    it.each([{ tall: true }, { tall: false }])('fades with its mask alone, since Chromium does not mask a backdrop-filter (tall: $tall)', ({ tall }) => {
        const markup = renderToStaticMarkup(<TopVeil tall={tall} />)

        expect(markup).toContain('mask-image')
        expect(markup).not.toMatch(/backdrop-(blur|filter)/)
    })
})
