import { ConnectionInputError } from '@/app/api/_services/connection-input-error'
import { engineRefusal } from '@/lib/engine/client/errors'
import { AZURE_DEPLOYMENT_MISSING, AZURE_DEPLOYMENTS_UNLISTED, AZURE_KEY_REFUSED, AZURE_PROBE_REFUSED, AZURE_RESOURCE_TAKEN, azureEndpointOf } from '@rerun/contracts'

// An Azure resource is reached at the one address its key belongs to, whichever of the portal's three
// the person pasted; an address that is not Azure's is refused before the key goes anywhere. The
// Microsoft sign-in hands over the address Azure itself gave the resource it set up.
export function withAzureEndpoint<Input extends { baseUrl?: string }>(provider: string, params: Input, { signedIn }: { signedIn?: boolean } = {}): Input {
    if (provider !== 'azure' || params.baseUrl === undefined || signedIn) return params
    const endpoint = azureEndpointOf(params.baseUrl)
    if (!endpoint) throw new ConnectionInputError('azureEndpointInvalid')
    return { ...params, baseUrl: endpoint }
}

// What the machine's probe of the deployments answered, in the person's words: the key Azure turned
// away, a deployment the resource does not have, a resource that would not list its deployments, a
// resource already connected here, or Azure's own reason for not answering.
export function azureProbeRefusal(err: unknown): ConnectionInputError | null {
    const refusal = engineRefusal(err)
    if (!refusal) return null
    if (refusal.startsWith(AZURE_KEY_REFUSED)) return new ConnectionInputError('azureKeyRefused')
    if (refusal.startsWith(AZURE_DEPLOYMENT_MISSING)) return new ConnectionInputError('azureDeploymentMissing', { deployment: /`([^`]+)`/.exec(refusal)?.[1] ?? '' })
    if (refusal.startsWith(AZURE_DEPLOYMENTS_UNLISTED)) return new ConnectionInputError('azureDeploymentsUnlisted')
    if (refusal.startsWith(AZURE_RESOURCE_TAKEN)) return new ConnectionInputError('azureResourceTaken', { name: /\((.+)\)$/.exec(refusal)?.[1] ?? '' })
    if (refusal.startsWith(AZURE_PROBE_REFUSED)) return new ConnectionInputError('azureProbeFailed', { reason: refusal.split(': ').slice(1).join(': ') || refusal })
    return null
}
