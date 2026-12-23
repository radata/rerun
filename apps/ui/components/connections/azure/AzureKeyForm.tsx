'use client'

import { useErrorText } from '@/hooks/useErrorText'
import { NoPlanNotice } from '@/components/connections/NoPlanNotice'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { suggestName } from '@/lib/engine/ai-sources'
import type { BoxConnection, CreateBoxConnectionInput } from '@/lib/engine/types'
import { CONNECTION_TOKEN_KEY, azureDeploymentNames, azureEndpointOf } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'

type CreateConnectionResult = { success: true; connection: BoxConnection } | { success: false; error?: string; reason?: 'no_plan' }

type AzureKeyFormProps = {
    onCreate: (params: CreateBoxConnectionInput) => Promise<CreateConnectionResult>
    onOpen: (connectionId: string) => void
    takenNames: string[]
    willBecomeBoxDefault: boolean
}

// An existing resource, by hand: its endpoint, its key and, if wanted, the names of its deployments; left
// empty, the machine lists the resource's chat models with the key. It asks each deployment what it is
// before the connection exists, so a wrong name or a refused key is said here rather than on the first run.
export function AzureKeyForm({ onCreate, onOpen, takenNames, willBecomeBoxDefault }: AzureKeyFormProps) {
    const t = useTranslations('connections')
    const tCommon = useTranslations('common')
    const errorText = useErrorText()
    const id = useId()
    const [name, setName] = useState(() => suggestName('azure', takenNames))
    const [endpoint, setEndpoint] = useState('')
    const [apiKey, setApiKey] = useState('')
    const [deployments, setDeployments] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [needsPlan, setNeedsPlan] = useState(false)

    const models = azureDeploymentNames(deployments)
    const ready = !!name.trim() && !!apiKey.trim() && !!endpoint.trim()

    const connect = async () => {
        const baseUrl = azureEndpointOf(endpoint)
        if (!baseUrl) return setError(t('azure.endpointInvalid'))
        setBusy(true)
        setError(null)
        try {
            const created = await onCreate({ name: name.trim(), provider: 'azure', baseUrl, models, extraModels: [], keys: { [CONNECTION_TOKEN_KEY.azure]: apiKey.trim() } })
            setNeedsPlan(!created.success && created.reason === 'no_plan')
            if (created.success) onOpen(created.connection.id)
            else setError(errorText(created, t('errors.createFailed')))
        } catch {
            setError(tCommon('somethingWentWrong'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="space-y-4">
            <Input id={`${id}-name`} label={t('name.label')} value={name} onChange={e => setName(e.target.value)} className="h-8" />
            <Input
                hideRequired
                id={`${id}-endpoint`}
                label={t('azure.endpoint')}
                value={endpoint}
                onChange={e => setEndpoint(e.target.value)}
                placeholder="https://name.services.ai.azure.com"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                className="h-8 font-mono text-xs"
            />
            <Input hideRequired id={`${id}-key`} label={t('key.label')} type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={t('key.placeholder')} className="h-8 font-mono text-xs" />
            <Input
                hideRequired
                id={`${id}-deployments`}
                label={t('azure.deployments')}
                value={deployments}
                onChange={e => setDeployments(e.target.value)}
                placeholder="gpt-5.4-mini, grok-4.6"
                autoComplete="off"
                spellCheck={false}
                className="h-8 font-mono text-xs"
            />
            {models.length === 0 && <p className="-mt-2 text-[11px] text-muted-foreground">{t('azure.deploymentsHint')}</p>}

            {willBecomeBoxDefault && <p className="text-[11px] text-muted-foreground">{t('becomesDefault')}</p>}
            {needsPlan && <NoPlanNotice />}

            <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                {error && !needsPlan && <p className="min-w-0 flex-1 text-[11px] break-words text-destructive">{error}</p>}
                <Button size="sm" disabled={busy || !ready} onClick={() => void connect()}>
                    {busy ? t('connecting') : t('azure.connect')}
                </Button>
            </div>
        </div>
    )
}
