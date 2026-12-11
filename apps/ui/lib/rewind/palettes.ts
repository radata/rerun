import { isWhiteLabel, type Brand } from '@rerun/contracts'

import { brandPalettes, WRAPPED_PALETTES, type RewindPaletteSet } from '@/components/rewind/palettes'

// A workspace an organization runs tells its year in colours born from the organization's own.
export function rewindPalettesFor(brand: Brand): RewindPaletteSet {
    return isWhiteLabel(brand) && brand.color ? brandPalettes(brand.color) : WRAPPED_PALETTES
}
