import {
    AZURE_DEPLOYMENT_MISSING,
    AZURE_DEPLOYMENTS_UNLISTED,
    AZURE_KEY_REFUSED,
    AZURE_PROBE_REFUSED,
    AZURE_RESOURCE_TAKEN,
    CONNECTION_TOKEN_KEY,
    azureFoundryHost,
    isSameAzureResource,
    trimBaseUrl,
    type AzureConfig,
    type AzureDeployment,
    type CreateConnectionInput,
    type UpdateConnectionInput,
} from '@rerun/contracts'
import { badRequest } from '../lib/errors.js'
import { refusalMessageOf } from '../lib/refusal-body.js'
import { listConnections } from './registry.js'
import type { LoadedConnection } from './types.js'

// A deployment typed by hand says nothing of the model behind it: the engine asks each one, once, with the smallest request each format takes. Measured on a Foundry
// resource (17/12/2026): Anthropic's route answers a Claude deployment, `400 unknown_model` for an OpenAI
// one and `404 api_not_supported` for the others; chat completions answers every other deployment with
// the model it runs (`gpt-5.4-mini-2026-03-17`, `grok-4.6`) and its limits in `x-ratelimit-limit-*`. A
// deployment that does not exist is `404 DeploymentNotFound` on both.

const PROBE_TIMEOUT_MS = 30_000

type Answer = { status: number; text: string; headers: Headers }

async function post(url: string, headers: Record<string, string>, body: unknown, fetcher: typeof fetch): Promise<Answer> {
    const response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'error' })
    return { status: response.status, text: await response.text(), headers: response.headers }
}

const answered = (answer: Answer) => answer.status >= 200 && answer.status < 300

const isMissing = (answer: Answer) => answer.status === 404 && /DeploymentNotFound/.test(answer.text)

function refused(answer: Answer, deployment: string): Error | null {
    if (answer.status === 401 || answer.status === 403) return badRequest(`${AZURE_KEY_REFUSED}: ${refusalMessageOf(answer.text)}`)
    if (isMissing(answer)) return badRequest(`${AZURE_DEPLOYMENT_MISSING} \`${deployment}\``)
    return null
}

function limitsOf(headers: Headers): Pick<AzureDeployment, 'requestsPerMinute' | 'tokensPerMinute'> {
    const read = (name: string) => {
        const value = Number.parseInt(headers.get(name) ?? '', 10)
        return Number.isFinite(value) && value >= 0 ? value : undefined
    }
    const requestsPerMinute = read('x-ratelimit-limit-requests')
    const tokensPerMinute = read('x-ratelimit-limit-tokens')
    return { ...(requestsPerMinute !== undefined ? { requestsPerMinute } : {}), ...(tokensPerMinute !== undefined ? { tokensPerMinute } : {}) }
}

// `gpt-5.4-mini-2026-03-17` is the model `gpt-5.4-mini` in a dated version.
const withoutVersion = (model: string) => model.replace(/-\d{4}-\d{2}-\d{2}$/, '')

const isOpenAiModel = (model: string) => /^(?:gpt-|o\d)/i.test(model)

// The Anthropic route's answers that only mean "not a Claude deployment". Anything else (a rate limit,
// an outage, "Data retention required") says nothing of the format, and recording a guess would hold
// the deployment to it for good.
// A `model-router` deployment with no Claude behind it answers "The Messages API requires a model router
// deployment that includes Anthropic models": no Claude, so on to chat completions, where the router
// answers with one of its OpenAI models (measured 22/12/2026).
const routerWithoutClaude = (answer: Answer) => answer.status >= 400 && answer.status < 500 && /model router deployment that includes Anthropic models/i.test(answer.text)
// The route can also answer a bare `404 {"detail":"Not Found"}` (the same resource, a day after it had
// answered its router with the sentence above, 23/12/2026): no Anthropic API there either.
const routeNotFound = (answer: Answer) => answer.status === 404 && /^\s*\{\s*"detail"\s*:\s*"Not Found"\s*\}\s*$/.test(answer.text)
const notClaude = (answer: Answer) => (answer.status === 400 && /unknown_model/.test(answer.text)) || (answer.status === 404 && /api_not_supported/.test(answer.text)) || isMissing(answer) || routerWithoutClaude(answer) || routeNotFound(answer)

function modelOf(answer: Answer, fallback: string): string {
    try {
        const model = (JSON.parse(answer.text) as { model?: unknown }).model
        return withoutVersion(typeof model === 'string' && model ? model : fallback)
    } catch {
        return fallback
    }
}

// A classic Azure OpenAI resource has no Foundry host to serve Anthropic's API: a name that does not
// resolve is a resource without Claude.
async function askAnthropic(host: string, apiKey: string, deployment: string, fetcher: typeof fetch): Promise<Answer | null> {
    try {
        return await post(`${azureFoundryHost(host)}/anthropic/v1/messages`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, { model: deployment, max_tokens: 1, messages: [{ role: 'user', content: 'OK' }] }, fetcher)
    } catch (error) {
        if ((error as { cause?: { code?: string } }).cause?.code === 'ENOTFOUND') return null
        throw error
    }
}

export async function probeAzureDeployment(baseUrl: string, apiKey: string, deployment: string, fetcher: typeof fetch = fetch): Promise<AzureDeployment> {
    const host = trimBaseUrl(baseUrl)
    const anthropic = await askAnthropic(host, apiKey, deployment, fetcher)
    if (anthropic && answered(anthropic)) return { format: 'anthropic', model: modelOf(anthropic, deployment), ...limitsOf(anthropic.headers) }
    if (anthropic && !notClaude(anthropic)) throw refused(anthropic, deployment) ?? badRequest(`${AZURE_PROBE_REFUSED} \`${deployment}\`: ${refusalMessageOf(anthropic.text)}`)
    const chat = await post(`${host}/openai/v1/chat/completions`, { authorization: `Bearer ${apiKey}` }, { model: deployment, max_completion_tokens: 16, messages: [{ role: 'user', content: 'Say OK' }] }, fetcher)
    const chatRefusal = refused(chat, deployment)
    if (chatRefusal) throw chatRefusal
    if (answered(chat)) {
        const model = modelOf(chat, deployment)
        return { format: isOpenAiModel(model) ? 'openai' : 'chat', model, ...limitsOf(chat.headers) }
    }
    // A model Azure serves over Responses only says so; any other refusal is the model's own, not a missing deployment.
    return { format: /\/responses\b/.test(chat.text) || isOpenAiModel(deployment) ? 'openai' : 'chat', ...limitsOf(chat.headers) }
}

async function withProbed(azure: AzureConfig | undefined, models: string[], baseUrl: string, apiKey: string, fetcher: typeof fetch): Promise<AzureConfig | undefined> {
    const known = azure?.deployments ?? {}
    const unknown = models.filter(model => !known[model])
    if (!unknown.length) return azure
    const probed = await Promise.all(unknown.map(async model => [model, await probeAzureDeployment(baseUrl, apiKey, model, fetcher)] as const))
    const deployments = { ...known, ...Object.fromEntries(probed) }
    // A model deployed since it had no quota is no longer one to ask quota for.
    const served = new Set(Object.entries(deployments).flatMap(([name, deployment]) => [name, deployment.model ?? name]))
    return { deployments, unavailable: (azure?.unavailable ?? []).filter(entry => !served.has(entry.model)), ...(azure?.resource ? { resource: azure.resource } : {}) }
}

function sameResource(a: string, b: string): boolean {
    try {
        return isSameAzureResource(a, b)
    } catch {
        return false
    }
}

async function assertAzureResourceFree(baseUrl: string): Promise<void> {
    const taken = (await listConnections()).find(connection => connection.config.provider === 'azure' && sameResource(connection.config.baseUrl ?? '', baseUrl))
    if (taken) throw badRequest(`${AZURE_RESOURCE_TAKEN} (${taken.config.name})`)
}

// What a resource deploys besides chat models: embeddings, OCR, speech, images, video. Never a coworker's
// model, so a listing leaves them out (a name typed by hand is still taken as it is).
const NOT_A_CHAT_MODEL = /embedding|ocr|whisper|tts|transcribe|speech|audio|realtime|dall-e|image|sora/i

type ListedDeployment = { id?: unknown; model?: unknown; status?: unknown }

// The deployments of a resource, read with its key alone. Azure still answers the data-plane listing of
// api-version 2022-12-01 (later versions dropped it), on the classic host and on the Foundry host alike
// (measured 23/12/2026): `{ data: [{ id, model, status, ... }] }`, with `id` the deployment's name. Null
// when Azure does not list them, so the names are typed instead; a key Azure turns away is said as such.
export async function listAzureDeployments(baseUrl: string, apiKey: string, fetcher: typeof fetch = fetch): Promise<string[] | null> {
    let answer: Answer
    try {
        const response = await fetcher(`${trimBaseUrl(baseUrl)}/openai/deployments?api-version=2022-12-01`, { headers: { 'api-key': apiKey }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), redirect: 'error' })
        answer = { status: response.status, text: await response.text(), headers: response.headers }
    } catch {
        return null
    }
    if (answer.status === 401 || answer.status === 403) throw badRequest(`${AZURE_KEY_REFUSED}: ${refusalMessageOf(answer.text)}`)
    if (!answered(answer)) return null
    let listed: unknown
    try {
        listed = (JSON.parse(answer.text) as { data?: unknown }).data
    } catch {
        return null
    }
    if (!Array.isArray(listed)) return null
    return (listed as ListedDeployment[])
        .filter(entry => typeof entry.id === 'string' && entry.id && (entry.status === undefined || entry.status === 'succeeded'))
        .filter(entry => !NOT_A_CHAT_MODEL.test(typeof entry.model === 'string' ? entry.model : String(entry.id)))
        .map(entry => entry.id as string)
}

// The deployments of a new Azure connection the hub did not describe (typed by hand) are each asked what
// they are, in parallel, before the connection is written. One that is missing, or a key Azure turns
// away, refuses the whole connection with Azure's reason. None typed: the resource's own listing gives
// them, its chat models only.
export async function withProbedAzureDeployments(input: CreateConnectionInput, fetcher: typeof fetch = fetch): Promise<CreateConnectionInput> {
    if (input.provider !== 'azure') return input
    await assertAzureResourceFree(input.baseUrl ?? '')
    const apiKey = input.keys[CONNECTION_TOKEN_KEY.azure] ?? ''
    let models = input.models
    if (!models.length && !input.azure?.deployments) {
        const listed = await listAzureDeployments(input.baseUrl ?? '', apiKey, fetcher)
        if (!listed?.length) throw badRequest(AZURE_DEPLOYMENTS_UNLISTED)
        models = listed
    }
    const azure = await withProbed(input.azure, models, input.baseUrl ?? '', apiKey, fetcher)
    return azure === input.azure && models === input.models ? input : { ...input, models, azure }
}

// A deployment added to a connection already there is asked the same way, with the key it holds.
export async function withProbedAzurePatch(current: LoadedConnection, patch: UpdateConnectionInput, fetcher: typeof fetch = fetch): Promise<UpdateConnectionInput> {
    if (current.config.provider !== 'azure' || !patch.models) return patch
    const base = patch.azure ?? current.config.azure
    const azure = await withProbed(base, patch.models, patch.baseUrl ?? current.config.baseUrl ?? '', current.env[CONNECTION_TOKEN_KEY.azure] ?? '', fetcher)
    return azure === base ? patch : { ...patch, azure }
}
