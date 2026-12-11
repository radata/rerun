-- A domain of a workspace's own that opens one of its published pages, instead of
-- `<slug>.<publish host>`. The page is its row, not its slug: a page published again keeps its row,
-- and one unpublished leaves the domain set up, waiting for another page.
create table public.published_domains (
    id uuid primary key default gen_random_uuid(),
    workspace_id bigint not null references public.workspaces(id) on delete cascade,
    published_file_id uuid references public.published_files(id) on delete set null,
    -- Lowercase, in ASCII (punycode), without a port, a path nor a trailing dot.
    hostname text not null check (hostname = lower(hostname) and char_length(hostname) between 3 and 253 and hostname ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
    -- `active` alone is served. An `error` was served once, and its DNS stopped pointing here.
    status text not null default 'pending' check (status in ('pending', 'active', 'error')),
    verification_token text not null,
    -- What the last check found wrong, as a code the Brain words.
    problem text,
    -- Since when an active domain no longer points here: the page goes back to its shared address at
    -- once, the domain stays served for a day.
    failing_since timestamptz,
    verified_at timestamptz,
    last_checked_at timestamptz,
    created_at timestamptz not null default now(),
    unique (workspace_id, hostname)
);

-- The first to prove a domain has it. One domain per page: a page has a single address of its own.
create unique index published_domains_active_uniq on public.published_domains (hostname) where status = 'active';
create unique index published_domains_one_per_page on public.published_domains (published_file_id) where published_file_id is not null;
create index published_domains_status_idx on public.published_domains (status, last_checked_at);
create index published_domains_workspace_idx on public.published_domains (workspace_id);

alter table public.published_domains enable row level security;
revoke all on table public.published_domains from anon, authenticated;
grant all on table public.published_domains to service_role;

create policy two_step_required on public.published_domains as restrictive for all to authenticated
    using (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2')
    with check (coalesce((select auth.jwt()) -> 'app_metadata' ->> 'two_step', 'false') <> 'true' or (select auth.jwt()) ->> 'aal' = 'aal2');
