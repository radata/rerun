'use client'

import { BorderBeam } from '@rerun/ui'
import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { ChevronDownIcon } from '@/lib/icons'

// `signIn`: no key, the server's own browser sign-in when it asks for one. `key`: a key sent on every
// call, never a browser sign-in. `headers`: any header the server reads.
type McpAuthMode = 'signIn' | 'key' | 'headers'
type McpKeyPlace = 'bearer' | 'query'
export type McpAuth = { mode: McpAuthMode; key: string; place: McpKeyPlace; param: string }

export const NO_AUTH: McpAuth = { mode: 'signIn', key: '', place: 'bearer', param: 'api_key' }

const bareKey = (key: string) => key.trim().replace(/^bearer\s+/i, '')

type Pair = { name: string; value: string }

// What the form sends for a key: an `Authorization: Bearer` header, or a parameter of the address the
// hub keeps as a variable, so the key is never written in the address itself.
export function keyedTarget(auth: McpAuth): { headers: Pair[]; query: Pair[] } | null {
    const key = bareKey(auth.key)
    if (auth.mode !== 'key' || !key) return null
    if (auth.place === 'bearer') return { headers: [{ name: 'Authorization', value: `Bearer ${key}` }], query: [] }
    return { headers: [], query: [{ name: auth.param.trim() || NO_AUTH.param, value: key }] }
}

type Props = {
    auth: McpAuth
    onAuth: (patch: Partial<McpAuth>) => void
    faulty: boolean
    // The header lines of the server, drawn as they are once custom headers are chosen.
    headersField: ReactNode
}

// How a remote custom MCP server is signed in to: an optional API key, sent as a Bearer header or in
// the address; left empty, the server's own browser sign-in when it asks for one.
export function McpServerAuth({ auth, onAuth, faulty, headersField }: Props) {
    const t = useTranslations('vault.addMcp.auth')
    const typeKey = (key: string) => onAuth({ key, mode: key ? 'key' : 'signIn' })
    if (auth.mode === 'headers')
        return (
            <div className="space-y-3">
                {headersField}
                <SwitchLink onClick={() => onAuth({ mode: auth.key ? 'key' : 'signIn' })}>{t('useKey')}</SwitchLink>
            </div>
        )
    return (
        <div className="space-y-3">
            <Field label={t('key')} htmlFor="vault-mcp-key" optional helperText={auth.key ? t('keyHint') : t('emptyKeyHint')}>
                <div className="relative rounded-lg">
                    <InputGroup className="h-10">
                        <div className="min-w-0 flex-1">
                            <InputGroupInput id="vault-mcp-key" type="password" autoComplete="off" className="font-mono" value={auth.key} onChange={e => typeKey(e.target.value)} placeholder={t('keyPlaceholder')} />
                        </div>
                        <InputGroupAddon align="inline-end">
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <InputGroupButton className="text-muted-foreground">
                                        {auth.place === 'bearer' ? t('places.bearerShort') : t('places.queryShort')}
                                        <ChevronDownIcon />
                                    </InputGroupButton>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-56">
                                    <DropdownMenuRadioGroup value={auth.place} onValueChange={place => onAuth({ place: place as McpKeyPlace })}>
                                        <DropdownMenuRadioItem value="bearer">{t('places.bearer')}</DropdownMenuRadioItem>
                                        <DropdownMenuRadioItem value="query">{t('places.query')}</DropdownMenuRadioItem>
                                    </DropdownMenuRadioGroup>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </InputGroupAddon>
                    </InputGroup>
                    {faulty && <BorderBeam pattern="arcs" tone="red" width={1} outset={1} />}
                </div>
            </Field>
            {auth.place === 'query' && <ParamField auth={auth} onAuth={onAuth} />}
            <SwitchLink onClick={() => onAuth({ mode: 'headers', key: '' })}>{t('useHeaders')}</SwitchLink>
        </div>
    )
}

function SwitchLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
    return (
        <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={onClick}>
            {children}
        </Button>
    )
}

function ParamField({ auth, onAuth }: { auth: McpAuth; onAuth: (patch: Partial<McpAuth>) => void }) {
    const t = useTranslations('vault.addMcp.auth')
    return (
        <Field label={t('param')} htmlFor="vault-mcp-param">
            <Input id="vault-mcp-param" className="font-mono" value={auth.param} onChange={e => onAuth({ param: e.target.value })} placeholder={NO_AUTH.param} />
        </Field>
    )
}
