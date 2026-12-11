-- The Rewind a workspace chose to make public (RER-960): the story of its year as the public page
-- shows it, frozen when a member shares it, and the slug of that page. Both null while it is not
-- shared, and set back to null when it is taken down. The memory of the year never goes in it.
alter table public.workspaces add column if not exists rewind_share jsonb;
alter table public.workspaces add column if not exists rewind_share_slug text;

create unique index if not exists workspaces_rewind_share_slug_key on public.workspaces (rewind_share_slug);

-- Public by choice, like the page itself: the browser may read them.
grant select (rewind_share, rewind_share_slug) on table public.workspaces to anon, authenticated;
