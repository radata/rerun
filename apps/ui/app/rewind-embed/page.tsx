import type { Metadata } from 'next'

import { EmbeddedRewind } from '@/components/rewind/EmbeddedRewind'

// The Rewind story the mobile app shows in a web view. It holds no data of its own and needs no
// session: the app hands it the year it read.
export const metadata: Metadata = {
    title: 'Rewind',
    robots: { index: false, follow: false },
}

export default function RewindEmbedPage() {
    return <EmbeddedRewind />
}
