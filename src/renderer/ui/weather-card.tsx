// 🌤 날씨 설정 (PC 제어판): 기본은 꺼짐. 켜기 전에 무엇을 어디로 보내는지 보여 주고 동의해야 켜진다.
import React, { useEffect, useState } from 'react';
import type { JarvisApi } from '../engine/api';
import { Modal } from './components';

export function WeatherCard({ api, toast }: { api: JarvisApi; toast: (m: string) => void }) {
  const [w, setW] = useState<any>(null);
  const [placeId, setPlaceId] = useState('seoul');
  const [ask, setAsk] = useState(false);
  const [now, setNow] = useState('');
  const load = () => api.weatherSettings().then((x) => { setW(x); if (x.placeId) setPlaceId(x.placeId); }).catch(() => {});
  useEffect(() => { load(); }, [api]); // eslint-disable-line
  if (!w) return null;
  const save = async (p: any) => { try { await api.saveWeather(p); await load(); } catch (e: any) { toast(e.message); } };
  const turnOn = () => (w.consentAt ? save({ enabled: true, placeId }) : setAsk(true));
  return (
    <div className="card" aria-labelledby="weather-title">
      <h2 id="weather-title">🌤 날씨</h2>
      <p className="subtitle">"오늘 날씨 어때?", "내일 비 와?"에 실제 날씨로 답합니다. 인터넷으로 날씨를 가져오므로 <b>기본은 꺼짐</b>입니다.</p>
      <div className="row">
        <label htmlFor="weather-place">지역</label>
        <select id="weather-place" value={placeId} onChange={(e) => { setPlaceId(e.target.value); if (w.enabled) save({ placeId: e.target.value }); }}>
          {w.places.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {w.placeId === 'custom' && <option value="custom">{w.name} (직접 입력)</option>}
        </select>
        {w.enabled
          ? <button className="big" onClick={() => save({ enabled: false }).then(() => toast('날씨를 껐습니다'))}>날씨 끄기</button>
          : <button className="big" onClick={turnOn}>날씨 켜기</button>}
        {w.enabled && <button className="small" onClick={() => api.weatherNow().then((x) => setNow(x.text), (e) => toast(e.message))}>지금 날씨 보기</button>}
      </div>
      <p className="setup-status" role="status">{w.enabled ? `켜짐 · ${w.name}` : '꺼짐 · 날씨를 물으면 "날씨 기능이 꺼져 있습니다"라고 답합니다 (지어내지 않음)'}</p>
      {now && <p className="notice">{now}</p>}
      {ask && (
        <Modal title="날씨 켜기" onClose={() => setAsk(false)}>
          <p className="setup-line">{w.consentText}</p>
          <p>보내는 지역: <b>{w.places.find((p: any) => p.id === placeId)?.name}</b> (위도·경도 소수 둘째 자리)</p>
          <div className="row">
            <button className="big" onClick={async () => { setAsk(false); await save({ enabled: true, consent: true, placeId }); toast('날씨를 켰습니다'); }}>동의하고 켜기</button>
            <button className="big" onClick={() => setAsk(false)}>취소</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
