// places provider：參數檢查同平台的參數檢查（不合 → 400 bad_request）；廠商自己的 GOOGLE_PLACES_API_KEY 打
// Google Places Text Search (New)；沒有 key → 模擬結果。成本＝每次成功呼叫 caps.prices.places_per_call（模擬也收同價）。
import { CapError } from '../cap-router.mjs';
import { postJson, unavailable, withTimeout } from './net.mjs';

const URL_SEARCH = 'https://places.googleapis.com/v1/places:searchText';
const TIMEOUT_MS = 20000; // 同平台的 places 上游逾時（20 秒）
const DEFAULT_COUNT = 10;
// 同平台的產業類別表（other＝自訂產業關鍵字）
const INDUSTRIES = {
  restaurant: '餐廳', cafe: '咖啡店', bakery: '烘焙／麵包店', beauty_salon: '美容沙龍', hair_salon: '美髮店', dentist: '牙醫診所',
  doctor: '診所／醫師', pharmacy: '藥局', gym: '健身房', real_estate_agency: '房仲業', lawyer: '律師事務所', accounting: '會計服務',
  car_repair: '汽車維修', plumber: '水電／管線服務', electrician: '電工服務', moving_company: '搬家公司', lodging: '旅宿業',
  school: '學校／教育機構',
};
const BASE_FIELDS = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.location', 'places.googleMapsUri',
  'places.rating', 'places.userRatingCount', 'places.businessStatus', 'places.primaryType', 'places.regularOpeningHours.openNow'];
const CONTACT_FIELDS = ['places.websiteUri', 'places.nationalPhoneNumber'];

const bad = () => new CapError(400, 'bad_request');
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/** 同平台的參數檢查：型別／範圍不合丟 400 bad_request。 */
export function parsePlacesArgs(a) {
  const { keyword, location, industry } = a;
  if (typeof keyword !== 'string' || !keyword.trim() || [...keyword].length > 100) throw bad();
  if (typeof location !== 'string' || [...location.trim()].length < 2 || [...location].length > 200) throw bad();
  let ind; let custom;
  if (industry === undefined || industry === null) { ind = 'other'; custom = keyword; } else if (typeof industry !== 'string'
    || (industry !== 'other' && !Object.hasOwn(INDUSTRIES, industry))) throw bad();
  else { ind = industry; custom = industry === 'other' ? keyword : `${keyword} ${INDUSTRIES[industry]}`; }
  let count;
  const c = a.count;
  if (c === undefined || c === null || !isInt(c)) count = DEFAULT_COUNT;
  else if (c >= 1 && c <= 20) count = c;
  else throw bad();
  const r = a.min_rating;
  const minRating = typeof r === 'number' && r >= 0 && r <= 5 ? r : 0;
  return { keyword, location, industry: ind, custom, minRating, openNow: a.open_now === true, count };
}

function normalize(p) {
  const display = p?.displayName ?? {};
  const point = p?.location ?? {};
  const hours = p?.regularOpeningHours ?? {};
  return {
    place_id: str(p?.id), name: str(display.text), address: str(p?.formattedAddress),
    latitude: point.latitude ?? null, longitude: point.longitude ?? null, rating: p?.rating ?? null,
    review_count: Math.trunc(Number(p?.userRatingCount) || 0), business_status: str(p?.businessStatus),
    primary_type: str(p?.primaryType), open_now: hours.openNow ?? null, phone: str(p?.nationalPhoneNumber),
    website: str(p?.websiteUri), google_maps_url: str(p?.googleMapsUri),
  };
}

export function createPlacesProvider({ caps, env, fetchImpl, timeoutMs = TIMEOUT_MS }) {
  const price = caps.prices.places_per_call;
  return async (body, { signal, charge }) => {
    const args = parsePlacesArgs(body);
    if (!env.GOOGLE_PLACES_API_KEY) {
      const places = Array.from({ length: Math.min(args.count, 3) }, (_, i) => normalize({
        id: `mock-place-${i + 1}`, displayName: { text: `模擬商家 ${i + 1}：${args.keyword}` }, formattedAddress: `${args.location} 模擬路 ${i + 1} 號`,
        location: { latitude: 25.033, longitude: 121.5654 }, rating: 4.5, userRatingCount: 100, businessStatus: 'OPERATIONAL',
        primaryType: args.industry === 'other' ? 'store' : args.industry, regularOpeningHours: { openNow: true },
        nationalPhoneNumber: '02 0000 0000', websiteUri: 'https://example.com/', googleMapsUri: 'https://maps.google.com/?cid=0',
      }));
      charge(price);
      return { result: { places } };
    }
    const req = { textQuery: `${args.custom} in ${args.location.trim()}`, pageSize: args.count, languageCode: 'zh-TW', regionCode: 'TW' };
    if (args.minRating > 0) req.minRating = args.minRating;
    if (args.openNow) req.openNow = true;
    const t = withTimeout(signal, timeoutMs);
    let r;
    try {
      r = await postJson(fetchImpl, URL_SEARCH, {
        'x-goog-api-key': env.GOOGLE_PLACES_API_KEY, 'x-goog-fieldmask': [...BASE_FIELDS, ...CONTACT_FIELDS].join(','),
      }, req, t.signal);
    } catch (e) {
      // 同平台：地圖上游的逾時也算上游錯誤，除了金鑰問題（503）一律 502 upstream（504 只留給請求整體時限，由 cap-router 處理）
      throw new CapError(502, 'upstream');
    }
    if (r.status === 401 || r.status === 403) throw unavailable(); // 金鑰無效／未啟用：設定問題，不是廠商程式的錯
    if (r.status < 200 || r.status >= 300) throw new CapError(502, 'upstream'); // 含 400／429（平台一律 502）
    const list = Array.isArray(r.json?.places) ? r.json.places : [];
    charge(price);
    return { result: { places: list.map(normalize).slice(0, args.count) } };
  };
}
