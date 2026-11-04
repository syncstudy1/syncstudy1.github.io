-- SyncStudy Battle Mode
-- All state-changing operations are performed by the battle Edge Function or
-- the security-definer functions below. Correct answers are never selectable
-- by the authenticated client role.

CREATE TABLE IF NOT EXISTS public.battle_rooms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code       text NOT NULL UNIQUE CHECK (room_code ~ '^[A-Z0-9]{6}$'),
  created_by      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  subject         text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  topic           text NOT NULL CHECK (char_length(topic) BETWEEN 1 AND 300),
  question_count  integer NOT NULL CHECK (question_count IN (5, 10, 15, 20)),
  difficulty      text NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard', 'mixed')),
  source          text NOT NULL CHECK (source IN ('topic', 'pdf')),
  pdf_path        text,
  status          text NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby', 'active', 'finished', 'expired', 'cancelled')),
  started_at      timestamptz,
  finished_at     timestamptz,
  expires_at      timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((source = 'pdf' AND pdf_path IS NOT NULL) OR source = 'topic')
);

CREATE TABLE IF NOT EXISTS public.battle_players (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id                   uuid NOT NULL REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  user_id                   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  player_slot               smallint NOT NULL CHECK (player_slot IN (1, 2)),
  current_position          integer NOT NULL DEFAULT 0 CHECK (current_position >= 0),
  current_question_started_at timestamptz,
  joined_at                 timestamptz NOT NULL DEFAULT now(),
  finished_at               timestamptz,
  completed                 boolean NOT NULL DEFAULT false,
  UNIQUE (room_id, user_id),
  UNIQUE (room_id, player_slot)
);

CREATE TABLE IF NOT EXISTS public.battle_questions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id        uuid NOT NULL REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  position       integer NOT NULL CHECK (position >= 0),
  question       text NOT NULL,
  options        jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) = 4),
  correct_index  smallint NOT NULL CHECK (correct_index BETWEEN 0 AND 3),
  difficulty     text NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  timer_seconds  integer NOT NULL CHECK (timer_seconds IN (15, 25, 40)),
  explanation    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, position)
);

CREATE TABLE IF NOT EXISTS public.battle_answers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id        uuid NOT NULL REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  player_id      uuid NOT NULL REFERENCES public.battle_players(id) ON DELETE CASCADE,
  question_id    uuid NOT NULL REFERENCES public.battle_questions(id) ON DELETE CASCADE,
  selected_index smallint CHECK (selected_index BETWEEN 0 AND 3),
  timed_out      boolean NOT NULL DEFAULT false,
  is_correct     boolean NOT NULL DEFAULT false,
  score          smallint NOT NULL DEFAULT 0 CHECK (score IN (0, 1)),
  elapsed_ms     integer NOT NULL DEFAULT 0 CHECK (elapsed_ms >= 0),
  submitted_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (player_id, question_id),
  CHECK (selected_index IS NOT NULL OR timed_out = true)
);

CREATE TABLE IF NOT EXISTS public.battle_results (
  room_id       uuid PRIMARY KEY REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  winner_slot   smallint CHECK (winner_slot IN (1, 2)),
  result_json   jsonb NOT NULL,
  finalized_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS battle_players_user_idx ON public.battle_players(user_id);
CREATE INDEX IF NOT EXISTS battle_questions_room_position_idx ON public.battle_questions(room_id, position);
CREATE INDEX IF NOT EXISTS battle_answers_room_player_idx ON public.battle_answers(room_id, player_id);

ALTER TABLE public.battle_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_results ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_battle_participant(p_room_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.battle_players
    WHERE room_id = p_room_id AND user_id = p_user_id
  );
$$;

DROP POLICY IF EXISTS battle_rooms_participant_select ON public.battle_rooms;
CREATE POLICY battle_rooms_participant_select ON public.battle_rooms FOR SELECT
  USING (public.is_battle_participant(id));

DROP POLICY IF EXISTS battle_players_participant_select ON public.battle_players;
CREATE POLICY battle_players_participant_select ON public.battle_players FOR SELECT
  USING (public.is_battle_participant(room_id));

DROP POLICY IF EXISTS battle_results_participant_select ON public.battle_results;
CREATE POLICY battle_results_participant_select ON public.battle_results FOR SELECT
  USING (public.is_battle_participant(room_id));

GRANT SELECT ON public.battle_rooms, public.battle_players, public.battle_results TO authenticated;
REVOKE ALL ON public.battle_questions, public.battle_answers FROM anon, authenticated;

-- Private PDF bucket. Files are stored under <user-id>/<uuid>.pdf.
INSERT INTO storage.buckets (id, name, public)
VALUES ('battle-pdfs', 'battle-pdfs', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS battle_pdf_insert_own_folder ON storage.objects;
CREATE POLICY battle_pdf_insert_own_folder ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'battle-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS battle_pdf_select_own_folder ON storage.objects;
CREATE POLICY battle_pdf_select_own_folder ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'battle-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE OR REPLACE FUNCTION public.battle_join_room(p_room_code text, p_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.battle_rooms%ROWTYPE;
  v_player_id uuid;
  v_count integer;
BEGIN
  SELECT * INTO v_room FROM public.battle_rooms
  WHERE room_code = upper(trim(p_room_code)) FOR UPDATE;
  IF NOT FOUND OR v_room.expires_at <= now() OR v_room.status <> 'lobby' THEN
    RAISE EXCEPTION 'This room is no longer available.' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*) INTO v_count FROM public.battle_players WHERE room_id = v_room.id;
  IF EXISTS (SELECT 1 FROM public.battle_players WHERE room_id = v_room.id AND user_id = p_user_id) THEN
    SELECT id INTO v_player_id FROM public.battle_players WHERE room_id = v_room.id AND user_id = p_user_id;
    RETURN v_player_id;
  END IF;
  IF v_count >= 2 THEN RAISE EXCEPTION 'This battle room is full.' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO public.battle_players (room_id, user_id, player_slot)
  VALUES (v_room.id, p_user_id, 2)
  RETURNING id INTO v_player_id;
  RETURN v_player_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.battle_start_room(p_room_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_room public.battle_rooms%ROWTYPE; v_count integer;
BEGIN
  SELECT * INTO v_room FROM public.battle_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.created_by <> p_user_id THEN RAISE EXCEPTION 'Only the room creator can start this battle.'; END IF;
  SELECT count(*) INTO v_count FROM public.battle_players WHERE room_id = p_room_id;
  IF v_count <> 2 OR v_room.status <> 'lobby' THEN RAISE EXCEPTION 'Both players must join before the battle starts.'; END IF;
  UPDATE public.battle_rooms SET status = 'active', started_at = now() WHERE id = p_room_id;
  UPDATE public.battle_players SET current_position = 0, current_question_started_at = now()
  WHERE room_id = p_room_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.battle_submit_answer(
  p_room_id uuid, p_user_id uuid, p_position integer, p_selected_index integer, p_timed_out boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.battle_rooms%ROWTYPE;
  v_player public.battle_players%ROWTYPE;
  v_question public.battle_questions%ROWTYPE;
  v_elapsed integer;
  v_timed_out boolean := p_timed_out;
  v_correct boolean := false;
  v_finished boolean := false;
  v_room_finished boolean := false;
  v_result jsonb;
  v_completed integer;
BEGIN
  SELECT * INTO v_room FROM public.battle_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'active' THEN RAISE EXCEPTION 'This battle is not active.'; END IF;
  SELECT * INTO v_player FROM public.battle_players WHERE room_id = p_room_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not a participant in this battle.'; END IF;
  IF v_player.completed THEN RETURN jsonb_build_object('accepted', false, 'finished', true, 'room_finished', v_room.status = 'finished'); END IF;
  IF p_position <> v_player.current_position THEN RAISE EXCEPTION 'That question is no longer current.'; END IF;
  SELECT * INTO v_question FROM public.battle_questions WHERE room_id = p_room_id AND position = p_position;
  IF NOT FOUND THEN RAISE EXCEPTION 'Question not found.'; END IF;
  v_elapsed := GREATEST(0, floor(extract(epoch FROM (now() - COALESCE(v_player.current_question_started_at, now()))) * 1000)::integer);
  IF now() > COALESCE(v_player.current_question_started_at, now()) + make_interval(secs => v_question.timer_seconds) THEN
    v_timed_out := true;
  END IF;
  IF NOT v_timed_out AND (p_selected_index IS NULL OR p_selected_index NOT BETWEEN 0 AND 3) THEN
    RAISE EXCEPTION 'A valid option is required.';
  END IF;
  v_correct := NOT v_timed_out AND p_selected_index = v_question.correct_index;
  INSERT INTO public.battle_answers (room_id, player_id, question_id, selected_index, timed_out, is_correct, score, elapsed_ms)
  VALUES (p_room_id, v_player.id, v_question.id, CASE WHEN v_timed_out THEN NULL ELSE p_selected_index::smallint END,
          v_timed_out, v_correct, CASE WHEN v_correct THEN 1 ELSE 0 END, v_elapsed)
  ON CONFLICT (player_id, question_id) DO NOTHING;
  IF v_player.current_position + 1 >= v_room.question_count THEN
    UPDATE public.battle_players SET completed = true, finished_at = now(), current_position = v_room.question_count,
      current_question_started_at = NULL WHERE id = v_player.id;
    v_finished := true;
  ELSE
    UPDATE public.battle_players SET current_position = current_position + 1, current_question_started_at = now()
    WHERE id = v_player.id;
  END IF;
  SELECT count(*) INTO v_completed FROM public.battle_players WHERE room_id = p_room_id AND completed;
  IF v_completed = 2 AND NOT EXISTS (SELECT 1 FROM public.battle_results WHERE room_id = p_room_id) THEN
    v_result := public.battle_build_result(p_room_id);
    INSERT INTO public.battle_results (room_id, winner_slot, result_json)
    VALUES (p_room_id, NULLIF((v_result->>'winnerSlot')::smallint, 0), v_result);
    UPDATE public.battle_rooms SET status = 'finished', finished_at = now() WHERE id = p_room_id;
    v_room_finished := true;
  END IF;
  RETURN jsonb_build_object('accepted', true, 'timed_out', v_timed_out, 'correct', v_correct,
    'finished', v_finished, 'room_finished', v_room_finished);
END;
$$;

CREATE OR REPLACE FUNCTION public.battle_build_result(p_room_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_p1 public.battle_players%ROWTYPE; v_p2 public.battle_players%ROWTYPE;
  v_s1 integer; v_s2 integer; v_json jsonb;
BEGIN
  SELECT * INTO v_p1 FROM public.battle_players WHERE room_id = p_room_id AND player_slot = 1;
  SELECT * INTO v_p2 FROM public.battle_players WHERE room_id = p_room_id AND player_slot = 2;
  SELECT COALESCE(sum(score), 0) INTO v_s1 FROM public.battle_answers WHERE player_id = v_p1.id;
  SELECT COALESCE(sum(score), 0) INTO v_s2 FROM public.battle_answers WHERE player_id = v_p2.id;
  SELECT jsonb_build_object(
    'winnerSlot', CASE WHEN v_s1 > v_s2 THEN 1 WHEN v_s2 > v_s1 THEN 2 ELSE 0 END,
    'players', jsonb_build_object(
      '1', public.battle_player_stats(v_p1.id, v_p1.finished_at, (SELECT started_at FROM public.battle_rooms WHERE id = p_room_id), (SELECT count(*) FROM public.battle_questions WHERE room_id = p_room_id)),
      '2', public.battle_player_stats(v_p2.id, v_p2.finished_at, (SELECT started_at FROM public.battle_rooms WHERE id = p_room_id), (SELECT count(*) FROM public.battle_questions WHERE room_id = p_room_id))
    ),
    'questions', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'position', q.position, 'question', q.question, 'options', q.options, 'correctIndex', q.correct_index,
      'player1', jsonb_build_object('selectedIndex', a1.selected_index, 'timedOut', COALESCE(a1.timed_out, true), 'correct', COALESCE(a1.is_correct, false)),
      'player2', jsonb_build_object('selectedIndex', a2.selected_index, 'timedOut', COALESCE(a2.timed_out, true), 'correct', COALESCE(a2.is_correct, false)),
      'bothIncorrect', NOT COALESCE(a1.is_correct, false) AND NOT COALESCE(a2.is_correct, false)
    ) ORDER BY q.position) FROM public.battle_questions q
      LEFT JOIN public.battle_answers a1 ON a1.question_id = q.id AND a1.player_id = v_p1.id
      LEFT JOIN public.battle_answers a2 ON a2.question_id = q.id AND a2.player_id = v_p2.id
      WHERE q.room_id = p_room_id), '[]'::jsonb)
  ) INTO v_json;
  RETURN v_json;
END;
$$;

CREATE OR REPLACE FUNCTION public.battle_player_stats(p_player_id uuid, p_finished_at timestamptz, p_started_at timestamptz, p_total integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_correct integer; v_answered integer; v_time bigint; v_completion bigint;
BEGIN
  SELECT count(*) FILTER (WHERE is_correct), count(*) FILTER (WHERE selected_index IS NOT NULL), COALESCE(sum(elapsed_ms), 0)
  INTO v_correct, v_answered, v_time FROM public.battle_answers WHERE player_id = p_player_id;
  v_completion := GREATEST(0, floor(extract(epoch FROM (COALESCE(p_finished_at, now()) - COALESCE(p_started_at, p_finished_at, now()))) * 1000)::bigint);
  RETURN jsonb_build_object('score', v_correct, 'correct', v_correct, 'incorrect', GREATEST(0, v_answered - v_correct),
    'unanswered', GREATEST(0, p_total - v_answered), 'accuracy', CASE WHEN p_total = 0 THEN 0 ELSE round(v_correct::numeric * 100 / p_total, 1) END,
    'totalTimeMs', v_completion, 'averageTimeMs', CASE WHEN p_total = 0 THEN 0 ELSE round(v_time::numeric / p_total, 0) END,
    'answerTimeMs', v_time,
    'finishedAt', p_finished_at);
END;
$$;

REVOKE ALL ON FUNCTION public.battle_join_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.battle_start_room(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.battle_submit_answer(uuid, uuid, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.battle_build_result(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.battle_player_stats(uuid, timestamptz, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_battle_participant(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.battle_join_room(text, uuid), public.battle_start_room(uuid, uuid), public.battle_submit_answer(uuid, uuid, integer, integer, boolean) TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.battle_rooms;
ALTER PUBLICATION supabase_realtime ADD TABLE public.battle_players;
ALTER PUBLICATION supabase_realtime ADD TABLE public.battle_results;
