-- Existing GTS Talk rows remain intact; only the owner can create new notices.
ALTER TABLE public.gts_talk_messages ADD COLUMN IF NOT EXISTS is_notice boolean NOT NULL DEFAULT false;
ALTER TABLE public.gts_talk_messages ADD COLUMN IF NOT EXISTS scheduled_on date;
ALTER TABLE public.gts_talk_messages ADD COLUMN IF NOT EXISTS reminder_read_at timestamptz;
REVOKE INSERT ON public.gts_talk_messages FROM authenticated;
GRANT INSERT (sender_id, recipient_id, body, is_notice, scheduled_on) ON public.gts_talk_messages TO authenticated;
DROP POLICY IF EXISTS gts_talk_insert ON public.gts_talk_messages;
CREATE POLICY gts_talk_insert ON public.gts_talk_messages FOR INSERT TO authenticated
WITH CHECK (sender_id = auth.uid() AND sender_id = '252756b8-8ba6-4701-a41f-812b5f5b6a8c'::uuid AND is_notice = true AND EXISTS (SELECT 1 FROM public.teachers t WHERE t.id = recipient_id));
CREATE OR REPLACE FUNCTION public.gts_notice_confirm(notice_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
 UPDATE public.gts_talk_messages SET
   read_at = COALESCE(read_at, now()),
   reminder_read_at = CASE WHEN scheduled_on IS NOT NULL AND (now() AT TIME ZONE 'Asia/Seoul')::date BETWEEN scheduled_on - 7 AND scheduled_on THEN COALESCE(reminder_read_at, now()) ELSE reminder_read_at END
 WHERE id = notice_id AND recipient_id = auth.uid() AND is_notice = true;
$$;
REVOKE ALL ON FUNCTION public.gts_notice_confirm(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.gts_notice_confirm(uuid) TO authenticated;
-- Retire chat read updates, which must not acknowledge notices implicitly.
REVOKE EXECUTE ON FUNCTION public.gts_talk_mark_read(uuid) FROM authenticated;
