// 해외 인기 영상 후보 발굴 - 공식 API 와 허용된 방식만 사용
// 확인하지 못한 값(조회수 등)은 null 로 두고 절대 만들어 내지 않는다.
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type Platform = 'youtube' | 'tiktok' | 'instagram' | 'reddit' | 'pexels' | 'pixabay' | 'wikimedia';
export const PLATFORM_LABEL: Record<Platform, string> = {
  youtube: '유튜브 쇼츠', tiktok: 'TikTok', instagram: 'Instagram Reels', reddit: 'Reddit', pexels: 'Pexels', pixabay: 'Pixabay', wikimedia: 'Wikimedia Commons',
};

export interface Keys { youtube?: string; pexels?: string; pixabay?: string; redditId?: string; redditSecret?: string; instagramToken?: string }

export interface Candidate {
  platform: Platform; externalId: string; url: string; title: string; author: string; country: string;
  views: number | null; comments: number | null; likes: number | null; publishedAt: string | null; duration: number | null;
  license: string | null; permission: 'verified' | 'needs-permission' | 'unknown'; downloadUrl: string | null; thumbnail: string | null; raw?: unknown;
}

export interface PlatformResult { platform: Platform; ok: boolean; items: Candidate[]; message: string }

/** 플랫폼별로 지원 범위를 정직하게 표시 */
export const PLATFORM_SUPPORT: Record<Platform, { auto: boolean; needsKey: string | null; note: string }> = {
  youtube: { auto: true, needsKey: 'YouTube Data API v3 키 (무료 할당량)', note: '조회수·댓글·게시일·길이·라이선스(크리에이티브 커먼즈 여부)를 공식 API 로 확인. 영상 파일 다운로드는 유튜브 약관상 하지 않습니다.' },
  tiktok: { auto: false, needsKey: null, note: 'TikTok 은 일반 검색용 공개 API 가 없습니다(Research API 는 승인된 연구 목적만). 링크를 직접 등록하면 공식 oEmbed 로 제목·작성자만 확인합니다.' },
  instagram: { auto: false, needsKey: 'Meta 앱 토큰 (oEmbed, 선택)', note: 'Instagram 은 다른 사람의 릴스를 검색하는 공식 API 가 없습니다. 링크를 직접 등록합니다.' },
  reddit: { auto: true, needsKey: 'Reddit 앱 client id / secret (무료)', note: '공식 OAuth API 로 서브레딧 인기 영상(업보트·댓글 수)을 가져옵니다. 영상 권리는 게시자에게 있습니다.' },
  pexels: { auto: true, needsKey: 'Pexels API 키 (무료)', note: 'Pexels 라이선스(무료 사용 가능). 조회수는 API 가 제공하지 않아 표시하지 않습니다.' },
  pixabay: { auto: true, needsKey: 'Pixabay API 키 (무료)', note: 'Pixabay 콘텐츠 라이선스. 조회수·좋아요·댓글 수 제공.' },
  wikimedia: { auto: true, needsKey: null, note: '키 없이 사용. 파일별 라이선스(CC, 퍼블릭 도메인)를 확인합니다.' },
};

const UA = 'ASTRA-Global-Shorts/5.0 (local desktop app)';
async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(url, { ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).host} 응답 ${r.status}`);
  return (await r.json()) as T;
}

/** ISO 8601 기간 (PT1M5S) → 초 */
export function isoDuration(s: string | undefined): number | null {
  if (!s) return null;
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(s);
  if (!m) return null;
  return (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + (+(m[4] ?? 0));
}

const COUNTRIES = [['US', '미국'], ['JP', '일본'], ['GB', '영국'], ['DE', '독일'], ['FR', '프랑스'], ['ES', '스페인'], ['IT', '이탈리아'], ['CA', '캐나다'], ['AU', '호주'], ['TW', '대만']] as const;
const QUERY: Record<string, string> = { funny: 'funny #shorts', animal: 'funny animals #shorts', touching: 'wholesome #shorts', amazing: 'amazing #shorts', fails: 'fails #shorts', sports: 'sports highlights #shorts', lifehack: 'life hack #shorts', twist: 'plot twist #shorts', default: '#shorts' };

export async function searchYouTube(key: string, opts: { topic?: string; countries?: string[]; days?: number; limit?: number }): Promise<Candidate[]> {
  const after = new Date(Date.now() - (opts.days ?? 7) * 86400000).toISOString();
  const countries = opts.countries?.length ? opts.countries : ['US', 'JP', 'GB'];
  const out: Candidate[] = [];
  for (const cc of countries) {
    const q = QUERY[opts.topic ?? 'default'] ?? opts.topic ?? '#shorts';
    const s = await getJson<{ items: Array<{ id: { videoId: string } }> }>(`https://www.googleapis.com/youtube/v3/search?part=id&type=video&videoDuration=short&order=viewCount&maxResults=10&regionCode=${cc}&publishedAfter=${encodeURIComponent(after)}&q=${encodeURIComponent(q)}&key=${encodeURIComponent(key)}`);
    const ids = s.items.map((i) => i.id.videoId).filter(Boolean);
    if (!ids.length) continue;
    const v = await getJson<{ items: Array<{ id: string; snippet: { title: string; channelTitle: string; publishedAt: string; thumbnails?: { high?: { url: string } } }; statistics: { viewCount?: string; commentCount?: string; likeCount?: string }; contentDetails: { duration: string }; status: { license: string } }> }>(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails,status&id=${ids.join(',')}&key=${encodeURIComponent(key)}`);
    for (const it of v.items) {
      const cc0 = it.status.license === 'creativeCommon';
      out.push({
        platform: 'youtube', externalId: it.id, url: `https://www.youtube.com/shorts/${it.id}`, title: it.snippet.title, author: it.snippet.channelTitle,
        country: COUNTRIES.find((c) => c[0] === cc)?.[1] ?? cc,
        views: it.statistics.viewCount != null ? Number(it.statistics.viewCount) : null, comments: it.statistics.commentCount != null ? Number(it.statistics.commentCount) : null,
        likes: it.statistics.likeCount != null ? Number(it.statistics.likeCount) : null, publishedAt: it.snippet.publishedAt, duration: isoDuration(it.contentDetails.duration),
        license: cc0 ? 'Creative Commons BY (YouTube 표시)' : '표준 YouTube 라이선스', permission: cc0 ? 'verified' : 'needs-permission', downloadUrl: null,
        thumbnail: it.snippet.thumbnails?.high?.url ?? null,
      });
    }
  }
  return out;
}

export async function searchReddit(id: string, secret: string, subs = ['funny', 'AnimalsBeingDerps', 'nextfuckinglevel', 'Unexpected', 'MadeMeSmile', 'Whatcouldgowrong']): Promise<Candidate[]> {
  const tok = await getJson<{ access_token: string }>('https://www.reddit.com/api/v1/access_token', {
    method: 'POST', body: 'grant_type=client_credentials', headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
  });
  const out: Candidate[] = [];
  for (const sr of subs) {
    const j = await getJson<{ data: { children: Array<{ data: { id: string; title: string; author: string; ups: number; num_comments: number; created_utc: number; permalink: string; is_video: boolean; thumbnail?: string; media?: { reddit_video?: { duration?: number } } } }> } }>(
      `https://oauth.reddit.com/r/${sr}/top?t=day&limit=15&raw_json=1`, { headers: { authorization: `Bearer ${tok.access_token}` } });
    for (const { data: d } of j.data.children) {
      if (!d.is_video) continue;
      out.push({ platform: 'reddit', externalId: d.id, url: `https://www.reddit.com${d.permalink}`, title: d.title, author: d.author, country: `r/${sr}`, views: null, comments: d.num_comments, likes: d.ups,
        publishedAt: new Date(d.created_utc * 1000).toISOString(), duration: d.media?.reddit_video?.duration ?? null, license: '게시자 권리 (Reddit)', permission: 'needs-permission', downloadUrl: null, thumbnail: d.thumbnail?.startsWith('http') ? d.thumbnail : null });
    }
  }
  return out;
}

export async function searchPexels(key: string, topic = 'funny'): Promise<Candidate[]> {
  const j = await getJson<{ videos: Array<{ id: number; url: string; duration: number; user: { name: string }; image: string; video_files: Array<{ link: string; width: number; height: number; quality: string }> }> }>(
    `https://api.pexels.com/videos/search?query=${encodeURIComponent(topic)}&per_page=15&orientation=portrait`, { headers: { authorization: key } });
  return j.videos.map((v) => {
    const best = [...v.video_files].filter((f) => f.height && f.height <= 1920).sort((a, b) => b.height - a.height)[0];
    return { platform: 'pexels' as const, externalId: String(v.id), url: v.url, title: v.url.split('/').filter(Boolean).pop()?.replace(/-\d+$/, '').replace(/-/g, ' ') ?? 'Pexels video', author: v.user.name, country: '-',
      views: null, comments: null, likes: null, publishedAt: null, duration: v.duration, license: 'Pexels License (무료 사용 가능)', permission: 'verified' as const, downloadUrl: best?.link ?? null, thumbnail: v.image };
  });
}

export async function searchPixabay(key: string, topic = 'funny'): Promise<Candidate[]> {
  const j = await getJson<{ hits: Array<{ id: number; pageURL: string; tags: string; duration: number; views: number; comments: number; likes: number; user: string; videos: { medium?: { url: string; thumbnail?: string }; large?: { url: string } } }> }>(
    `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(topic)}&order=popular&per_page=15&safesearch=true`);
  return j.hits.map((h) => ({ platform: 'pixabay' as const, externalId: String(h.id), url: h.pageURL, title: h.tags, author: h.user, country: '-', views: h.views, comments: h.comments, likes: h.likes,
    publishedAt: null, duration: h.duration, license: 'Pixabay Content License', permission: 'verified' as const, downloadUrl: h.videos.large?.url || h.videos.medium?.url || null, thumbnail: h.videos.medium?.thumbnail ?? null }));
}

export async function searchWikimedia(topic = 'funny'): Promise<Candidate[]> {
  const j = await getJson<{ query?: { pages: Record<string, { pageid: number; title: string; imageinfo?: Array<{ url: string; descriptionurl: string; user: string; timestamp: string; mediatype: string; extmetadata?: Record<string, { value: string }> }> }> } }>(
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=15&gsrsearch=${encodeURIComponent(`filetype:video ${topic}`)}&prop=imageinfo&iiprop=url|user|timestamp|mediatype|extmetadata&origin=*`);
  const out: Candidate[] = [];
  for (const p of Object.values(j.query?.pages ?? {})) {
    const ii = p.imageinfo?.[0]; if (!ii) continue;
    const lic = ii.extmetadata?.LicenseShortName?.value ?? null;
    const free = !!lic && /(cc|public domain|pd|gfdl)/i.test(lic);
    const dur = ii.extmetadata?.Duration?.value ? Number(ii.extmetadata.Duration.value) : null;
    out.push({ platform: 'wikimedia', externalId: String(p.pageid), url: ii.descriptionurl, title: p.title.replace(/^File:/, ''), author: (ii.extmetadata?.Artist?.value ?? ii.user).replace(/<[^>]+>/g, '').trim(), country: '-',
      views: null, comments: null, likes: null, publishedAt: ii.timestamp, duration: Number.isFinite(dur) ? dur : null, license: lic, permission: free ? 'verified' : 'unknown', downloadUrl: ii.url, thumbnail: null });
  }
  return out;
}

/** TikTok/Instagram/YouTube 링크 직접 등록 (공식 oEmbed 로 제목·작성자만 확인) */
export async function registerLink(url: string, keys: Keys): Promise<Candidate> {
  const u = new URL(url);
  const host = u.hostname.replace(/^www\./, '');
  let platform: Platform; let externalId: string;
  if (/tiktok\.com$/.test(host)) { platform = 'tiktok'; externalId = /video\/(\d+)/.exec(u.pathname)?.[1] ?? u.pathname; }
  else if (/instagram\.com$/.test(host)) { platform = 'instagram'; externalId = /\/(reel|p)\/([^/]+)/.exec(u.pathname)?.[2] ?? u.pathname; }
  else if (/youtube\.com$|youtu\.be$/.test(host)) { platform = 'youtube'; externalId = u.searchParams.get('v') ?? u.pathname.split('/').filter(Boolean).pop() ?? url; }
  else throw new Error('TikTok, Instagram, YouTube 링크만 등록할 수 있습니다.');
  let title = ''; let author = ''; let thumbnail: string | null = null;
  let stats: Partial<Candidate> = {};
  try {
    if (platform === 'tiktok') { const j = await getJson<{ title: string; author_name: string; thumbnail_url: string }>(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`); title = j.title; author = j.author_name; thumbnail = j.thumbnail_url; }
    if (platform === 'instagram' && keys.instagramToken) { const j = await getJson<{ title?: string; author_name: string; thumbnail_url: string }>(`https://graph.facebook.com/v19.0/instagram_oembed?url=${encodeURIComponent(url)}&access_token=${encodeURIComponent(keys.instagramToken)}`); title = j.title ?? ''; author = j.author_name; thumbnail = j.thumbnail_url; }
    if (platform === 'youtube' && keys.youtube) {
      const v = await getJson<{ items: Array<{ snippet: { title: string; channelTitle: string; publishedAt: string }; statistics: { viewCount?: string; commentCount?: string; likeCount?: string }; contentDetails: { duration: string }; status: { license: string } }> }>(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails,status&id=${externalId}&key=${encodeURIComponent(keys.youtube)}`);
      const it = v.items[0];
      if (it) { title = it.snippet.title; author = it.snippet.channelTitle; stats = { views: it.statistics.viewCount ? Number(it.statistics.viewCount) : null, comments: it.statistics.commentCount ? Number(it.statistics.commentCount) : null, likes: it.statistics.likeCount ? Number(it.statistics.likeCount) : null, publishedAt: it.snippet.publishedAt, duration: isoDuration(it.contentDetails.duration), license: it.status.license === 'creativeCommon' ? 'Creative Commons BY (YouTube 표시)' : '표준 YouTube 라이선스', permission: it.status.license === 'creativeCommon' ? 'verified' : 'needs-permission' }; }
    }
  } catch { /* 확인 실패 → 값은 비워 둠 */ }
  return { platform, externalId, url, title: title || '(제목 확인 안 됨)', author: author || '(확인 안 됨)', country: '-', views: null, comments: null, likes: null, publishedAt: null, duration: null,
    license: null, permission: 'needs-permission', downloadUrl: null, thumbnail, ...stats };
}

export async function discoverAll(keys: Keys, opts: { topic?: string; countries?: string[]; platforms?: Platform[] }): Promise<PlatformResult[]> {
  const want = new Set(opts.platforms ?? (Object.keys(PLATFORM_SUPPORT) as Platform[]));
  const jobs: Array<[Platform, () => Promise<Candidate[]>, string | null]> = [
    ['youtube', () => searchYouTube(keys.youtube!, { topic: opts.topic, countries: opts.countries }), keys.youtube ? null : 'YouTube API 키가 없습니다 (설정 화면에서 입력)'],
    ['reddit', () => searchReddit(keys.redditId!, keys.redditSecret!), keys.redditId && keys.redditSecret ? null : 'Reddit 앱 키가 없습니다'],
    ['pexels', () => searchPexels(keys.pexels!, opts.topic), keys.pexels ? null : 'Pexels API 키가 없습니다'],
    ['pixabay', () => searchPixabay(keys.pixabay!, opts.topic), keys.pixabay ? null : 'Pixabay API 키가 없습니다'],
    ['wikimedia', () => searchWikimedia(opts.topic), null],
  ];
  const res: PlatformResult[] = [];
  for (const [p, fn, missing] of jobs) {
    if (!want.has(p)) continue;
    if (missing) { res.push({ platform: p, ok: false, items: [], message: missing }); continue; }
    try { const items = await fn(); res.push({ platform: p, ok: true, items, message: `${items.length}개 확인` }); }
    catch (e) { res.push({ platform: p, ok: false, items: [], message: `검색 실패: ${(e as Error).message}` }); }
  }
  for (const p of ['tiktok', 'instagram'] as Platform[]) if (want.has(p)) res.push({ platform: p, ok: false, items: [], message: PLATFORM_SUPPORT[p].note });
  return res;
}

/** 점수: 조회수/좋아요 등 "확인된 값"만으로 순위 (없으면 최근 게시 순) */
export function rankCandidates(items: Candidate[]): Candidate[] {
  const score = (c: Candidate) => Math.log10(1 + (c.views ?? 0)) * 2 + Math.log10(1 + (c.likes ?? 0)) + Math.log10(1 + (c.comments ?? 0)) * 1.5 + (c.permission === 'verified' ? 1 : 0);
  return [...items].sort((a, b) => score(b) - score(a));
}

export async function downloadFile(url: string, out: string): Promise<void> {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(600000) });
  if (!r.ok || !r.body) throw new Error(`다운로드 실패 ${r.status}`);
  await pipeline(Readable.fromWeb(r.body as never), createWriteStream(out));
}
