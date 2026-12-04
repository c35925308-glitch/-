// YouTube Data API v3 (무료 할당량, 사용자 본인의 API 키·OAuth — 유료 결제 없음)
// - 인기 드라마 발굴: 검색 → 실제 조회수·좋아요·댓글 수 → 댓글 반응 → 조회수 증가 추세(저장된 기록 비교) → 쇼츠 적합도
// - 업로드(선택): OAuth 로그인 후 재개 가능한 업로드, 기본 공개 설정 = 비공개
// 원칙: API가 주지 않은 숫자(조회수 등)는 만들지 않고 "비공개/확인 불가"로 둔다. 다운로드는 하지 않는다(유튜브 약관).
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import type { DiscoveryRow } from './db';

type Fetch = typeof fetch;
const API = 'https://www.googleapis.com/youtube/v3';

export interface DiscoverQuery { label: string; q: string; region: string; lang: string; category: 'korean' | 'foreign' | 'latest' | 'classic' | 'official'; after?: string; before?: string; order: 'viewCount' | 'relevance' | 'date' }

/** 발굴 검색 묶음 (한국/해외/최신/과거 인기/공식 클립) */
export function defaultQueries(today = new Date()): DiscoverQuery[] {
  const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, 'Z');
  const days = (n: number) => iso(new Date(today.getTime() - n * 86400000));
  return [
    { label: '한국 인기 드라마', q: '드라마 명장면', region: 'KR', lang: 'ko', category: 'korean', after: days(60), order: 'viewCount' },
    { label: '최신 방영 드라마', q: '드라마 하이라이트 최신회', region: 'KR', lang: 'ko', category: 'latest', after: days(10), order: 'viewCount' },
    { label: '유튜브 공식 드라마 클립', q: '드라마 클립 공식', region: 'KR', lang: 'ko', category: 'official', after: days(30), order: 'relevance' },
    { label: '해외 인기 드라마', q: 'drama series best scene official clip', region: 'US', lang: 'en', category: 'foreign', after: days(60), order: 'viewCount' },
    { label: '과거 인기 드라마', q: '레전드 드라마 명장면', region: 'KR', lang: 'ko', category: 'classic', before: days(365), order: 'viewCount' },
  ];
}

/** 방송사·제작사 공식 채널로 보이는 이름 (API에 "공식" 표시가 없어 이름으로 추정 — 화면에 "추정"으로 표시) */
const OFFICIAL = /\b(KBS|MBC|SBS|JTBC|tvN|TVING|ENA|MBN|TV CHOSUN|채널A|Netflix|넷플릭스|Disney|디즈니|coupang|쿠팡플레이|wavve|웨이브|Studio Dragon|스튜디오드래곤|HBO|BBC|NBC|ABC|FOX|Prime Video|Apple TV)\b/i;

const REACTION = ['소름', '대박', '미쳤', '레전드', '눈물', '울었', '사이다', '반전', '명장면', '연기', '최고', 'ㅋㅋ', '몰입', '다시', '찢었', 'goosebumps', 'amazing', 'cried', 'legend', 'best'];

export interface VideoStats {
  id: string; title: string; channel: string; channelId: string; publishedAt: string; thumbnail: string; durationSec: number;
  views: number | null; likes: number | null; comments: number | null; license: string; licensedContent: boolean; tags: string[];
}

function isoDuration(s: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s ?? '');
  return m ? (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + (+(m[4] ?? 0)) : 0;
}

async function getJson<T>(f: Fetch, url: string): Promise<T> {
  const r = await f(url, { signal: AbortSignal.timeout(20000) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; errors?: Array<{ reason?: string }> } };
  if (!r.ok) {
    const reason = j.error?.errors?.[0]?.reason ?? '';
    const msg = reason === 'quotaExceeded' ? '오늘의 YouTube API 무료 할당량을 모두 썼습니다 (내일 다시 시도)' : reason === 'keyInvalid' || r.status === 400 ? 'API 키가 올바르지 않습니다' : j.error?.message ?? `HTTP ${r.status}`;
    const e = new Error(msg) as Error & { status?: number; reason?: string };
    e.status = r.status; e.reason = reason;
    throw e;
  }
  return j;
}

export async function searchIds(f: Fetch, key: string, q: DiscoverQuery, max = 15): Promise<string[]> {
  const p = new URLSearchParams({ part: 'snippet', type: 'video', q: q.q, regionCode: q.region, relevanceLanguage: q.lang, order: q.order, maxResults: String(max), key, safeSearch: 'moderate' });
  if (q.after) p.set('publishedAfter', q.after);
  if (q.before) p.set('publishedBefore', q.before);
  const j = await getJson<{ items?: Array<{ id?: { videoId?: string } }> }>(f, `${API}/search?${p}`);
  return (j.items ?? []).map((x) => x.id?.videoId).filter((x): x is string => !!x);
}

export async function videoStats(f: Fetch, key: string, ids: string[]): Promise<VideoStats[]> {
  if (!ids.length) return [];
  const p = new URLSearchParams({ part: 'snippet,statistics,status,contentDetails', id: ids.join(','), key, maxResults: '50' });
  const j = await getJson<{ items?: Array<Record<string, any>> }>(f, `${API}/videos?${p}`); // eslint-disable-line @typescript-eslint/no-explicit-any
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));
  return (j.items ?? []).map((v) => ({
    id: v.id, title: v.snippet?.title ?? '', channel: v.snippet?.channelTitle ?? '', channelId: v.snippet?.channelId ?? '', publishedAt: v.snippet?.publishedAt ?? '',
    thumbnail: v.snippet?.thumbnails?.high?.url ?? v.snippet?.thumbnails?.medium?.url ?? v.snippet?.thumbnails?.default?.url ?? '',
    durationSec: isoDuration(v.contentDetails?.duration), views: num(v.statistics?.viewCount), likes: num(v.statistics?.likeCount), comments: num(v.statistics?.commentCount),
    license: v.status?.license ?? 'youtube', licensedContent: !!v.contentDetails?.licensedContent, tags: v.snippet?.tags ?? [],
  }));
}

export async function commentReaction(f: Fetch, key: string, id: string): Promise<{ summary: string; hits: number; sampled: number }> {
  try {
    const p = new URLSearchParams({ part: 'snippet', videoId: id, maxResults: '30', order: 'relevance', textFormat: 'plainText', key });
    const j = await getJson<{ items?: Array<{ snippet?: { topLevelComment?: { snippet?: { textDisplay?: string; likeCount?: number } } } }> }>(f, `${API}/commentThreads?${p}`);
    const cs = (j.items ?? []).map((x) => ({ text: x.snippet?.topLevelComment?.snippet?.textDisplay ?? '', likes: x.snippet?.topLevelComment?.snippet?.likeCount ?? 0 }));
    const counts = new Map<string, number>();
    for (const c of cs) for (const w of REACTION) if (c.text.toLowerCase().includes(w.toLowerCase())) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const hits = top.reduce((s, [, n]) => s + n, 0);
    const best = cs.sort((a, b) => b.likes - a.likes)[0];
    return { hits, sampled: cs.length, summary: cs.length ? `댓글 ${cs.length}개 분석: ${top.length ? top.map(([w, n]) => `${w}(${n})`).join(', ') : '뚜렷한 반응 단어 없음'}${best ? ` / 인기 댓글: "${best.text.slice(0, 60)}"` : ''}` : '댓글 없음' };
  } catch (e) {
    return { hits: 0, sampled: 0, summary: (e as { reason?: string }).reason === 'commentsDisabled' ? '댓글 사용 중지된 영상' : '댓글을 불러오지 못함' };
  }
}

/** 조회수 증가 추세: 저장된 이전 기록과 비교한 시간당 증가량. 기록이 없으면 null (지어내지 않음) */
export function growthPerHour(snaps: Array<{ taken_at: string; views: number }>, nowViews: number | null, now = Date.now()): number | null {
  if (nowViews === null || !snaps.length) return null;
  const first = snaps[0];
  const hours = (now - Date.parse(first.taken_at)) / 3600000;
  if (hours < 0.5) return null;
  return Math.round((nowViews - first.views) / hours);
}

/** 인기 점수(실제 조회수/게시 후 경과일, 좋아요·댓글 비율)와 쇼츠 제작 적합도 */
export function scoreVideo(v: VideoStats, reaction: { hits: number; sampled: number }, now = Date.now()) {
  const days = Math.max(0.5, (now - Date.parse(v.publishedAt)) / 86400000);
  const vpd = v.views !== null ? v.views / days : 0;
  const likeRate = v.views && v.likes !== null ? v.likes / v.views : 0;
  const commentRate = v.views && v.comments !== null ? v.comments / v.views : 0;
  const score = Math.round((Math.log10(1 + vpd) * 20 + likeRate * 400 + commentRate * 2000 + Math.min(10, reaction.hits)) * 10) / 10;
  const reasons: string[] = [];
  let fit = 50;
  if (v.durationSec >= 60 && v.durationSec <= 25 * 60) { fit += 20; reasons.push('클립 길이가 쇼츠 편집에 알맞음'); }
  else if (v.durationSec < 60) { fit -= 20; reasons.push('이미 1분 이하 영상'); }
  else { fit -= 5; reasons.push('긴 영상(장면 선별 필요)'); }
  if (/명장면|엔딩|반전|사이다|하이라이트|클립|best scene|clip/i.test(v.title)) { fit += 10; reasons.push('제목에 명장면/하이라이트 표현'); }
  fit += Math.min(15, reaction.hits * 2);
  if (reaction.hits) reasons.push('댓글 반응이 뚜렷함');
  if (v.license === 'creativeCommon') { fit += 5; reasons.push('CC 라이선스'); }
  return { score, fit: Math.max(0, Math.min(100, fit)), vpd: Math.round(vpd), reasons };
}

export function rightsLabel(v: Pick<VideoStats, 'license' | 'licensedContent' | 'channel'>): string {
  if (v.license === 'creativeCommon') return 'CC BY 라이선스 (출처 표기 조건으로 재사용 허용 — 원본 다운로드는 권리자 제공 파일로)';
  if (OFFICIAL.test(v.channel)) return '공식 채널 클립 추정 — 표준 YouTube 라이선스 (재편집·재업로드는 권리자 허가 필요)';
  return '표준 YouTube 라이선스 — 권리자 허가 필요 (허가 확인 전 사용 금지)';
}

export interface DiscoverResult { added: DiscoveryRow[]; skipped: number; message: string }

/** 하루 최대 20개 후보 발굴 (이미 발굴한 영상은 제외) */
export async function discover(f: Fetch, key: string, db: {
  hasDiscovery: (id: string) => boolean; countFoundOn: (d: string) => number; upsertDiscovery: (r: DiscoveryRow) => void;
  snapshots: (id: string) => Array<{ taken_at: string; views: number }>; addSnapshot: (id: string, v: number) => void;
}, opts: { limitPerDay?: number; today?: string; queries?: DiscoverQuery[] } = {}): Promise<DiscoverResult> {
  if (!key) throw new Error('YouTube Data API 키가 없습니다. 설정 > 인기 드라마 발굴에서 본인의 무료 API 키를 넣어 주세요 (Google Cloud Console, 결제 등록 불필요).');
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const limit = opts.limitPerDay ?? 20;
  let room = limit - db.countFoundOn(today);
  if (room <= 0) return { added: [], skipped: 0, message: `오늘은 이미 ${limit}개를 발굴했습니다 (하루 최대 ${limit}개).` };
  const added: DiscoveryRow[] = [];
  let skipped = 0;
  for (const q of opts.queries ?? defaultQueries()) {
    if (room <= 0) break;
    const ids = await searchIds(f, key, q);
    const fresh = ids.filter((id) => { const dup = db.hasDiscovery(id); if (dup) skipped++; return !dup; });
    // 이미 발굴한 영상은 조회수 기록만 갱신 (증가 추세 계산용)
    const stats = await videoStats(f, key, ids);
    for (const v of stats) if (v.views !== null) db.addSnapshot(v.id, v.views);
    const cands = stats.filter((v) => fresh.includes(v.id)).map((v) => ({ v, pre: scoreVideo(v, { hits: 0, sampled: 0 }) }))
      .sort((a, b) => b.pre.score - a.pre.score).slice(0, Math.min(room, 5));
    for (const { v } of cands) {
      const reaction = await commentReaction(f, key, v.id);
      const s = scoreVideo(v, reaction);
      const row: DiscoveryRow = {
        video_id: v.id, title: v.title, channel: v.channel, channel_id: v.channelId, published_at: v.publishedAt, views: v.views, likes: v.likes, comments: v.comments,
        thumbnail: v.thumbnail, url: `https://www.youtube.com/watch?v=${v.id}`, license: v.license, official: OFFICIAL.test(v.channel) ? 1 : 0, region: q.region,
        category: q.label, score: s.score, fit_score: s.fit, growth: growthPerHour(db.snapshots(v.id), v.views), comment_summary: reaction.summary,
        rights_status: rightsLabel(v), found_date: today,
        json: JSON.stringify({ durationSec: v.durationSec, viewsPerDay: s.vpd, fitReasons: s.reasons, tags: v.tags.slice(0, 15), licensedContent: v.licensedContent }),
      };
      db.upsertDiscovery(row);
      added.push(row);
      room--;
      if (room <= 0) break;
    }
  }
  return { added, skipped, message: `새 후보 ${added.length}개 발굴 (중복 ${skipped}개 제외)` };
}

// ─────────────────────────── 업로드 (선택 기능) ───────────────────────────

export interface OAuthTokens { access_token: string; refresh_token?: string; expires_at: number }

/** OAuth 로그인 (설치형 앱 방식: 내 컴퓨터 127.0.0.1로 돌아오는 주소 + PKCE) */
export async function oauthLogin(clientId: string, clientSecret: string, openUrl: (u: string) => void, f: Fetch = fetch, timeoutMs = 300000): Promise<OAuthTokens> {
  if (!clientId || !clientSecret) throw new Error('OAuth 클라이언트 ID와 비밀번호가 필요합니다 (Google Cloud Console → 사용자 인증 정보 → 데스크톱 앱).');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(12).toString('hex');
  const { code, redirect } = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const srv = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const c = u.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(c && u.searchParams.get('state') === state ? '<h2>ASTRA DRAMA STUDIO 로그인 완료. 이 창을 닫으세요.</h2>' : '<h2>로그인 실패. 프로그램에서 다시 시도하세요.</h2>');
      srv.close();
      clearTimeout(timer);
      if (c && u.searchParams.get('state') === state) resolve({ code: c, redirect }); else reject(new Error('로그인이 취소되었거나 실패했습니다: ' + (u.searchParams.get('error') ?? '')));
    });
    let redirect = '';
    const timer = setTimeout(() => { srv.close(); reject(new Error('로그인 시간이 초과되었습니다')); }, timeoutMs);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      redirect = `http://127.0.0.1:${port}`;
      const p = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'https://www.googleapis.com/auth/youtube.upload', access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state });
      openUrl(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
    });
  });
  return tokenRequest(f, { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier });
}

async function tokenRequest(f: Fetch, body: Record<string, string>): Promise<OAuthTokens> {
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const j = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!r.ok || !j.access_token) throw new Error('구글 로그인 토큰 받기 실패: ' + (j.error_description ?? j.error ?? r.status));
  return { access_token: j.access_token, refresh_token: j.refresh_token ?? body.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 - 60000 };
}

export async function refreshIfNeeded(t: OAuthTokens, clientId: string, clientSecret: string, f: Fetch = fetch): Promise<OAuthTokens> {
  if (t.expires_at > Date.now()) return t;
  if (!t.refresh_token) throw new Error('로그인이 만료되었습니다. 다시 로그인하세요.');
  return tokenRequest(f, { refresh_token: t.refresh_token, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token' });
}

export interface UploadMeta { title: string; description: string; tags: string[]; privacy: 'private' | 'unlisted' | 'public'; categoryId?: string; madeForKids?: boolean }

/** 재개 가능한 업로드. 공개 설정을 따로 고르지 않으면 비공개 */
export async function uploadVideo(token: string, file: string, meta: UploadMeta, f: Fetch = fetch, onProgress?: (p: number) => void): Promise<{ id: string; url: string; privacy: string }> {
  const privacy = meta.privacy ?? 'private';
  const body = {
    snippet: { title: meta.title.slice(0, 100), description: meta.description.slice(0, 4900), tags: meta.tags.slice(0, 30), categoryId: meta.categoryId ?? '24' },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: !!meta.madeForKids },
  };
  const size = statSync(file).size;
  const init = await f('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(size) },
    body: JSON.stringify(body),
  });
  if (!init.ok) throw new Error('업로드 시작 실패: HTTP ' + init.status + ' ' + (await init.text()).slice(0, 300));
  const loc = init.headers.get('location');
  if (!loc) throw new Error('업로드 주소를 받지 못했습니다');
  onProgress?.(0.05);
  const stream = createReadStream(file);
  const r = await f(loc, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(size) }, body: stream as unknown as BodyInit, duplex: 'half' } as RequestInit);
  if (!r.ok) throw new Error('업로드 실패: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300));
  const j = (await r.json()) as { id: string; status?: { privacyStatus?: string } };
  onProgress?.(1);
  return { id: j.id, url: `https://youtu.be/${j.id}`, privacy: j.status?.privacyStatus ?? privacy };
}
