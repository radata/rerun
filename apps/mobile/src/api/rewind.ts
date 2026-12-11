import { hubPath, mobileApi, mobilePages, type RewindView } from '@rerun/contracts'
import { Directory, File, Paths } from 'expo-file-system'

import { hub } from '@/api/client'
import { fileHeaders } from '@/api/files'
import { environment } from '@/config/environment'

type Caller = { accessToken: string; workspaceId: number }

export async function fetchRewind(caller: Caller): Promise<RewindView> {
    return hub(mobileApi.getRewind, caller)
}

export async function shareRewind(caller: Caller): Promise<string> {
    return (await hub(mobileApi.shareRewind, caller)).shareUrl
}

export async function unshareRewind(caller: Caller): Promise<void> {
    await hub(mobileApi.unshareRewind, caller)
}

// The share card as a picture in the cache, ready for the share sheet.
export async function downloadRewindCard(caller: Caller, year: number): Promise<string> {
    const folder = new Directory(Paths.cache, 'rewind', String(Date.now()))
    folder.create({ intermediates: true })
    const url = `${environment.apiUrl}${hubPath(mobileApi.getRewindCard, {}, { format: 'story' })}`
    const file = await File.downloadFileAsync(url, new File(folder, `rewind-${year}.png`), { headers: fileHeaders(caller), idempotent: true })
    return file.uri
}

export const rewindStoryUrl = () => `${environment.apiUrl}${hubPath(mobilePages.rewindStory, {})}`
