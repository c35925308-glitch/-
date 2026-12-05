import './globals.css';
import type { Metadata, Viewport } from 'next';
import Nav from './nav';

export const metadata: Metadata = {
  title: 'ASTRA GLOBAL SHORTS AI 5.0',
  description: '해외 짜집기 쇼츠 자동 제작 - 실제 대사 투명 말풍선',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, title: 'ASTRA 쇼츠', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#0f1117' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <Nav />
        <main>{children}</main>
        <script dangerouslySetInnerHTML={{ __html: "if('serviceWorker' in navigator&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1')){navigator.serviceWorker.register('/sw.js').catch(()=>{})}" }} />
      </body>
    </html>
  );
}
