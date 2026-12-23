import { z } from 'zod'

// Microsoft Azure AI Foundry: a resource of the customer's own, paid on their Azure bill. A connection
// holds the resource's key and its address. The resource serves OpenAI's API at `/openai/v1` and, on its
// Foundry host, Anthropic's at `/anthropic/v1`. Its models are its deployments, named by whoever created
// them: Rerun names the ones it creates after the model they serve.

// How a deployment is spoken to: Responses for OpenAI's models (Azure gives tools to GPT-5.6 and later
// over Responses only), Anthropic Messages for Claude, chat completions for the rest (Grok, DeepSeek,
// Mistral, Kimi, MAI).
export const AZURE_DEPLOYMENT_FORMATS = ['openai', 'anthropic', 'chat'] as const
export const azureDeploymentFormatSchema = z.enum(AZURE_DEPLOYMENT_FORMATS)
export type AzureDeploymentFormat = z.infer<typeof azureDeploymentFormatSchema>

export const azureDeploymentSchema = z.object({
    format: azureDeploymentFormatSchema,
    // The model it serves, as Azure names it (`gpt-5.4-mini`, `claude-sonnet-5-5`), when known.
    model: z.string().optional(),
    requestsPerMinute: z.number().int().nonnegative().optional(),
    tokensPerMinute: z.number().int().nonnegative().optional(),
})
export type AzureDeployment = z.infer<typeof azureDeploymentSchema>

// A model of Azure's catalogue the subscription had no quota for when the resource was set up: listed
// greyed out, with the link to ask Microsoft for some.
export const azureUnavailableModelSchema = z.object({ model: z.string(), reason: z.literal('quota') })
export type AzureUnavailableModel = z.infer<typeof azureUnavailableModelSchema>

// Where the resource lives, when Rerun set it up through the admin's Microsoft sign-in.
export const azureResourceSchema = z.object({
    subscriptionId: z.string(),
    resourceGroup: z.string(),
    account: z.string(),
    region: z.string(),
})
export type AzureResource = z.infer<typeof azureResourceSchema>

export const azureConfigSchema = z.object({
    deployments: z.record(z.string(), azureDeploymentSchema).default({}),
    unavailable: z.array(azureUnavailableModelSchema).default([]),
    resource: azureResourceSchema.optional(),
})
export type AzureConfig = z.infer<typeof azureConfigSchema>

// What the engine answers when a deployment typed by hand cannot be read (a rate limit, an outage, Claude
// on a subscription that keeps no data): nothing is recorded, Azure's reason follows.
export const AZURE_PROBE_REFUSED = 'Azure could not tell what this deployment is'
// One connection per resource: a second one would show every deployment twice in the picker.
export const AZURE_RESOURCE_TAKEN = 'This Azure resource is already connected here'
// A connection made with no deployment named, on a resource that would not list its own (or lists no
// chat model): the names have to be typed.
export const AZURE_DEPLOYMENTS_UNLISTED = 'Azure did not list the deployments of this resource'

// Microsoft's form to raise the quota of a model on a subscription.
export const AZURE_QUOTA_REQUEST_URL = 'https://aka.ms/oai/stuquotarequest'

// The public hosts a resource answers on. A Foundry resource (`AIServices`) answers on all three; a
// classic Azure OpenAI resource on `openai.azure.com` only, so the host pasted is the one kept.
const AZURE_RESOURCE_HOST = /^([a-z0-9][a-z0-9-]{0,62})\.(services\.ai\.azure\.com|openai\.azure\.com|cognitiveservices\.azure\.com)$/i
const AZURE_SOVEREIGN_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.(?:openai|cognitiveservices|services\.ai)\.azure\.(?:us|cn)$/i

// The one address a connection keeps, from whatever the person pasted: the portal's "Azure OpenAI"
// endpoint, the "AI Foundry" one or the "Cognitive Services" one, with or without a path. Null for an
// address that is not an Azure resource.
export function azureEndpointOf(input: string): string | null {
    let url: URL
    try {
        url = new URL(input.trim())
    } catch {
        return null
    }
    if (url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase()
    return AZURE_RESOURCE_HOST.test(host) || AZURE_SOVEREIGN_HOST.test(host) ? `https://${host}` : null
}

// Where a resource serves Anthropic's API: its Foundry host, whichever of its hosts the connection
// keeps. Any other address (a sovereign cloud, a test server) is taken as it is.
export function azureFoundryHost(endpoint: string): string {
    const resource = AZURE_RESOURCE_HOST.exec(new URL(endpoint).hostname.toLowerCase())?.[1]
    return resource ? `https://${resource}.services.ai.azure.com` : endpoint.replace(/\/+$/, '')
}

export function isSameAzureResource(a: string, b: string): boolean {
    return azureFoundryHost(a) === azureFoundryHost(b)
}

// The format a deployment is spoken to in, from the `format` Azure gives the model it serves.
export function azureFormatOfModelFormat(modelFormat: string | null | undefined): AzureDeploymentFormat {
    if (modelFormat === 'OpenAI') return 'openai'
    if (modelFormat === 'Anthropic') return 'anthropic'
    return 'chat'
}

// What a deployment name says of itself when the connection recorded nothing of it: Rerun names the
// deployments it creates after their model.
function formatOfName(deployment: string): AzureDeploymentFormat {
    if (/^claude-/i.test(deployment)) return 'anthropic'
    if (/^(?:gpt-|o\d)/i.test(deployment)) return 'openai'
    return 'chat'
}

export function azureDeploymentFormat(config: AzureConfig | undefined, deployment: string): AzureDeploymentFormat {
    return config?.deployments[deployment]?.format ?? formatOfName(deployment)
}

// The model behind a deployment: what the connection recorded, else the name itself.
export function azureModelOf(config: AzureConfig | undefined, deployment: string): string {
    return config?.deployments[deployment]?.model ?? deployment
}

// OpenAI's and Anthropic's models read images; of the rest Azure sells, Grok does, and DeepSeek,
// Mistral, Kimi and MAI answer text only.
export function azureSeesImages(config: AzureConfig | undefined, deployment: string): boolean {
    if (azureDeploymentFormat(config, deployment) !== 'chat') return true
    return /^grok-/i.test(azureModelOf(config, deployment))
}

// The names of the deployments a person typed, one per comma, space or line: a key alone cannot list them.
export function azureDeploymentNames(text: string): string[] {
    return [...new Set(text.split(/[\s,]+/).map(name => name.trim()).filter(Boolean))]
}
