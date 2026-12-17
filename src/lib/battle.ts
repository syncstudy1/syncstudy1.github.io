import { supabase, isSupabaseConfigured } from '@/lib/supabase'
import type { BattleState } from '@/types/battle'

type BattleAction = 'create' | 'join' | 'state' | 'start' | 'answer'

function readableError(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value
  if (value instanceof Error && value.message) return value.message
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['error', 'message', 'details', 'hint']) {
      const nested = readableError(record[key])
      if (nested) return nested
    }
    try {
      const serialized = JSON.stringify(value)
      if (serialized && serialized !== '{}') return serialized
    } catch { /* Fall through to the generic message. */ }
  }
  return null
}

async function getFunctionError(error: unknown, data: unknown) {
  const directMessage = data && typeof data === 'object'
    ? readableError((data as Record<string, unknown>).error)
    : null
  if (directMessage) return directMessage
  const context = error && typeof error === 'object' ? (error as { context?: Response }).context : undefined
  if (context) {
    try {
      const body = await context.clone().json()
      const bodyMessage = readableError(body)
      if (bodyMessage) return bodyMessage
    } catch { /* Use the generic message below. */ }
  }
  return readableError(error) || 'Battle request failed.'
}

export async function uploadBattlePdf(file: File, userId: string) {
  if (!isSupabaseConfigured) throw new Error('Supabase must be configured to create a battle.')
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) throw new Error('Please choose a PDF file.')
  if (file.size > 15 * 1024 * 1024) throw new Error('PDF files must be 15 MB or smaller.')
  const path = `${userId}/${crypto.randomUUID()}.pdf`
  const { error } = await supabase.storage.from('battle-pdfs').upload(path, file, { contentType: 'application/pdf', upsert: false })
  if (error) throw error
  return path
}

export async function battleRequest(action: BattleAction, data: Record<string, unknown>): Promise<BattleState> {
  if (!isSupabaseConfigured) throw new Error('Battle Mode requires a configured Supabase connection.')
  const { data: response, error } = await supabase.functions.invoke('battle', { body: { action, data } })
  if (error || response?.error) throw new Error(await getFunctionError(error, response))
  return response as BattleState
}
