import { paidPost } from '../../lib/paid'

export type Page = { final_url: string; status: number; content_type: string; text: string }

export const fetchPage = (url: string) => paidPost<Page>('/fetch', { url }, { free: true })
