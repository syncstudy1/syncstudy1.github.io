export type BattleDifficulty = 'easy' | 'medium' | 'hard' | 'mixed'
export type BattleSource = 'topic' | 'pdf'
export type BattleStatus = 'lobby' | 'active' | 'finished' | 'expired' | 'cancelled'

export interface BattlePlayer {
  id: string
  userId: string
  slot: 1 | 2
  name: string
  avatarUrl: string | null
  currentPosition: number
  completed: boolean
  joinedAt: string
  finishedAt: string | null
}

export interface BattleQuestion {
  position: number
  question: string
  options: string[]
  difficulty: 'easy' | 'medium' | 'hard'
  timerSeconds: number
  questionStartedAt: string
}

export interface BattleState {
  room: {
    id: string
    roomCode: string
    createdBy: string
    subject: string
    topic: string
    questionCount: number
    difficulty: BattleDifficulty
    source: BattleSource
    status: BattleStatus
    startedAt: string | null
    finishedAt: string | null
  }
  players: BattlePlayer[]
  me: BattlePlayer
  question: BattleQuestion | null
  serverNow: string
  result: BattleResult | null
}

export interface BattleResult {
  winnerSlot: 0 | 1 | 2
  players: Record<'1' | '2', {
    score: number
    correct: number
    incorrect: number
    unanswered: number
    accuracy: number
    totalTimeMs: number
    averageTimeMs: number
    finishedAt: string | null
  }>
  questions: Array<{
    position: number
    question: string
    options: string[]
    correctIndex: number
    player1: { selectedIndex: number | null; timedOut: boolean; correct: boolean }
    player2: { selectedIndex: number | null; timedOut: boolean; correct: boolean }
    bothIncorrect: boolean
  }>
}
