// 해외 영상 발굴: 등록한 해외 채널의 공개 RSS(무료, API 키 없음)에서 새 영상을 모아 보여 준다.
// 영상을 내려받지 않는다. 사용 권한(라이선스·허락)은 사용자가 확인한 뒤 직접 받은 파일을 올려야 한다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export interface FoundVideo { id: string; title: string; channel: string; published: string; url: string; views: number | null; description: string; score: number }
export interface Channel { id: string; name: string; lang?: string }

const CHANNEL_RE = /^UC[\w-]{22}$/;

function unxml(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(xml); return m ? unxml(m[1]).trim() : ''; };

export function parseYoutubeFeed(xml: string): FoundVideo[] {
  const channel = tag(xml.split('<entry>')[0], 'title');
  const out: FoundVideo[] = [];
  for (const e of xml.split('<entry>').slice(1)) {
    const id = tag(e, 'yt:videoId');
    if (!/^[\w-]{11}$/.test(id)) continue;
    const views = /<media:statistics[^>]*views="(\d+)"/.exec(e)?.[1];
    out.push({ id, title: tag(e, 'title'), channel: tag(e, 'name') || channel, published: tag(e, 'published'), url: `https://www.youtube.com/watch?v=${id}`, views: views ? Number(views) : null, description: tag(e, 'media:description').slice(0, 300), score: 0 });
  }
  return out;
}

/** 조회수와 최신성으로 정렬 점수 (하루 평균 조회수 기준) */
export function rankVideos(vs: FoundVideo[], now = Date.now()): FoundVideo[] {
  for (const v of vs) {
    const days = Math.max(0.5, (now - Date.parse(v.published || '')) / 86400000 || 30);
    v.score = (v.views ?? 0) / days;
  }
  return vs.sort((a, b) => b.score - a.score);
}

export class Discovery {
  constructor(private file: string) {}
  channels(): Channel[] { try { return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Channel[]) : []; } catch { return []; } }
  addChannel(id: string, name: string): Channel[] {
    if (!CHANNEL_RE.test(id)) throw new Error('채널 ID는 UC로 시작하는 24자입니다 (채널 페이지 주소에서 확인)');
    const list = this.channels().filter((c) => c.id !== id);
    list.push({ id, name: name.slice(0, 60) || id });
    writeFileSync(this.file, JSON.stringify(list, null, 2));
    return list;
  }
  removeChannel(id: string): Channel[] { const list = this.channels().filter((c) => c.id !== id); writeFileSync(this.file, JSON.stringify(list, null, 2)); return list; }

  async fetchAll(fetcher: typeof fetch = fetch): Promise<{ videos: FoundVideo[]; errors: string[] }> {
    const videos: FoundVideo[] = []; const errors: string[] = [];
    for (const c of this.channels()) {
      try {
        const r = await fetcher(`https://www.youtube.com/feeds/videos.xml?channel_id=${c.id}`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        videos.push(...parseYoutubeFeed(await r.text()));
      } catch (e) { errors.push(`${c.name}: ${e instanceof Error ? e.message : e}`); }
    }
    return { videos: rankVideos(videos), errors };
  }
}
