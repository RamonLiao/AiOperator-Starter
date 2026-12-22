import { paidPost } from '../../lib/paid'

export type Place = {
  name: string
  address: string
  rating: number | null
  review_count: number | null
  google_maps_url: string
}

export async function searchPlaces(keyword: string, location: string): Promise<Place[]> {
  return (await paidPost<{ places: Place[] }>('/places', { keyword, location })).places
}
