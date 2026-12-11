'use client'

import { useTranslations } from 'next-intl'

import { addOrganizationDomainAction, addOrganizationPagesDomainAction, checkOrganizationDomainAction, checkOrganizationEmailDomainAction, listOrganizationDomainsAction, removeOrganizationDomainAction, removeOrganizationEmailDomainAction, setOrganizationEmailDomainAction } from '@/ee/actions/organization.actions'
import type { OrganizationDomains } from '@/ee/services/organization-domains.service'

import { addressOf } from './BrandScreenPreview'
import { consoleDomainOf, consoleEmailOf } from './console-data'
import { useConsole, useWriteBlock } from './ConsoleProvider'
import { DomainsView, EMAIL_DOMAIN_CHECK } from './DomainsView'
import { useConsoleChange } from './useConsoleChange'
import { useConsoleData } from './useConsoleData'

export function DomainsScreen({ initial }: { initial: OrganizationDomains }) {
    const t = useTranslations('organization.domains.problems')
    const tEmail = useTranslations('organization.domains.email.problems')
    const { brand } = useConsole()
    const block = useWriteBlock('owner')
    const { data, expect, reload } = useConsoleData<OrganizationDomains>(initial, listOrganizationDomainsAction)
    const { pending, run, submit, change } = useConsoleChange<string>(reload)

    return (
        <DomainsView
            brand={brand}
            defaultHostname={data.defaultHostname ?? addressOf(brand)}
            domains={data.domains.map(domain => consoleDomainOf(domain, problem => t(problem)))}
            pages={data.pages && consoleDomainOf(data.pages, problem => t(problem))}
            pagesDefaultHostname={data.pagesDefaultHostname}
            email={consoleEmailOf(data.email, problem => tEmail(problem))}
            checkingId={pending}
            block={block}
            onAdd={hostname => submit(() => addOrganizationDomainAction(hostname))}
            onCheck={({ id }) => void run(id, () => checkOrganizationDomainAction(id))}
            onAddPages={hostname => submit(() => addOrganizationPagesDomainAction(hostname))}
            onRemove={({ id }) => {
                const undo = expect(current => ({ ...current, domains: current.domains.filter(domain => domain.id !== id), pages: current.pages?.id === id ? null : current.pages }))
                void change(() => removeOrganizationDomainAction(id), undo)
            }}
            onSetEmail={domain => submit(() => setOrganizationEmailDomainAction(domain))}
            onCheckEmail={() => void run(EMAIL_DOMAIN_CHECK, checkOrganizationEmailDomainAction)}
            onRemoveEmail={() => {
                const undo = expect(current => ({ ...current, email: { ...current.email, domain: null } }))
                void change(removeOrganizationEmailDomainAction, undo)
            }}
        />
    )
}
