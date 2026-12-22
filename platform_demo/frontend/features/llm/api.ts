import { paidPost } from '../../lib/paid'

export async function askLlm(text: string): Promise<string> {
  return (await paidPost<{ output_text: string }>('/llm', { text })).output_text
}
