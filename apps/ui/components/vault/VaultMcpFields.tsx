'use client'

import { VAULT_ENTRY_NAME_MAX } from '@rerun/contracts'
import { BorderBeam } from '@rerun/ui'
import { useState, type ClipboardEvent, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import type { addVaultMcpAction } from '@/app/api/_actions/vault.actions'
import { ComputerSelect } from '@/components/computers/ComputerSelect'
import { ConnectionPassed, ConnectionTestSteps, faultyFieldOf, type ConnectionTestState } from '@/components/services/ConnectionTestSteps'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PairRows, type Pair } from '@/components/ui/pair-rows'
import { useErrorText } from '@/hooks/useErrorText'
import type { ParsedMcpServer } from '@/lib/engine/parse-mcp-config'
import { looksMasked, problemOfErrorCode } from '@/lib/services/connection-test'
import { cn } from '@/lib/utils'

import { McpServerAuth, type McpAuth } from './McpServerAuth'

// What a pasted server says about its target, kept whole so arguments with spaces survive.
type PastedTarget = { text: string; url?: string; transport: ParsedMcpServer['transport']; command?: string; args: string[] }

// `runsOn`: the linked computer a command starts on, null for the workspace's machine. `auth`: how a
// remote server added from the Vault is signed in to, one per server of a pasted config.
export type VaultMcpForm = { name: string; target: string; headers: Pair[]; env: Pair[]; runsOn?: string | null; pasted?: PastedTarget; auth?: McpAuth }

export const EMPTY_HEADER: Pair = { name: 'Authorization', value: '' }

const isAddress = (target: string) => /^https?:\/\//i.test(target)

type Where = { url: string; transport?: 'sse' | 'http' } | { command: string; args: string[] }

export function whereOf(form: VaultMcpForm): Where {
    const target = form.target.trim()
    const { pasted } = form
    if (pasted && pasted.text.trim() === target) {
        if (pasted.transport === 'stdio') return { command: pasted.command ?? '', args: pasted.args }
        return { url: pasted.url ?? '', transport: pasted.transport }
    }
    const [command, ...args] = target.split(/\s+/)
    return isAddress(target) ? { url: target } : { command, args }
}

type McpInput = Parameters<typeof addVaultMcpAction>[0]
type McpSaveResult = Awaited<ReturnType<typeof addVaultMcpAction>>

// The test of one remote server, drawn under its fields: the save's answer, or null when it was refused.
export function useVaultMcpTest() {
    const errorText = useErrorText()
    const [test, setTest] = useState<ConnectionTestState | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [pending, setPending] = useState(false)
    const outage = test?.phase === 'done' && test.problem === 'outage'

    const send = async (input: McpInput, save: (input: McpInput) => Promise<McpSaveResult>) => {
        const name = input.name
        setError(null)
        if ([...(input.headers ?? []), ...(input.query ?? [])].some(pair => looksMasked(pair.value))) {
            setTest({ phase: 'done', problem: 'masked', host: null, toolCount: null, params: { name } })
            return null
        }
        setPending(true)
        setTest({ phase: 'testing', step: 1 })
        const res = await save(input)
        setPending(false)
        if (!res.ok) {
            const problem = problemOfErrorCode(res.code)
            if (!problem) {
                setTest(null)
                setError(errorText(res))
                return null
            }
            setTest({ phase: 'done', problem, host: res.params?.host ? String(res.params.host) : null, toolCount: null, params: { name, host: String(res.params?.host ?? ''), reason: String(res.params?.reason ?? '') } })
            return null
        }
        const outcome = res.result.test
        if (outcome) setTest({ phase: 'done', problem: outcome.outcome === 'outage' ? 'outage' : null, host: outcome.host, toolCount: outcome.outcome === 'passed' ? outcome.toolCount : null, params: { name, host: outcome.host ?? '' } })
        return res.result
    }

    return {
        test,
        error,
        setError,
        pending,
        setPending,
        send,
        outage,
        passed: test?.phase === 'done' && !test.problem,
        faulty: faultyFieldOf(test),
        // A field changed after a failed test drops its verdict, so the next try starts clean.
        clearVerdict: () => {
            if (test?.phase === 'done' && test.problem && !outage) setTest(null)
        },
    }
}

type VaultMcpTest = ReturnType<typeof useVaultMcpTest>

type FieldsProps = {
    form: VaultMcpForm
    headers: Pair[]
    env: Pair[]
    check: VaultMcpTest
    onName: (name: string) => void
    onTarget: (target: string) => void
    onSecrets: (patch: Partial<Pick<VaultMcpForm, 'headers' | 'env'>>) => void
    onRunsOn: (runsOn: string | null) => void
    tint?: string
    onFieldPaste?: (event: ClipboardEvent<HTMLInputElement>) => void
    // Under the address: the link that pastes a JSON config.
    belowTarget?: ReactNode
    // Lines that can be removed, and a link that adds a header.
    editableRows?: boolean
    // How a remote server is signed in to, on the Add page.
    auth?: { value: McpAuth; onChange: (patch: Partial<McpAuth>) => void }
}

// The fields of a custom MCP server, the same whether it is added or edited, with its test under them.
export function VaultMcpFields({ form, headers, env, check, onName, onTarget, onSecrets, onRunsOn, tint, onFieldPaste, belowTarget, editableRows = false, auth }: FieldsProps) {
    const t = useTranslations('vault.addMcp')
    const tEditor = useTranslations('agent.mcpServerEditor')
    const { faulty } = check
    const rows = (key: 'headers' | 'env', pairs: Pair[]) =>
        editableRows
            ? {
                  onRemove: (index: number) => {
                      const rest = pairs.filter((_, i) => i !== index)
                      onSecrets(key === 'headers' ? { headers: rest } : { env: rest })
                  },
                  ...(key === 'headers' ? { addLabel: t('addHeader'), onAdd: () => onSecrets({ headers: [...pairs, { name: '', value: '' }] }) } : {}),
              }
            : {}
    const headersField = <PairRows id="vault-mcp-header" pairs={headers} nameLabel={t('header')} valueLabel={t('headerValue')} optional valuePlaceholder="Bearer …" tint={tint} faulty={faulty === 'secret'} onChange={next => onSecrets({ headers: next })} {...rows('headers', headers)} />
    return (
        <>
            <Field label={t('name')} htmlFor="vault-mcp-name">
                <Input id="vault-mcp-name" className={tint} value={form.name} onChange={e => onName(e.target.value)} onPaste={onFieldPaste} placeholder={t('namePlaceholder')} maxLength={VAULT_ENTRY_NAME_MAX} autoFocus />
            </Field>
            <div className="flex flex-col gap-1.5">
                <Field label={t('target')} htmlFor="vault-mcp-target" helperText={t('targetHint')}>
                    <div className="relative rounded-lg">
                        <Input id="vault-mcp-target" className={cn('font-mono', tint)} value={form.target} onChange={e => onTarget(e.target.value)} onPaste={onFieldPaste} placeholder="https://mcp.example.com/mcp" />
                        {faulty === 'url' && <BorderBeam pattern="arcs" tone="red" width={1} outset={1} />}
                    </div>
                </Field>
                {belowTarget}
            </div>
            {form.target.trim() && 'command' in whereOf(form) && <ComputerSelect value={form.runsOn ?? null} onChange={onRunsOn} helperText={form.runsOn ? tEditor('runsOnHelper') : undefined} hiddenWithoutComputers />}
            {auth && !('command' in whereOf(form) && form.target.trim()) ? (
                <McpServerAuth auth={auth.value} onAuth={auth.onChange} faulty={faulty === 'secret'} headersField={headersField} />
            ) : (
                headersField
            )}
            {env.length > 0 && <PairRows id="vault-mcp-env" pairs={env} nameLabel={t('variable')} valueLabel={t('headerValue')} tint={tint} faulty={faulty === 'secret'} onChange={next => onSecrets({ env: next })} {...rows('env', env)} />}
            {check.test && <ConnectionTestSteps state={check.test} />}
            {check.passed && <ConnectionPassed name={form.name.trim()} toolCount={check.test?.phase === 'done' ? check.test.toolCount : null} />}
            {check.error && <p className="text-xs text-destructive">{check.error}</p>}
        </>
    )
}
