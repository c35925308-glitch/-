import { describe, expect, it } from 'vitest';
import { discover, growthPerHour, videoStats } from '../src/main/youtube';

const res = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as unknown as Response;

function fakeYoutube(hiddenViews = false) {
  return (async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/search')) return res({ items: [{ id: { videoId: 'v1' } }, { id: { videoId: 'v2' } }] });
    if (u.pathname.endsWith('/videos')) return res({ items: u.searchParams.get('id')!.split(',').map((id) => ({
      id, snippet: { title: '드라마 ' + id + ' 명장면', channelTitle: 'KBS Drama', publishedAt: '2026-11-20T00:00:00Z', thumbnails: { high: { url: 'https://i.ytimg.com/x.jpg' } } },
      statistics: hiddenViews ? { likeCount: '10' } : { viewCount: '120000', likeCount: '3000', commentCount: '400' }, status: { license: 'youtube' }, contentDetails: { duration: 'PT3M10S' },
    })) });
    if (u.pathname.endsWith('/commentThreads')) return res({ items: [{ snippet: { topLevelComment: { snippet: { textDisplay: '소름 미쳤다 사이다', likeCount: 5 } } } }] });
    return res({}, false, 404);
  }) as unknown as typeof fetch;
}

function memDb() {
  const rows = new Map<string, unknown>(); const snaps: Record<string, Array<{ taken_at: string; views: number }>> = {};
  return {
    rows,
    hasDiscovery: (id: string) => rows.has(id), countFoundOn: () => rows.size, upsertDiscovery: (r: { video_id: string }) => void rows.set(r.video_id, r),
    snapshots: (id: string) => snaps[id] ?? [], addSnapshot: (id: string, v: number) => void (snaps[id] ??= []).push({ taken_at: new Date().toISOString(), views: v }),
  };
}

describe('인기 드라마 발굴', () => {
  it('조회수가 비공개면 숫자를 만들지 않고 null', async () => {
    const s = await videoStats(fakeYoutube(true), 'k', ['v1']);
    expect(s[0].views).toBeNull();
    expect(s[0].comments).toBeNull();
  });
  it('증가 추세는 이전 기록이 없으면 null (추정 금지)', () => expect(growthPerHour([], 100)).toBeNull());
  it('중복 제외 + 하루 최대 개수', async () => {
    const db = memDb();
    const q = [{ label: '한국', q: '드라마', region: 'KR', lang: 'ko', category: 'korean' as const, order: 'viewCount' as const }];
    const r1 = await discover(fakeYoutube(), 'k', db, { queries: q, limitPerDay: 20 });
    expect(r1.added.length).toBe(2);
    expect(r1.added[0].views).toBe(120000);
    const r2 = await discover(fakeYoutube(), 'k', db, { queries: q, limitPerDay: 20 });
    expect(r2.added.length).toBe(0);
    expect(r2.skipped).toBe(2);
    const r3 = await discover(fakeYoutube(), 'k', memDb(), { queries: q, limitPerDay: 1 });
    expect(r3.added.length).toBe(1);
  });
  it('API 키가 없으면 실행하지 않는다', async () => {
    await expect(discover(fakeYoutube(), '', memDb())).rejects.toThrow(/API 키/);
  });
});
