-- A backup that came out empty or far smaller than the one before it (RER-979: a coworker's `rm -rf /*`
-- left a 24 KB backup behind a 25 GB one). It is kept and restorable, but it is not a good one: the
-- last good backup is copied aside so it outlives it, and the team is told.
alter type public.workspace_backup_status add value if not exists 'suspect';
