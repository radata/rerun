import { trimBaseUrl } from './base-url.js'
import { OPENAI_DEFAULT_BASE_URL } from './connection.js'
import { urlHost } from './url-host.js'

const REGION_CHECK_TIMEOUT_MS = 5000

// A regional OpenAI host (eu.api.openai.com…) lists models to any valid key, and refuses only the
// model calls of a project without that region's data residency, so the key would be saved and fail
// every run. The file listing is the free read that host does refuse up front, with this sentence.
// Matched on the sentence, not the status: a restricted key without Files: Read gets a 401 too.
const OPENAI_NOT_REGIONAL = 'only accessible by projects with geography restrictions'

// Asked by the hub when a key is added and by the engine when an existing connection's host changes,
// since only the engine still holds the key then. An outage or a timeout lets the key through.
// `fetchImpl`: the hub's guarded fetch, which refuses a private address or a redirect to one.
export async function openaiRegionProblem(baseUrl: string, key: string | undefined, fetchImpl: typeof fetch = fetch): Promise<{ host: string } | null> {
    const base = trimBaseUrl(baseUrl)
    if (!base || !key || base === OPENAI_DEFAULT_BASE_URL) return null
    try {
        const res = await fetchImpl(`${base}/files?limit=1`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(REGION_CHECK_TIMEOUT_MS) })
        if (res.status === 401 && (await res.text()).includes(OPENAI_NOT_REGIONAL)) return { host: urlHost(base) ?? base }
    } catch {
        return null
    }
    return null
}
