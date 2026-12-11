import { formatAmount, templateCategoryLabel } from '@rerun/contracts'
import { describe, expect, it } from 'vitest'

import { englishTranslator } from '@/lib/i18n/english-translator'
import { templateStatusLabel } from './status'

describe('amounts', () => {
    it('writes the amount the way the reader writes it', () => {
        expect(formatAmount(2900, 'usd')).toBe('$29')
        expect(formatAmount(2900, 'usd', 'fr')).toBe('29 $US')
    })
})

describe('template labels', () => {
    it('names a category, an unknown one as Other', () => {
        const t = englishTranslator('templates.categories')
        expect(templateCategoryLabel('real-estate', t)).toBe('Real estate')
        expect(templateCategoryLabel('legal', t)).toBe('Legal & compliance')
        expect(templateCategoryLabel('gardening', t)).toBe('Other')
    })

    it('names a status, and title cases one the catalog does not know', () => {
        const t = englishTranslator('templates.status')
        expect(templateStatusLabel('in_review', t)).toBe('In review')
        expect(templateStatusLabel('published', t)).toBe('Published')
        expect(templateStatusLabel('retired', t)).toBe('Retired')
    })
})
