-- An organization may also serve the pages its coworkers publish on a domain of its own
-- (`<slug>.pages.agency.com`): a row of kind `pages` names the parent, every page sits one label
-- under it. It is never the app's: a page could set cookies on its parent domain.
alter table public.organization_domains add column if not exists kind text not null default 'app';

do $$
begin
    if not exists (select 1 from pg_constraint where conname = 'organization_domains_kind_check') then
        alter table public.organization_domains add constraint organization_domains_kind_check check (kind in ('app', 'pages'));
    end if;
end $$;

-- One pages domain per organization: every page of its workspaces is published under it.
create unique index if not exists organization_domains_one_pages on public.organization_domains (organization_id) where kind = 'pages';
