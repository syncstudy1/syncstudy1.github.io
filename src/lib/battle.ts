import { supabase, isSupabaseConfigured } from '@/lib/supabase'
import type { BattleState } from '@/types/battle'

type BattleAction = 'create' | 'join' | 'state' | 'start' | 'answer'

async function getFunctionError(error: unknown, data: unknown) {
  if (data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string') {
    return (data as { error: string }).error
  }
  const context = error && typeof error === 'object' ? (error as { context?: Response }).context : undefined
  if (context) {
    try {
      const body = await context.clone().json() as { error?: string }
      if (body.error) return body.error
    } catch { /* Use the generic message below. */ }
  }
  return error instanceof Error ? error.message : 'Battle request failed.'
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
