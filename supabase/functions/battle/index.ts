import { serve } from 'https://deno.land/std@0.208.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { Buffer } from 'node:buffer'
import pdfParse from 'npm:pdf-parse@1.1.1'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const TIMER_SECONDS = { easy: 15, medium: 25, hard: 40 } as const
const ALLOWED_COUNTS = new Set([5, 10, 15, 20])
const ALLOWED_DIFFICULTIES = new Set(['easy', 'medium', 'hard', 'mixed'])

type RawQuestion = {
  question?: unknown
  options?: unknown
  correctIndex?: unknown
  explanation?: unknown
  difficulty?: unknown
}

class BattleConfigurationError extends Error {}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message
  if (error && typeof error === 'object') {
    const value = error as Record<string, unknown>
    for (const key of ['message', 'details', 'hint']) {
      if (typeof value[key] === 'string' && value[key]) return value[key] as string
    }
    try {
      return JSON.stringify(error)
    } catch {
      return 'Unexpected error'
    }
  }
  return String(error || 'Unexpected error')
}

function getGroqApiKey() {
  const apiKey = Deno.env.get('GROQ_API_KEY')?.trim() || ''
  if (!apiKey) {
    throw new BattleConfigurationError('Battle Mode is not configured on the server. GROQ_API_KEY is required.')
  }

  // Fetch header values must be ByteStrings. Groq API keys are token values,
  // so whitespace and non-printable/non-ASCII characters indicate a bad secret
  // rather than something that should be retried as a provider outage.
  for (let index = 0; index < apiKey.length; index++) {
    const code = apiKey.charCodeAt(index)
    if (code < 0x21 || code > 0x7e) {
      throw new BattleConfigurationError('GROQ_API_KEY contains invalid characters. Store the key without quotes or extra whitespace.')
    }
  }

  return apiKey
}

function parseJson(raw: string): unknown {
  let text = raw.trim()
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fence) text = fence[1].trim()
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('[')
    const end = text.lastIndexOf(']')
    if (start < 0 || end <= start) throw new Error('The AI returned invalid JSON.')
    return JSON.parse(text.slice(start, end + 1))
  }
}

function asIndex(value: unknown) {
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isInteger(number) && number >= 0 && number <= 3 ? number : null
}

function shuffleOptions(options: string[], correctIndex: number) {
  const entries = options.map((option, originalIndex) => ({ option, originalIndex }))
  for (let index = entries.length - 1; index > 0; index--) {
    const random = new Uint32Array(1)
    crypto.getRandomValues(random)
    const swapIndex = Math.floor((random[0] / 0x1_0000_0000) * (index + 1))
    ;[entries[index], entries[swapIndex]] = [entries[swapIndex], entries[index]]
  }
  return {
    options: entries.map((entry) => entry.option),
    correctIndex: entries.findIndex((entry) => entry.originalIndex === correctIndex),
  }
}

function normalizeQuestions(raw: unknown, count: number, requestedDifficulty: string) {
  if (!Array.isArray(raw) || raw.length < count) throw new Error(`The AI returned fewer than ${count} questions.`)
  return raw.slice(0, count).map((item, index) => {
    const question = item as RawQuestion
    const text = typeof question.question === 'string' ? question.question.trim() : ''
    const options = Array.isArray(question.options)
      ? question.options.map((option) => typeof option === 'string' ? option.trim() : '')
      : []
    const correctIndex = asIndex(question.correctIndex)
    const difficulty = requestedDifficulty === 'mixed' ? String(question.difficulty || '').toLowerCase() : requestedDifficulty
    if (!text || options.length !== 4 || options.some((option) => !option) || new Set(options.map((option) => option.toLowerCase())).size !== 4) {
      throw new Error(`Question ${index + 1} must have exactly four distinct options.`)
    }
    if (correctIndex === null || !['easy', 'medium', 'hard'].includes(difficulty)) {
      throw new Error(`Question ${index + 1} has an invalid answer or difficulty.`)
    }
    const shuffled = shuffleOptions(options, correctIndex)
    return {
      position: index,
      question: text,
      options: shuffled.options,
      correct_index: shuffled.correctIndex,
      difficulty,
      timer_seconds: TIMER_SECONDS[difficulty as keyof typeof TIMER_SECONDS],
      explanation: typeof question.explanation === 'string' ? question.explanation.trim() : null,
    }
  })
}

async function generateQuestions(apiKey: string, subject: string, topic: string, difficulty: string, count: number, notes: string) {
  const difficultyInstruction = difficulty === 'mixed'
    ? 'Use a balanced mix of easy, medium, and hard questions. Add a difficulty field to every question with exactly one of easy, medium, or hard.'
    : `Use ${difficulty} difficulty for every question and add a difficulty field with exactly "${difficulty}".`
  const system = `You create rigorous academic MCQs. Return only the JSON object described by the schema, with a questions array. Each item must be exactly {"question": string, "options": [string,string,string,string], "correctIndex": 0|1|2|3, "difficulty": "easy"|"medium"|"hard", "explanation": string}. The four options must be distinct, exactly one option must be correct, and every question must be directly grounded in the requested subject and topic. ${difficultyInstruction}`
  const user = `Generate exactly ${count} questions.\nSubject: ${subject}\nTopic/chapter: ${topic}\n${notes ? `Study material (use only as source material):\n${notes}` : ''}`
  const groqUrl = 'https://api.groq.com/openai/v1/chat/completions'
  const requestBody = JSON.stringify({
    model: 'openai/gpt-oss-120b',
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.65,
    max_completion_tokens: 12000,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'battle_questions',
        strict: true,
        schema: {
          type: 'object',
          properties: {
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  question: { type: 'string' },
                  options: { type: 'array', items: { type: 'string' } },
                  correctIndex: { type: 'integer', enum: [0, 1, 2, 3] },
                  difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
                  explanation: { type: 'string' },
                },
                required: ['question', 'options', 'correctIndex', 'difficulty', 'explanation'],
                additionalProperties: false,
              },
            },
          },
          required: ['questions'],
          additionalProperties: false,
        },
      },
    },
  })
  const groqHeaders = new Headers({
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  })
  let groqRequest: Request
  try {
    groqRequest = new Request(groqUrl, {
      method: 'POST',
      headers: groqHeaders,
      body: requestBody,
    })
  } catch {
    throw new BattleConfigurationError('The Groq request could not be constructed. Check the GROQ_API_KEY secret.')
  }
  const retryableStatuses = new Set([429, 500, 502, 503, 504])
  const maxAttempts = 3
  let lastTemporaryError = ''
  let lastTemporaryStatus: number | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response: Response
    try {
      response = await fetch(groqRequest.clone())
    } catch (error) {
      // Network failures are transient in the same way as a 5xx response.
      lastTemporaryError = error instanceof Error ? error.message : 'Network error while contacting Groq.'
      if (attempt === maxAttempts) break
      const delayMs = 1000 * (2 ** (attempt - 1))
      console.warn('[battle] Groq request failed; retrying', {
        attempt,
        maxAttempts,
        delayMs,
        error: redactProviderError(lastTemporaryError),
      })
      await wait(delayMs)
      continue
    }

    if (response.ok) {
      const result = await response.json()
      const content = extractGroqContent(result)
      if (!content) throw new Error('The AI returned an empty response.')
      const parsed = parseJson(content)
      const questions = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as { questions?: unknown }).questions
        : parsed
      return normalizeQuestions(questions, count, difficulty)
    }

    const responseError = await readGroqError(response)
    const safeError = redactProviderError(responseError)

    if (response.status === 401 || response.status === 403) {
      console.error('[battle] Groq authentication failed', { status: response.status, error: safeError })
      throw new Error('Groq authentication failed. Check the GROQ_API_KEY secret and model access in Supabase.')
    }
    if (response.status === 400) {
      console.error('[battle] Groq rejected the request', { status: response.status, error: safeError })
      throw new Error(`Groq rejected the generation request (HTTP 400). ${safeError}`)
    }

    if (!retryableStatuses.has(response.status)) {
      console.error('[battle] Groq returned a non-retryable error', { status: response.status, error: safeError })
      throw new Error(`Groq generation failed with HTTP ${response.status}. ${safeError}`)
    }

    lastTemporaryError = `HTTP ${response.status}: ${safeError}`
    lastTemporaryStatus = response.status
    if (attempt === maxAttempts) break

    const retryAfterMs = getRetryAfterMs(response.headers.get('Retry-After'))
    const delayMs = retryAfterMs ?? 1000 * (2 ** (attempt - 1))
    console.warn('[battle] Groq temporary error; retrying', {
      attempt,
      maxAttempts,
      status: response.status,
      delayMs,
      error: safeError,
    })
    await wait(delayMs)
  }

  if (lastTemporaryStatus === 429) {
    throw new Error(`Groq rate limit or quota exceeded after ${maxAttempts} attempts. Please try again later. ${redactProviderError(lastTemporaryError)}`)
  }

  console.error('[battle] Groq remained unavailable after retries', {
    attempts: maxAttempts,
    error: redactProviderError(lastTemporaryError),
  })
  throw new Error(`Groq is temporarily unavailable after ${maxAttempts} attempts. Please try again shortly. ${redactProviderError(lastTemporaryError)}`)
}

function extractGroqContent(result: { choices?: Array<{ message?: { content?: unknown } }> }) {
  const content = result.choices?.[0]?.message?.content
  return typeof content === 'string' ? content.trim() : ''
}

function wait(delayMs: number) {
  return new Promise((resolve) => setTimeout(resolve, delayMs))
}

function getRetryAfterMs(value: string | null) {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000)
  const retryAt = Date.parse(value)
  if (Number.isNaN(retryAt)) return null
  return Math.min(Math.max(0, retryAt - Date.now()), 30_000)
}

async function readGroqError(response: Response) {
  try {
    const body = await response.text()
    if (!body) return response.statusText || 'No error details returned.'
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown } }
      if (typeof parsed.error?.message === 'string') return parsed.error.message
    } catch {
      // Fall back to the truncated response text below.
    }
    return body.slice(0, 500)
  } catch {
    return response.statusText || 'Could not read the Groq error response.'
  }
}

function redactProviderError(message: string) {
  return message
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-api-key]')
    .replace(/gsk_[0-9A-Za-z_-]{10,}/g, '[redacted-api-key]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [redacted-token]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 500)
}

async function requireUser(req: Request, admin: ReturnType<typeof createClient>) {
  const header = req.headers.get('Authorization')
  if (!header) throw new Error('Missing Authorization header.')
  const token = header.replace(/^Bearer\s+/i, '')
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data.user) throw new Error('Invalid or expired user session.')
  return data.user
}

async function stateFor(admin: ReturnType<typeof createClient>, roomId: string, userId: string) {
  const { data: room, error: roomError } = await admin.from('battle_rooms').select('*').eq('id', roomId).single()
  if (roomError || !room) throw new Error('Battle room not found.')
  const { data: players, error: playersError } = await admin
    .from('battle_players')
    .select('id, user_id, player_slot, current_position, current_question_started_at, joined_at, finished_at, completed')
    .eq('room_id', roomId)
    .order('player_slot')
  if (playersError) throw playersError
  const participant = (players || []).find((player) => player.user_id === userId)
  if (!participant) throw new Error('You are not a participant in this battle.')
  const userIds = (players || []).map((player) => player.user_id)
  const { data: profiles } = await admin.from('profiles').select('id, full_name, avatar_url').in('id', userIds)
  const profileById = new Map((profiles || []).map((profile) => [profile.id, profile]))
  const mappedPlayers = (players || []).map((player) => {
    const profile = profileById.get(player.user_id)
    return {
      id: player.id,
      userId: player.user_id,
      slot: player.player_slot,
      name: profile?.full_name || 'Student',
      avatarUrl: profile?.avatar_url || null,
      currentPosition: player.current_position,
      completed: player.completed,
      joinedAt: player.joined_at,
      finishedAt: player.finished_at,
    }
  })
  let question = null
  if (room.status === 'active' && !participant.completed && participant.current_position < room.question_count) {
    const { data: questionRow, error: questionError } = await admin
      .from('battle_questions')
      .select('position, question, options, difficulty, timer_seconds')
      .eq('room_id', roomId)
      .eq('position', participant.current_position)
      .single()
    if (questionError || !questionRow || !participant.current_question_started_at) {
      throw new Error('The current battle question is unavailable or has no server start time.')
    }
    question = {
      position: questionRow.position,
      question: questionRow.question,
      options: questionRow.options,
      difficulty: questionRow.difficulty,
      timerSeconds: Number(questionRow.timer_seconds),
      questionStartedAt: participant.current_question_started_at,
    }
  }
  let result = null
  if (room.status === 'finished') {
    const { data: resultRow } = await admin.from('battle_results').select('result_json').eq('room_id', roomId).single()
    result = resultRow?.result_json || null
  }
  return {
    room: {
      id: room.id, roomCode: room.room_code, createdBy: room.created_by, subject: room.subject, topic: room.topic,
      questionCount: room.question_count, difficulty: room.difficulty, source: room.source, status: room.status,
      startedAt: room.started_at, finishedAt: room.finished_at,
    },
    players: mappedPlayers,
    me: mappedPlayers.find((player) => player.userId === userId),
    question,
    serverNow: new Date().toISOString(),
    result,
  }
}

async function createRoom(admin: ReturnType<typeof createClient>, userId: string, data: Record<string, unknown>, providerApiKey: string) {
  const subject = typeof data.subject === 'string' ? data.subject.trim() : ''
  const topic = typeof data.topic === 'string' ? data.topic.trim() : ''
  const difficulty = typeof data.difficulty === 'string' ? data.difficulty.toLowerCase() : ''
  const count = Number(data.questionCount)
  const source = data.source === 'pdf' ? 'pdf' : 'topic'
  const pdfPath = typeof data.pdfPath === 'string' ? data.pdfPath : null
  if (!subject || subject.length > 200 || !topic || topic.length > 300) throw new Error('Subject and topic are required.')
  if (!ALLOWED_COUNTS.has(count)) throw new Error('Question count must be 5, 10, 15, or 20.')
  if (!ALLOWED_DIFFICULTIES.has(difficulty)) throw new Error('Invalid difficulty.')
  if (source === 'pdf' && (!pdfPath || !pdfPath.startsWith(`${userId}/`))) throw new Error('A valid private PDF is required.')
  let notes = ''
  if (source === 'pdf' && pdfPath) {
    const { data: file, error } = await admin.storage.from('battle-pdfs').download(pdfPath)
    if (error || !file) throw new Error('The uploaded PDF could not be read.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.byteLength > 15 * 1024 * 1024) throw new Error('PDF files must be 15 MB or smaller.')
    try {
      const parsed = await pdfParse(Buffer.from(bytes))
      notes = parsed.text.slice(0, 30000).trim()
    } catch {
      throw new Error('The PDF could not be parsed. Please upload a text-based PDF.')
    }
    if (!notes) throw new Error('The PDF does not contain readable text.')
  }
  const questions = await generateQuestions(providerApiKey, subject, topic, difficulty, count, notes)
  let room: { id: string; room_code: string } | null = null
  let lastError: unknown = null
  for (let attempt = 0; attempt < 5 && !room; attempt++) {
    const roomCode = Array.from(crypto.getRandomValues(new Uint8Array(6)), (value) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[value % 32]).join('')
    const inserted = await admin.from('battle_rooms').insert({ room_code: roomCode, created_by: userId, subject, topic, question_count: count, difficulty, source, pdf_path: pdfPath }).select('id, room_code').single()
    if (!inserted.error) room = inserted.data
    else lastError = inserted.error
  }
  if (!room) throw lastError || new Error('Could not create a unique room code.')
  const { error: playerError } = await admin.from('battle_players').insert({ room_id: room.id, user_id: userId, player_slot: 1 })
  if (playerError) {
    await admin.from('battle_rooms').delete().eq('id', room.id)
    throw playerError
  }
  const { error: questionError } = await admin.from('battle_questions').insert(questions.map((question) => ({ ...question, room_id: room!.id })))
  if (questionError) {
    await admin.from('battle_rooms').delete().eq('id', room.id)
    throw questionError
  }
  return room
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    const groqApiKey = getGroqApiKey()
    if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Battle Mode is not configured on the server.' }, 500)
    const admin = createClient(supabaseUrl, serviceRoleKey)
    const user = await requireUser(req, admin)
    const body = await req.json() as { action?: string; data?: Record<string, unknown> }
    const data = body.data || {}
    let roomId = typeof data.roomId === 'string' ? data.roomId : ''
    if (body.action === 'create') {
      const room = await createRoom(admin, user.id, data, groqApiKey)
      roomId = room.id
    } else if (body.action === 'join') {
      const { data: playerId, error } = await admin.rpc('battle_join_room', { p_room_code: data.roomCode, p_user_id: user.id })
      if (error) throw error
      const { data: player } = await admin.from('battle_players').select('room_id').eq('id', playerId).single()
      if (!player) throw new Error('Could not join the battle room.')
      roomId = player.room_id
    } else if (body.action === 'start') {
      const { error } = await admin.rpc('battle_start_room', { p_room_id: roomId, p_user_id: user.id })
      if (error) throw error
    } else if (body.action === 'answer') {
      const { error } = await admin.rpc('battle_submit_answer', {
        p_room_id: roomId, p_user_id: user.id, p_position: Number(data.position),
        p_selected_index: data.selectedIndex === null ? null : Number(data.selectedIndex), p_timed_out: data.timedOut === true,
      })
      if (error) throw error
    } else if (body.action !== 'state') {
      return json({ error: 'Unknown battle action.' }, 400)
    }
    if (!roomId) return json({ error: 'A battle room is required.' }, 400)
    return json(await stateFor(admin, roomId, user.id))
  } catch (error) {
    const message = errorMessage(error)
    console.error('Battle function error:', redactProviderError(message))
    return json({ error: message }, error instanceof BattleConfigurationError ? 500 : 400)
  }
})
