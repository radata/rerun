import { mobileApi, type PublishedLink } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'

// The link as it stands now: null once it was unpublished.
export async function fetchPublishedLink(caller: Caller, slug: string): Promise<PublishedLink | null> {
    return (await hub(mobileApi.getPublishedLink, { ...caller, params: { slug } })).file
}

export async function makePublishedLinkPublic(caller: Caller, slug: string): Promise<PublishedLink> {
    return (await hub(mobileApi.makePublishedLinkPublic, { ...caller, params: { slug }, body: { access: 'public' } })).file
}

export async function dismissPublishedAccessRequest(caller: Caller, slug: string): Promise<void> {
    await hub(mobileApi.dismissPublishedAccessRequest, { ...caller, params: { slug } })
}

// Where the thread loads the page live: its host with a one-minute ticket of the person, so a page kept
// for the workspace opens signed in. Null once the link is gone.
export async function openPublishedPage(caller: Caller, slug: string): Promise<string | null> {
    return (await hub(mobileApi.openPublishedPage, { ...caller, params: { slug } })).url
}
