-- Every thread a check-in of the Chief of Staff opened sits under one routine, `Check-in`, as the engine
-- names a check-in: until now each was named after its own title, so its list of conversations showed a
-- routine per check-in. A check-in is known by the notification its run ended with (`metadata.checkin`).
-- The date of a thread stays: touching it would move every old check-in to the top of the list.

alter table public.sessions disable trigger sessions_updated_at;

update public.sessions s
set automation_name = 'Check-in'
from public.agents a
where a.id = s.agent_id
  and a.kind = 'foreman'
  and s.kind = 'thread'
  and s.source = 'schedule'
  and s.automation_name is distinct from 'Check-in'
  and exists (
      select 1
      from public.notifications n
      where n.agent_id = s.agent_id
        and n.engine_session_id = s.engine_session_id
        and n.metadata ? 'checkin'
  );

alter table public.sessions enable trigger sessions_updated_at;
