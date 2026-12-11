'use client'

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'

import { addVaultMcpAction, addVaultSecretAction } from '@/app/api/_actions/vault.actions'
import { McpJsonPasteSlot, McpPastedServers, PASTED_FIELD_TINT, useMcpJsonPaste } from '@/components/agent/McpJsonPaste'
import { CONNECTION_REVEAL_MS } from '@/components/services/ConnectionTestSteps'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { Pair } from '@/components/ui/pair-rows'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { useErrorText } from '@/hooks/useErrorText'
import { packageOf, type ParsedMcpServer } from '@/lib/engine/parse-mcp-config'
import { VAULT_ENV_KEY_RE } from '@rerun/contracts'

import { keyedTarget, NO_AUTH } from './McpServerAuth'
import { EMPTY_HEADER, useVaultMcpTest, VaultMcpFields, whereOf, type VaultMcpForm } from './VaultMcpFields'

// A variable name as people type it: "stripe key" becomes STRIPE_KEY.
export function toVariableName(text: string): string {
    return text
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '')
}

// A free secret: a name for people, a variable for the coworkers, a value never shown again.
export function VaultAddSecret({ onAdded }: { onAdded: (itemId: string) => Promise<void> }) {
    const t = useTranslations('vault.addSecret')
    const errorText = useErrorText()
    const [name, setName] = useState('')
    const [key, setKey] = useState('')
    const [keyTouched, setKeyTouched] = useState(false)
    const [value, setValue] = useState('')
    const [error, setError] = useState<string | null>(null)
    const [pending, setPending] = useState(false)

    const variable = keyTouched ? key : toVariableName(name)
    const validKey = VAULT_ENV_KEY_RE.test(variable)
    const ready = name.trim() && validKey && value

    const submit = async () => {
        setPending(true)
        setError(null)
        const res = await addVaultSecretAction({ name: name.trim(), key: variable, value })
        setPending(false)
        if (!res.ok) return setError(errorText(res))
        await onAdded(res.result.id)
    }

    return (
        <div className="space-y-4">
            <Field label={t('name')} htmlFor="vault-secret-name">
                <Input id="vault-secret-name" value={name} onChange={e => setName(e.target.value)} placeholder={t('namePlaceholder')} autoFocus />
            </Field>
            <Field label={t('variable')} htmlFor="vault-secret-key" helperText={t('variableHint')} error={variable && !validKey ? t('variableInvalid') : undefined}>
                <Input
                    id="vault-secret-key"
                    className="font-mono"
                    value={variable}
                    onChange={e => {
                        setKeyTouched(true)
                        setKey(toVariableName(e.target.value))
                    }}
                    placeholder="STRIPE_API_KEY"
                />
            </Field>
            <Field label={t('value')} htmlFor="vault-secret-value" helperText={t('valueHint')}>
                <Input id="vault-secret-value" type="password" autoComplete="off" value={value} onChange={e => setValue(e.target.value)} />
            </Field>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end">
                <Button size="sm" disabled={!ready || pending} onClick={() => void submit()}>
                    {t('add')}
                </Button>
            </div>
        </div>
    )
}

const EMPTY_FORM: VaultMcpForm = { name: '', target: '', headers: [EMPTY_HEADER], env: [], auth: NO_AUTH }

const pairsOf = (record: Record<string, string>): Pair[] => Object.entries(record).map(([name, value]) => ({ name, value }))

function formOfPasted(server: ParsedMcpServer): VaultMcpForm {
    const text = server.transport === 'stdio' ? [server.command, ...server.args].join(' ') : (server.url ?? '')
    const headers = pairsOf(server.headers)
    return {
        name: server.name,
        target: text,
        headers: headers.length > 0 ? headers : [EMPTY_HEADER],
        env: pairsOf(server.env),
        pasted: { text, url: server.url, transport: server.transport, command: server.command, args: server.args },
        auth: headers.some(pair => pair.value) ? { ...NO_AUTH, mode: 'headers' } : NO_AUTH,
    }
}

const identityOf = (url: string | undefined, command: string | undefined, args: string[]) => (url ? (URL.canParse(url) ? new URL(url).host : url) : `${command} ${packageOf(command, args)}`)

// The pasted secrets belong to the server they came with: once the target names another one they
// are neither shown nor sent, and they come back with it.
function keepsPasted(form: VaultMcpForm): boolean {
    if (!form.pasted) return true
    const where = whereOf(form)
    const now = 'url' in where ? identityOf(where.url, undefined, []) : identityOf(undefined, where.command, where.args)
    return now === identityOf(form.pasted.url, form.pasted.command, form.pasted.args)
}

function secretsOf(form: VaultMcpForm): { headers: Pair[]; env: Pair[] } {
    if (keepsPasted(form)) return { headers: form.headers, env: form.env }
    return { headers: [EMPTY_HEADER], env: [] }
}

function inputOf(form: VaultMcpForm) {
    const where = whereOf(form)
    const secrets = secretsOf(form)
    const { auth } = form
    if ('url' in where && auth && auth.mode !== 'headers') {
        const keyed = keyedTarget(auth)
        return { name: form.name.trim(), ...where, headers: keyed?.headers ?? [], query: keyed?.query ?? [], env: secrets.env }
    }
    return { name: form.name.trim(), ...where, ...secrets, ...('command' in where && form.runsOn ? { runsOn: form.runsOn } : {}) }
}

// A custom MCP server: an address (or a command the box starts) and, when it takes a key, the header
// that carries it. A server with no key signs in from the entry once added. A pasted JSON config can
// fill it with several servers, each added as an entry of its own.
export function VaultAddMcp({ onAdded, onChanged }: { onAdded: (itemId: string) => Promise<void>; onChanged: () => Promise<void> }) {
    const t = useTranslations('vault.addMcp')
    const tPaste = useTranslations('agent.mcpJsonPaste')
    const tTest = useTranslations('services.connectionTest')
    const errorText = useErrorText()
    const paste = useMcpJsonPaste(EMPTY_FORM, formOfPasted)
    const { form, forms, updateForm } = paste
    const check = useVaultMcpTest()
    const auth = form.auth ?? NO_AUTH
    // The entry kept after an outage.
    const keptAfterOutage = useRef<string | null>(null)

    const ready = forms.every(item => item.name.trim() && item.target.trim())
    const kept = keepsPasted(form)
    const { headers, env } = secretsOf(form)
    const tint = form.pasted && kept ? PASTED_FIELD_TINT : undefined
    const keyCount = [...headers, ...env].filter(pair => pair.value).length
    // Secrets typed for another server replace the pasted ones for good.
    const updateSecrets = (patch: Partial<Pick<VaultMcpForm, 'headers' | 'env'>>) => updateForm(kept ? patch : { headers, env, pasted: undefined, ...patch })
    const editSecrets = (patch: Partial<Pick<VaultMcpForm, 'headers' | 'env'>>) => {
        check.clearVerdict()
        updateSecrets(patch)
    }

    const testOne = async () => {
        const result = await check.send(inputOf(form), addVaultMcpAction)
        if (!result) return
        const outcome = result.test
        if (!outcome) return onAdded(result.item.id)
        if (outcome.outcome === 'outage') {
            keptAfterOutage.current = result.item.id
            // Listed at once, for a way back through the header's arrow rather than Close.
            return void onChanged()
        }
        setTimeout(() => void onAdded(result.item.id), CONNECTION_REVEAL_MS)
    }

    const submit = async () => {
        if (forms.length === 1 && 'url' in whereOf(form)) return testOne()
        check.setPending(true)
        check.setError(null)
        const added: string[] = []
        for (const item of forms) {
            const res = await addVaultMcpAction(inputOf(item))
            if (!res.ok) {
                check.setPending(false)
                const reason = errorText(res)
                if (added.length === 0) return check.setError(reason)
                paste.dropFirst(added.length)
                check.setError(t('partlyAdded', { count: added.length, reason }))
                return onChanged()
            }
            added.push(res.result.item.id)
        }
        check.setPending(false)
        await onAdded(added[0])
    }

    return (
        <div className="space-y-4">
            <McpPastedServers paste={paste} chip={item => ({ name: item.name, remote: 'url' in whereOf(item) })} keyCount={keyCount} />
            <VaultMcpFields
                form={form}
                headers={headers}
                env={env}
                check={check}
                tint={tint}
                onName={name => updateForm({ name })}
                onTarget={target => {
                    check.clearVerdict()
                    updateForm({ target })
                }}
                onSecrets={editSecrets}
                onRunsOn={runsOn => updateForm({ runsOn })}
                onFieldPaste={paste.onFieldPaste}
                auth={{
                    value: auth,
                    onChange: patch => {
                        check.clearVerdict()
                        updateForm({ auth: { ...auth, ...patch } })
                    },
                }}
                belowTarget={<McpJsonPasteSlot paste={paste} idleLabel={tPaste('linkVault')} />}
            />
            {check.outage ? (
                <div className="flex justify-end">
                    <Button size="sm" onClick={() => void onAdded(keptAfterOutage.current ?? '')}>
                        {tTest('close')}
                    </Button>
                </div>
            ) : (
                !check.passed && (
                    <div className="flex justify-end">
                        <TooltipDisabledReason reason={ready ? undefined : t('incomplete')}>
                            <Button size="sm" loading={check.pending && !check.test} disabled={!ready || check.pending} onClick={() => void submit()}>
                                {forms.length > 1 ? t('addServers', { count: forms.length }) : t('add')}
                            </Button>
                        </TooltipDisabledReason>
                    </div>
                )
            )}
        </div>
    )
}
