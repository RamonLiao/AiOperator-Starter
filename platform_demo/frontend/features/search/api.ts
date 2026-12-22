import { paidPost } from '../../lib/paid'

export type Hit = { title: string; url: string; snippet: string }

export async function searchWeb(q: string): Promise<Hit[]> {
  return (await paidPost<{ hits: Hit[] }>('/search', { q })).hits
}
