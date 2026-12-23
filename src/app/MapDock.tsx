import type { ReactNode } from 'react';
import { useT } from '../i18n';
import type { LayoutPrefs } from '../lib/layoutPrefs';
import type { Topic } from '../topics/types';

/*
 * 地圖下方卡片（App.tsx 的 .map-dock，寬螢幕的地圖檢視）裡的時間軸與資料來源（含說明、國界聲明與「關於這個網站」）。
 * 跟頂列的「版面」選單是同一份偏好（lib/layoutPrefs.ts），記在這台裝置。嵌入模式不放鈕（嵌入照樣都顯示）。
 * 2026-12-23 拿掉 ⓘ 左邊的兩顆開關：跟每一段右上角的收起鈕作用一樣
 */

type DockPartKey = 'time' | 'sources';

/** 圖例同款的箭頭（WorldMap.tsx 的 .map-legend-toggle）：打開時朝下（按了收起），收起時朝上（按了打開） */
function Chevron({ up }: { up: boolean }) {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d={up ? 'M3 7.5 6 4.5 9 7.5' : 'M3 4.5 6 7.5 9 4.5'} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 「資料來源：A、B、C」：收成一行時的字（來源重複的名稱只寫一次） */
function useSourcesText(topic: Topic): { text: string; count: number } {
  const t = useT();
  const names = [...new Set(topic.sources.map((s) => s.name))];
  return { text: t.sources + names.join(t.listSeparator), count: names.length };
}

/**
 * 卡片裡的一段（2026-11-10，使用者要求「如同圖例一樣加按鈕可以按下來直接收起」）：右上角一顆跟圖例一樣的小圓鈕
 * （一半在卡片或分隔線外），按了收起這一段：時間軸變成「時間軸 ˄」（MapDockPills），資料來源剩一行（SourcesLine）。
 * 收起時時間軸只是 hidden，照樣掛著（← → 換年份、空白鍵播放照樣能用）
 */
export function DockPart({
  part,
  open,
  collapsible,
  onHide,
  children,
}: {
  part: DockPartKey;
  open: boolean;
  collapsible: boolean;
  onHide: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const label = part === 'time' ? t.hideTime : t.hideSources;
  return (
    <div className={`map-dock-part is-${part}`} hidden={!open}>
      {collapsible && (
        <button type="button" className="map-legend-toggle" aria-expanded={true} aria-label={label} title={label} onClick={onHide}>
          <Chevron up={false} />
        </button>
      )}
      {children}
    </div>
  );
}

/** 時間軸下面收成一行的資料來源（2026-12-23，預設就是這樣，原本四、五行蓋住地球的下緣）：整行都能按，打開全部 */
export function SourcesLine({ topic, onOpen }: { topic: Topic; onOpen: () => void }) {
  const t = useT();
  const { text, count } = useSourcesText(topic);
  return (
    <button type="button" className="sources-line" aria-expanded={false} title={t.showSources} onClick={onOpen}>
      <span>{text}</span>
      {count > 1 && <span>{t.sourceCount(count)}</span>}
      <Chevron up />
    </button>
  );
}

/** 收起來的時間軸；時間軸也沒有的時候，資料來源那一行改成一顆，跟收起的圖例一樣 */
export function MapDockPills({
  topic,
  prefs,
  hasTime,
  onChange,
}: {
  topic: Topic;
  prefs: LayoutPrefs;
  hasTime: boolean;
  onChange: (patch: Partial<LayoutPrefs>) => void;
}) {
  const t = useT();
  const { text } = useSourcesText(topic);
  const time = hasTime && !prefs.time;
  const sources = !prefs.sources && !(hasTime && prefs.time);
  if (!time && !sources) return null;
  return (
    <div className="map-dock-pills" role="group" aria-label={t.mapDockToggles}>
      {time && (
        <button type="button" className="map-legend-toggle" aria-expanded={false} aria-label={t.showTime} title={t.showTime} onClick={() => onChange({ time: true })}>
          <span>{t.dockTime}</span>
          <Chevron up />
        </button>
      )}
      {sources && (
        <button type="button" className="map-legend-toggle" aria-expanded={false} title={t.showSources} onClick={() => onChange({ sources: true })}>
          <span className="pill-sources">{text}</span>
          <Chevron up />
        </button>
      )}
    </div>
  );
}
