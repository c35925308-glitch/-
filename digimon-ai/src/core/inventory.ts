// 아이템 분류와 인벤토리 추천 (판매·삭제는 절대 자동 실행하지 않고 사용자 확인 필요)
export type ItemCategory = 'potion' | 'equipment' | 'evolution' | 'material' | 'quest' | 'consumable' | 'cash' | 'etc';

const CATS: { cat: ItemCategory; re: RegExp }[] = [
  { cat: 'potion', re: /물약|포션|회복|HP|DS|potion/i },
  { cat: 'evolution', re: /진화|디지코어|X-?항체|부화|알\b|데이터|칩셋|evolution/i },
  { cat: 'equipment', re: /무기|갑옷|장비|반지|목걸이|귀걸이|벨트|글러브|헬멧|코스튬|equip/i },
  { cat: 'quest', re: /퀘스트|증표|조각|임무|quest/i },
  { cat: 'cash', re: /캐시|프리미엄|부스터|cash/i },
  { cat: 'consumable', re: /주문서|스크롤|부적|버프|경험치\s*증가|ticket|티켓/i },
  { cat: 'material', re: /재료|광석|가죽|파편|결정|material/i },
];

export function classifyItem(name: string): ItemCategory {
  for (const c of CATS) if (c.re.test(name)) return c.cat;
  return 'etc';
}

export function isRare(name: string, keywords: string[]): boolean {
  return keywords.some((k) => k && name.toLowerCase().includes(k.toLowerCase()));
}

export function isProtected(name: string, keywords: string[]): boolean {
  const cat = classifyItem(name);
  return cat === 'evolution' || cat === 'cash' || cat === 'quest' || isRare(name, keywords);
}

export interface InvItem { name: string; count: number }
export type InvAdvice = { name: string; count: number; category: ItemCategory; advice: 'keep' | 'protect' | 'store' | 'sell-candidate'; reason: string; needsConfirm: boolean };

export function adviseInventory(items: InvItem[], protectedKeywords: string[], rareKeywords: string[]): InvAdvice[] {
  return items.map((it) => {
    const category = classifyItem(it.name);
    if (isProtected(it.name, [...protectedKeywords, ...rareKeywords])) return { ...it, category, advice: 'protect', reason: '중요 아이템 보호 (판매·삭제 금지)', needsConfirm: true };
    if (category === 'potion' || category === 'consumable') return { ...it, category, advice: 'keep', reason: '사냥에 필요한 소모품', needsConfirm: false };
    if (category === 'material' && it.count >= 50) return { ...it, category, advice: 'store', reason: '창고 보관 추천', needsConfirm: true };
    if (category === 'etc' || category === 'equipment') return { ...it, category, advice: 'sell-candidate', reason: '판매 후보 - 직접 확인 후 판매하세요', needsConfirm: true };
    return { ...it, category, advice: 'keep', reason: '보유', needsConfirm: false };
  });
}
