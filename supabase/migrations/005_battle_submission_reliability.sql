-- Battle submission reliability
-- Keeps the room lock and both-player completion gate, while making answer
-- submission idempotent when a client retries after a delayed response.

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
  v_inserted integer;
BEGIN
  -- Serialize every submission for a room. This makes simultaneous final
  -- submissions deterministic and prevents two finalizers racing each other.
  SELECT * INTO v_room FROM public.battle_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Battle room not found.'; END IF;

  SELECT * INTO v_player
  FROM public.battle_players
  WHERE room_id = p_room_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not a participant in this battle.'; END IF;

  -- A response retry can arrive after the other player finalized the room.
  -- The original answer is already committed, so acknowledge it idempotently.
  IF v_room.status = 'finished' AND v_player.completed THEN
    RETURN jsonb_build_object('accepted', true, 'duplicate', true, 'finished', true, 'room_finished', true);
  END IF;
  IF v_room.status <> 'active' THEN RAISE EXCEPTION 'This battle is not active.'; END IF;

  SELECT * INTO v_question
  FROM public.battle_questions
  WHERE room_id = p_room_id AND position = p_position;
  IF NOT FOUND THEN RAISE EXCEPTION 'Question not found.'; END IF;

  -- A lost HTTP response must not cause a saved answer to be reported as a
  -- failure when the client retries the same question.
  IF EXISTS (
    SELECT 1 FROM public.battle_answers
    WHERE player_id = v_player.id AND question_id = v_question.id
  ) THEN
    RETURN jsonb_build_object('accepted', true, 'duplicate', true,
      'finished', v_player.completed, 'room_finished', false);
  END IF;

  IF p_position <> v_player.current_position THEN RAISE EXCEPTION 'That question is no longer current.'; END IF;

  v_elapsed := GREATEST(0, floor(extract(epoch FROM (now() - COALESCE(v_player.current_question_started_at, now()))) * 1000)::integer);
  IF now() > COALESCE(v_player.current_question_started_at, now()) + make_interval(secs => v_question.timer_seconds) THEN
    v_timed_out := true;
  END IF;
  IF NOT v_timed_out AND (p_selected_index IS NULL OR p_selected_index NOT BETWEEN 0 AND 3) THEN
    RAISE EXCEPTION 'A valid option is required.';
  END IF;
  v_correct := NOT v_timed_out AND p_selected_index = v_question.correct_index;

  INSERT INTO public.battle_answers (room_id, player_id, question_id, selected_index, timed_out, is_correct, score, elapsed_ms)
  VALUES (p_room_id, v_player.id, v_question.id,
    CASE WHEN v_timed_out THEN NULL ELSE p_selected_index::smallint END,
    v_timed_out, v_correct, CASE WHEN v_correct THEN 1 ELSE 0 END, v_elapsed)
  ON CONFLICT (player_id, question_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    RETURN jsonb_build_object('accepted', true, 'duplicate', true,
      'finished', v_player.completed, 'room_finished', false);
  END IF;

  IF v_player.current_position + 1 >= v_room.question_count THEN
    UPDATE public.battle_players
    SET completed = true, finished_at = now(), current_position = v_room.question_count,
      current_question_started_at = NULL
    WHERE id = v_player.id;
    v_finished := true;
  ELSE
    UPDATE public.battle_players
    SET current_position = current_position + 1, current_question_started_at = now()
    WHERE id = v_player.id;
  END IF;

  SELECT count(*) INTO v_completed
  FROM public.battle_players
  WHERE room_id = p_room_id AND completed;

  -- The answer insert and player completion update above are committed in the
  -- same transaction as finalization. The room lock makes this run once.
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

REVOKE ALL ON FUNCTION public.battle_submit_answer(uuid, uuid, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.battle_submit_answer(uuid, uuid, integer, integer, boolean) TO service_role;
