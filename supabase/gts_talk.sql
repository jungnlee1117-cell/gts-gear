-- GTS 톡: 지정된 대표 계정과 각 선생님 사이의 비공개 대화.
-- 운영 DB에 적용하기 전에 대표 계정을 확인하고 접근 정책을 검토하세요.
create table if not exists public.gts_talk_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.teachers(id),
  recipient_id uuid not null references public.teachers(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (sender_id <> recipient_id),
  check (sender_id = '252756b8-8ba6-4701-a41f-812b5f5b6a8c'::uuid or recipient_id = '252756b8-8ba6-4701-a41f-812b5f5b6a8c'::uuid)
);
create index if not exists gts_talk_recipient_created_idx on public.gts_talk_messages (recipient_id, created_at desc);
create index if not exists gts_talk_sender_created_idx on public.gts_talk_messages (sender_id, created_at desc);
alter table public.gts_talk_messages enable row level security;
revoke all on public.gts_talk_messages from anon, authenticated;
grant select on public.gts_talk_messages to authenticated;
grant insert (sender_id, recipient_id, body) on public.gts_talk_messages to authenticated;
drop policy if exists gts_talk_select on public.gts_talk_messages;
create policy gts_talk_select on public.gts_talk_messages for select to authenticated
  using (auth.uid() = sender_id or auth.uid() = recipient_id);
drop policy if exists gts_talk_insert on public.gts_talk_messages;
create policy gts_talk_insert on public.gts_talk_messages for insert to authenticated
  with check (sender_id = auth.uid() and exists (select 1 from public.teachers t where t.id = recipient_id));
create or replace function public.gts_talk_mark_read(other_user uuid)
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.gts_talk_messages set read_at = now()
  where recipient_id = auth.uid() and sender_id = other_user and read_at is null;
$$;
revoke all on function public.gts_talk_mark_read(uuid) from public, anon;
grant execute on function public.gts_talk_mark_read(uuid) to authenticated;
