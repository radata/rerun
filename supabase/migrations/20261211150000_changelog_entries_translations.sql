-- The What's new speaks the language of the interface (RER-1010). English stays the source an entry
-- is written in; each announcement carries its translations next to it, one per locale of the app:
-- { "<locale>": { "title", "body_md", "image_alt", "source" } }, where `source` is the hash of the
-- English the translation was made from, so an English text corrected later falls back to English
-- until it is translated again, never to an outdated translation.
alter table public.changelog_entries
    add column if not exists translations jsonb not null default '{}'::jsonb;
