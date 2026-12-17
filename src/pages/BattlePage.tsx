import * as React from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { STANDARD_SUBJECTS } from '@/lib/subjects'
import { battleRequest, uploadBattlePdf } from '@/lib/battle'
import type { BattleDifficulty, BattleResult, BattleState } from '@/types/battle'
import { Button } from '@/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/ui/card'
import { Progress } from '@/ui/progress'
import { Avatar, AvatarFallback, AvatarImage } from '@/ui/avatar'
import { useToast } from '@/ui/toast'
import {
  ArrowRight, Check, Clipboard, Clock3, FileText, Loader2, LockKeyhole, RefreshCw, Swords, Trophy, Users,
} from 'lucide-react'

const difficultyLabels: Record<BattleDifficulty, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard', mixed: 'Mixed' }

function initials(name: string) {
  return name.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase() || 'S'
}

function PlayerCard({ player, me }: { player: BattleState['players'][number]; me?: boolean }) {
  return (
    <div className={`flex items-center gap-3 rounded-2xl border p-3 ${me ? 'border-indigo-200 bg-indigo-50/70 dark:border-indigo-800 dark:bg-indigo-950/30' : 'bg-card'}`}>
      <Avatar className="h-11 w-11">
        <AvatarImage src={player.avatarUrl || undefined} />
        <AvatarFallback className="bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-200">{initials(player.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{player.name}{me ? ' (you)' : ''}</p>
        <p className="text-xs text-muted-foreground">Player {player.slot} · {player.completed ? 'Finished' : `${player.currentPosition} answered`}</p>
      </div>
      {player.completed && <Check className="h-5 w-5 text-emerald-500" />}
    </div>
  )
}

function ResultSummary({ result, state, onRematch }: { result: BattleResult; state: BattleState; onRematch: () => void }) {
  const me = state.me.slot
  const opponent = me === 1 ? 2 : 1
  const mine = result.players[String(me) as '1' | '2']
  const other = result.players[String(opponent) as '1' | '2']
  const outcome = result.winnerSlot === 0 ? 'Draw' : result.winnerSlot === me ? 'You won!' : 'Your opponent won'
  return (
    <div className="page-shell flex-1">
      <div className="page-container max-w-5xl">
        <div className="mb-7 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div><p className="section-kicker">Battle complete</p><h1 className="page-heading mt-2">{outcome}</h1><p className="mt-2 text-muted-foreground">{state.room.subject} · {state.room.topic}</p></div>
          <Button variant="outline" onClick={onRematch}><RefreshCw className="mr-2 h-4 w-4" /> Rematch</Button>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {[{ label: 'You', stats: mine, player: state.me }, { label: 'Opponent', stats: other, player: state.players.find((item) => item.slot === opponent) }].map(({ label, stats, player }) => (
            <Card key={label} className="overflow-hidden">
              <CardHeader className="border-b bg-gradient-to-r from-indigo-50 to-blue-50 dark:from-indigo-950/40 dark:to-blue-950/30">
                <div className="flex items-center gap-3"><Avatar><AvatarImage src={player?.avatarUrl || undefined} /><AvatarFallback>{initials(player?.name || label)}</AvatarFallback></Avatar><div><CardTitle>{player?.name || label}</CardTitle><CardDescription>{label}</CardDescription></div></div>
                <div className="pt-3 text-4xl font-extrabold text-indigo-700 dark:text-indigo-300">{stats.score}<span className="ml-2 text-base font-medium text-muted-foreground">/ {state.room.questionCount}</span></div>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3 pt-5 text-sm"><div><span className="text-muted-foreground">Correct</span><p className="font-semibold text-emerald-600">{stats.correct}</p></div><div><span className="text-muted-foreground">Incorrect</span><p className="font-semibold text-rose-600">{stats.incorrect}</p></div><div><span className="text-muted-foreground">Unanswered</span><p className="font-semibold">{stats.unanswered}</p></div><div><span className="text-muted-foreground">Accuracy</span><p className="font-semibold">{stats.accuracy}%</p></div><div><span className="text-muted-foreground">Total time</span><p className="font-semibold">{Math.round(stats.totalTimeMs / 1000)}s</p></div><div><span className="text-muted-foreground">Avg / question</span><p className="font-semibold">{Math.round(stats.averageTimeMs / 1000)}s</p></div></CardContent>
            </Card>
          ))}
        </div>
        <Card className="mt-5"><CardHeader><CardTitle>Question comparison</CardTitle><CardDescription>Correct answers are revealed only after both players finish.</CardDescription></CardHeader><CardContent className="space-y-3">
          {result.questions.map((question) => <div key={question.position} className="rounded-xl border p-4"><div className="flex gap-3"><span className="font-semibold text-indigo-600">{question.position + 1}</span><p className="font-medium">{question.question}</p></div><div className="mt-3 grid gap-2 text-xs sm:grid-cols-3"><span className="rounded-lg bg-muted p-2">Your answer: {question[`player${me}` as 'player1' | 'player2'].timedOut ? 'Timed out' : question.options[question[`player${me}` as 'player1' | 'player2'].selectedIndex ?? -1] || 'Unanswered'}</span><span className="rounded-lg bg-muted p-2">Opponent: {question[`player${opponent}` as 'player1' | 'player2'].timedOut ? 'Timed out' : question.options[question[`player${opponent}` as 'player1' | 'player2'].selectedIndex ?? -1] || 'Unanswered'}</span><span className="rounded-lg bg-emerald-50 p-2 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">Correct: {question.options[question.correctIndex]}</span></div>{question.bothIncorrect && <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300">Both players missed this question.</p>}</div>)}
        </CardContent></Card>
      </div>
    </div>
  )
}

export function BattlePage() {
  const { user } = useAuthStore()
  const { toast } = useToast()
  const [state, setState] = React.useState<BattleState | null>(null)
  const [subject, setSubject] = React.useState('')
  const [topic, setTopic] = React.useState('')
  const [count, setCount] = React.useState('10')
  const [difficulty, setDifficulty] = React.useState<BattleDifficulty>('medium')
  const [source, setSource] = React.useState<'topic' | 'pdf'>('topic')
  const [pdfFile, setPdfFile] = React.useState<File | null>(null)
  const [roomCode, setRoomCode] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [answering, setAnswering] = React.useState(false)
  const [remaining, setRemaining] = React.useState(0)
  const [restoring, setRestoring] = React.useState(true)
  const answeredPosition = React.useRef<number | null>(null)
  const serverOffsetRef = React.useRef(0)

  const applyState = React.useCallback((next: BattleState) => {
    setState(next)
    window.sessionStorage.setItem('syncstudy_battle_room_id', next.room.id)
    serverOffsetRef.current = Date.now() - Date.parse(next.serverNow)
  }, [])

  React.useEffect(() => {
    const savedRoomId = window.sessionStorage.getItem('syncstudy_battle_room_id')
    if (!savedRoomId) { setRestoring(false); return }
    battleRequest('state', { roomId: savedRoomId })
      .then(applyState)
      .catch(() => window.sessionStorage.removeItem('syncstudy_battle_room_id'))
      .finally(() => setRestoring(false))
  }, [applyState])

  const refresh = React.useCallback(async () => {
    if (!state?.room.id) return
    try { applyState(await battleRequest('state', { roomId: state.room.id })) } catch (error) { console.error(error) }
  }, [applyState, state?.room.id])

  React.useEffect(() => {
    if (!state?.room.id) return
    const channel = supabase.channel(`battle-${state.room.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'battle_rooms', filter: `id=eq.${state.room.id}` }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'battle_players', filter: `room_id=eq.${state.room.id}` }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'battle_results', filter: `room_id=eq.${state.room.id}` }, refresh)
      .subscribe()
    const poll = window.setInterval(refresh, 4000)
    return () => { window.clearInterval(poll); void supabase.removeChannel(channel) }
  }, [refresh, state?.room.id])

  React.useEffect(() => {
    const questionPosition = state?.question?.position
    const questionStartedAt = state?.question?.questionStartedAt
    const questionTimerSeconds = state?.question?.timerSeconds
    if (questionPosition === undefined || questionStartedAt === undefined || state?.room.status !== 'active') {
      setRemaining(0)
      return
    }
    const startedAtMs = Date.parse(questionStartedAt)
    const durationSeconds = Number(questionTimerSeconds)
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
      console.error('Battle question has invalid server timer data.', { startedAt: questionStartedAt, timerSeconds: questionTimerSeconds })
      setRemaining(0)
      return
    }
    const update = () => {
      if (answeredPosition.current === questionPosition) { setRemaining(0); return }
      const now = Date.now() - serverOffsetRef.current
      const next = Math.max(0, Math.ceil((startedAtMs + durationSeconds * 1000 - now) / 1000))
      setRemaining(Number.isFinite(next) ? next : 0)
    }
    update()
    const timer = window.setInterval(update, 250)
    return () => window.clearInterval(timer)
  }, [state?.question?.position, state?.question?.questionStartedAt, state?.question?.timerSeconds, state?.room.status])

  const submitAnswer = React.useCallback(async (selectedIndex: number | null, timedOut = false) => {
    if (!state?.question || answering || answeredPosition.current === state.question.position) return
    const position = state.question.position
    answeredPosition.current = position
    setRemaining(0)
    setAnswering(true)
    try {
      applyState(await battleRequest('answer', { roomId: state.room.id, position, selectedIndex, timedOut }))
    } catch (error) {
      answeredPosition.current = null
      toast({ title: 'Answer was not submitted', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' })
    } finally { setAnswering(false) }
  }, [answering, applyState, state, toast])

  React.useEffect(() => {
    const questionDeadline = state?.question
      ? Date.parse(state.question.questionStartedAt) + Number(state.question.timerSeconds) * 1000
      : Number.POSITIVE_INFINITY
    const serverNow = Date.now() - serverOffsetRef.current
    if (remaining === 0 && serverNow >= questionDeadline && state?.room.status === 'active' && state.question && !answering && answeredPosition.current !== state.question.position) {
      void submitAnswer(null, true)
    }
  }, [answering, remaining, state?.question, state?.room.status, submitAnswer])

  const create = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!user) return
    if (!subject.trim() || !topic.trim()) { toast({ title: 'Add a subject and topic', type: 'error' }); return }
    if (source === 'pdf' && !pdfFile) { toast({ title: 'Choose a PDF first', type: 'error' }); return }
    setBusy(true)
    let path: string | null = null
    try {
      if (source === 'pdf' && pdfFile) path = await uploadBattlePdf(pdfFile, user.id)
      applyState(await battleRequest('create', { subject, topic, questionCount: Number(count), difficulty, source, pdfPath: path }))
      toast({ title: 'Battle room created', description: 'Share the room code with your opponent.', type: 'success' })
    } catch (error) {
      if (path) await supabase.storage.from('battle-pdfs').remove([path])
      toast({ title: 'Could not create battle', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' })
    } finally { setBusy(false) }
  }

  const join = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try { applyState(await battleRequest('join', { roomCode: roomCode.trim().toUpperCase() })); toast({ title: 'Joined battle room', type: 'success' }) }
    catch (error) { toast({ title: 'Could not join room', description: error instanceof Error ? error.message : 'Check the code and try again.', type: 'error' }) }
    finally { setBusy(false) }
  }

  const start = async () => {
    if (!state) return
    setBusy(true)
    try { applyState(await battleRequest('start', { roomId: state.room.id })) }
    catch (error) { toast({ title: 'Could not start battle', description: error instanceof Error ? error.message : 'Both players must be present.', type: 'error' }) }
    finally { setBusy(false) }
  }

  const copyCode = async () => { if (state) { await navigator.clipboard?.writeText(state.room.roomCode); toast({ title: 'Room code copied', type: 'success' }) } }
  const rematch = () => { if (state) { setSubject(state.room.subject); setTopic(state.room.topic); setDifficulty(state.room.difficulty); setCount(String(state.room.questionCount)); setSource('topic'); setState(null); window.sessionStorage.removeItem('syncstudy_battle_room_id') } }

  if (restoring) return <div className="flex flex-1 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-indigo-600" /></div>

  if (state?.room.status === 'finished' && state.result) return <ResultSummary result={state.result} state={state} onRematch={rematch} />

  if (!state) return (
    <div className="page-shell flex-1"><div className="page-container max-w-6xl">
      <div className="mb-8"><p className="section-kicker">Multiplayer learning</p><h1 className="page-heading mt-2">Battle Mode</h1><p className="mt-2 max-w-2xl text-muted-foreground">Challenge one classmate with the same AI-generated quiz. Questions are locked before the battle starts, while each player gets an independent timer.</p></div>
      <div className="grid gap-5 lg:grid-cols-[1.3fr_0.7fr]">
        <Card><CardHeader><CardTitle className="flex items-center gap-2"><Swords className="h-5 w-5 text-indigo-600" /> Create a battle</CardTitle><CardDescription>Generate and save the shared question set before inviting your opponent.</CardDescription></CardHeader><CardContent><form onSubmit={create} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2"><label className="space-y-2 text-sm font-medium">Subject<input list="battle-subjects" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="e.g. Physics" className="mt-1.5 h-11 w-full rounded-xl border border-input bg-card px-3 text-sm outline-none focus:ring-2 focus:ring-ring" /><datalist id="battle-subjects">{STANDARD_SUBJECTS.map((item) => <option key={item} value={item} />)}</datalist></label><label className="space-y-2 text-sm font-medium">Topic or chapter<input value={topic} onChange={(event) => setTopic(event.target.value)} placeholder="e.g. Laws of Motion" className="mt-1.5 h-11 w-full rounded-xl border border-input bg-card px-3 text-sm outline-none focus:ring-2 focus:ring-ring" /></label></div>
          <div className="grid gap-4 sm:grid-cols-3"><label className="space-y-2 text-sm font-medium">Questions<select value={count} onChange={(event) => setCount(event.target.value)} className="mt-1.5 h-11 w-full rounded-xl border border-input bg-card px-3 text-sm"><option value="5">5 questions</option><option value="10">10 questions</option><option value="15">15 questions</option><option value="20">20 questions</option></select></label><label className="space-y-2 text-sm font-medium">Difficulty<select value={difficulty} onChange={(event) => setDifficulty(event.target.value as BattleDifficulty)} className="mt-1.5 h-11 w-full rounded-xl border border-input bg-card px-3 text-sm">{Object.entries(difficultyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><div className="space-y-2 text-sm font-medium">Timer<p className="mt-1.5 flex h-11 items-center rounded-xl bg-muted px-3 text-xs text-muted-foreground"><Clock3 className="mr-2 h-4 w-4" /> 15 / 25 / 40 sec</p></div></div>
          <div className="grid gap-3 sm:grid-cols-2"><button type="button" onClick={() => setSource('topic')} className={`rounded-xl border p-4 text-left transition ${source === 'topic' ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-border hover:border-indigo-300'}`}><p className="font-semibold">Topic generation</p><p className="mt-1 text-xs text-muted-foreground">Generate from the subject and chapter.</p></button><button type="button" onClick={() => setSource('pdf')} className={`rounded-xl border p-4 text-left transition ${source === 'pdf' ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-border hover:border-indigo-300'}`}><p className="flex items-center gap-2 font-semibold"><FileText className="h-4 w-4" /> PDF material</p><p className="mt-1 text-xs text-muted-foreground">Use the actual text in private study notes.</p></button></div>
          {source === 'pdf' && <label className="block rounded-xl border border-dashed border-indigo-300 bg-indigo-50/50 p-4 text-sm dark:bg-indigo-950/20"><span className="font-medium">Upload a text-based PDF</span><input type="file" accept="application/pdf,.pdf" onChange={(event) => setPdfFile(event.target.files?.[0] || null)} className="mt-2 block w-full text-xs" /><span className="mt-2 block text-xs text-muted-foreground">Private, max 15 MB. The server extracts the text before generating questions.</span></label>}
          <Button type="submit" disabled={busy} className="w-full sm:w-auto">{busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Generating questions…</> : <>Create battle room <ArrowRight className="ml-2 h-4 w-4" /></>}</Button>
        </form></CardContent></Card>
        <Card className="h-fit"><CardHeader><CardTitle className="flex items-center gap-2"><Users className="h-5 w-5 text-indigo-600" /> Join a battle</CardTitle><CardDescription>Enter the six-character code shared by Player 1.</CardDescription></CardHeader><CardContent><form onSubmit={join} className="space-y-4"><input value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} placeholder="ABC123" maxLength={6} className="h-12 w-full rounded-xl border border-input bg-card px-4 text-center text-xl font-bold tracking-[0.3em] outline-none focus:ring-2 focus:ring-ring" /><Button disabled={busy || roomCode.length !== 6} variant="outline" className="w-full">{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />} Join room</Button></form></CardContent></Card>
      </div>
    </div></div>
  )

  if (state.room.status === 'lobby') return (
    <div className="page-shell flex-1"><div className="page-container max-w-4xl"><div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end"><div><p className="section-kicker">Waiting lobby</p><h1 className="page-heading mt-2">Ready for battle?</h1><p className="mt-2 text-muted-foreground">{state.room.subject} · {state.room.topic} · {state.room.questionCount} questions · {difficultyLabels[state.room.difficulty]}</p></div><div className="flex items-center gap-2 rounded-2xl border bg-card px-4 py-3"><span className="text-xs text-muted-foreground">Room code</span><span className="font-mono text-xl font-bold tracking-widest text-indigo-600">{state.room.roomCode}</span><Button size="icon" variant="ghost" onClick={copyCode} aria-label="Copy room code"><Clipboard className="h-4 w-4" /></Button></div></div><Card><CardHeader><CardTitle>Players</CardTitle><CardDescription>Exactly two students can enter this room. The battle starts only after both have joined.</CardDescription></CardHeader><CardContent><div className="grid gap-3 sm:grid-cols-2"><PlayerCard player={state.players[0]} me={state.players[0]?.userId === user?.id} />{state.players[1] ? <PlayerCard player={state.players[1]} me={state.players[1].userId === user?.id} /> : <div className="flex items-center justify-center rounded-2xl border border-dashed p-4 text-sm text-muted-foreground"><Users className="mr-2 h-4 w-4" /> Waiting for Player 2…</div>}</div><div className="mt-6 flex flex-col gap-3 rounded-2xl bg-muted/60 p-4 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between"><span><LockKeyhole className="mr-2 inline h-4 w-4" /> Questions are already generated and locked for both players.</span><Button onClick={start} disabled={busy || state.players.length !== 2 || state.room.createdBy !== user?.id}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Swords className="mr-2 h-4 w-4" />} Start battle</Button></div></CardContent></Card></div></div>
  )

  if (state.me.completed) return <div className="page-shell flex-1"><div className="page-container max-w-2xl"><Card className="mt-12 text-center"><CardContent className="p-8 sm:p-12"><Trophy className="mx-auto h-12 w-12 text-indigo-500" /><h1 className="mt-5 text-2xl font-bold">You’ve completed your quiz!</h1><p className="mx-auto mt-3 max-w-md text-muted-foreground">Your opponent is still playing. Results will appear once both players finish.</p><div className="mx-auto mt-6 max-w-sm"><Progress value={(state.me.currentPosition / state.room.questionCount) * 100} /><p className="mt-2 text-xs text-muted-foreground">Waiting for the other player · {state.players.find((player) => player.slot !== state.me.slot)?.currentPosition || 0}/{state.room.questionCount} answered</p></div></CardContent></Card></div></div>

  const question = state.question
  if (!question) return <div className="flex flex-1 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-indigo-600" /></div>
  const opponent = state.players.find((player) => player.slot !== state.me.slot)
  return <div className="page-shell flex-1"><div className="page-container max-w-5xl"><div className="mb-5 flex flex-col justify-between gap-4 sm:flex-row sm:items-center"><div><p className="section-kicker">Battle in progress</p><h1 className="page-heading mt-2">{state.room.subject}</h1><p className="mt-1 text-sm text-muted-foreground">{state.room.topic} · Question {question.position + 1} of {state.room.questionCount}</p></div><div className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-lg font-bold tabular-nums ${remaining <= 5 ? 'border-rose-300 bg-rose-50 text-rose-700 dark:bg-rose-950/30' : 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30'}`}><Clock3 className="h-5 w-5" /> {remaining}s</div></div><div className="mb-5 grid gap-3 sm:grid-cols-2"><PlayerCard player={state.me} me /><PlayerCard player={opponent!} /></div><div className="mb-6"><Progress value={(question.position / state.room.questionCount) * 100} /><div className="mt-2 flex justify-between text-xs text-muted-foreground"><span>Your progress: {question.position}/{state.room.questionCount}</span><span>Opponent: {opponent?.currentPosition || 0}/{state.room.questionCount}{opponent?.completed ? ' · finished' : ''}</span></div></div><Card><CardHeader><CardDescription className="flex items-center justify-between"><span>Question {question.position + 1}</span><span className="rounded-full bg-muted px-3 py-1 text-xs capitalize">{question.difficulty}</span></CardDescription><CardTitle className="text-xl leading-relaxed sm:text-2xl">{question.question}</CardTitle></CardHeader><CardContent className="grid gap-3 sm:grid-cols-2">{question.options.map((option, index) => <button key={option} disabled={answering} onClick={() => void submitAnswer(index)} className="group flex items-start gap-3 rounded-2xl border p-4 text-left transition hover:-translate-y-0.5 hover:border-indigo-400 hover:bg-indigo-50 disabled:cursor-wait disabled:opacity-60 dark:hover:bg-indigo-950/30"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold group-hover:bg-indigo-600 group-hover:text-white">{String.fromCharCode(65 + index)}</span><span className="pt-1 text-sm font-medium">{option}</span></button>)}</CardContent></Card><p className="mt-4 text-center text-xs text-muted-foreground">Your answer is final. Correct answers remain hidden until both players finish.</p></div></div>
}
