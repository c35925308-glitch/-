'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ITEMS = [['/', '🏠 홈'], ['/discover', '🌍 영상 발굴'], ['/jobs', '⏳ 작업'], ['/settings', '⚙️ 설정']] as const;

export default function Nav() {
  const p = usePathname();
  return (
    <div className="top">
      <div className="brand">ASTRA <b>GLOBAL SHORTS</b> AI 5.0</div>
      <nav className="nav">{ITEMS.map(([href, label]) => <Link key={href} href={href} className={(href === '/' ? p === '/' : p.startsWith(href)) ? 'on' : ''}>{label}</Link>)}</nav>
    </div>
  );
}
