-- Where each open thread stands in the person's tabs, apart from when it was opened: a thread dragged
-- next to General keeps its age, so the oldest one is still the first closed past the ceiling.
-- The default puts a row written by a hub that does not know the column yet at the end, as before.
alter table public.open_chats add column if not exists position bigint default ((extract(epoch from now()) * 1000)::bigint);

-- Adding the column gave every row the same moment: the tabs keep the order they were opened in.
update public.open_chats set position = (extract(epoch from opened_at) * 1000)::bigint;

alter table public.open_chats alter column position set not null;

create index if not exists open_chats_user_agent_position_idx on public.open_chats (user_id, agent_id, position);
