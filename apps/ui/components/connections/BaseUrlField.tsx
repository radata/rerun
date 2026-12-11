'use client'

import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { OPENAI_EU_BASE_URL } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useState } from 'react'

// The providers whose connection may point elsewhere than the provider's own default host.
// OpenRouter: a router of the user's own, same wire format. OpenAI: a regional endpoint, such as the
// one a project with European data residency is served from; switching on fills it in, since that is
// the address nearly everyone flipping the switch is after.
const SETUP = {
    openrouter: { namespace: 'connections.baseUrl', placeholder: 'https://router.example.com/v1', suggested: null },
    openai: { namespace: 'connections.openaiBaseUrl', placeholder: OPENAI_EU_BASE_URL, suggested: OPENAI_EU_BASE_URL },
} as const

export type BaseUrlProvider = keyof typeof SETUP

// An empty value is the way back to the provider's own host, so it is a legitimate value rather than a clear.
// `onCommit` resolving to false means the address was refused: the field goes back to the saved one.
export function BaseUrlField({ baseUrl, onCommit, provider = 'openrouter' }: { baseUrl: string; onCommit: (value: string) => void | Promise<boolean>; provider?: BaseUrlProvider }) {
    const setup = SETUP[provider]
    const t = useTranslations(setup.namespace)
    const id = `${provider}-custom-base-url`
    // Its own state rather than `Boolean(baseUrl)`, which would snap the switch back off the moment
    // the revealed field is emptied to be retyped.
    const [custom, setCustom] = useState(Boolean(baseUrl))
    const [value, setValue] = useState(baseUrl)

    // A refused suggestion stays in the open field: a project of another region replaces its host there.
    const send = async (next: string, { revert = true } = {}) => {
        if ((await onCommit(next)) !== false || !revert) return
        setCustom(Boolean(baseUrl))
        setValue(baseUrl)
    }

    // A half-typed URL is not an error to report, it is an edit in progress: nothing is sent until
    // the value could be valid.
    const commit = () => {
        const trimmed = value.trim()
        if (trimmed && !/^https?:\/\//i.test(trimmed)) return
        if (trimmed !== baseUrl) void send(trimmed)
    }

    return (
        <div className="space-y-1.5">
            <Field orientation="row" label={t('label')} helperText={t('helper')} htmlFor={id}>
                <Switch
                    id={id}
                    checked={custom}
                    onCheckedChange={checked => {
                        setCustom(checked)
                        if (!checked) {
                            setValue('')
                            if (baseUrl) void send('')
                        } else if (setup.suggested && !value) {
                            setValue(setup.suggested)
                            void send(setup.suggested, { revert: false })
                        }
                    }}
                    className="shrink-0"
                />
            </Field>
            {custom && (
                <Input hideRequired autoFocus={!setup.suggested} aria-label={t('inputLabel')} value={value} onChange={e => setValue(e.target.value)} onBlur={commit} placeholder={setup.placeholder} className="h-8 font-mono text-xs" />
            )}
        </div>
    )
}
