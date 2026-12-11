import type { DnsRecord } from '@/components/domains/DnsRecordFields'

export type PageDomainStatus = 'pending' | 'active' | 'lost'

type PageDomainProblem = 'noRecord' | 'elsewhere' | 'noToken' | 'taken' | 'lookupFailed'

// `lost`: it stopped pointing here, and its page is back on its usual address.
export type PageDomain = { hostname: string; status: PageDomainStatus; problem: PageDomainProblem | null; records: DnsRecord[]; lastCheckedAt: string | null }

// A domain of the workspace and the page it opens: none once that page was unpublished.
export type WorkspaceDomain = { id: string; domain: PageDomain; page: { slug: string; title: string; defaultHostname: string | null } | null }
