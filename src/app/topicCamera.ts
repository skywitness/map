/**
 * 換主題、換指標時地圖自己轉到資料所在的地方（2026-12-24，第三輪美化）。
 * - 主題或指標有設定 `focus`（南極、台灣、北極航道）：換過來就移過去（2026-10-30 起）。
 * - 沒有設定、資料只有某一區的（歐盟統計局的指標只有歐洲）：資料到了就轉到那一區；已經看得到大半就不動。
 * - 資料遍布全球的：鏡頭還停在上一次自己移到的地方（使用者沒動過地圖）時，轉回預設的視角。
 * 選了國家時都不動。真正的移動在 WorldMap 的 focusBox（使用者要求減少動態效果時，MapLibre 直接跳過去）
 */
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { coveredCountries, regionOf } from '../map/coverage';
import type { FocusTarget } from '../map/focus';
import type { CountryFeature } from '../map/geometry';
import type { Indicator, IndicatorData, Topic } from '../topics/types';

/** 自己轉到某一區時最多放大到這一級：只有一國有資料時不要貼得太近 */
const REGION_MAX_ZOOM = 4.5;

export function useTopicCamera({
  topic,
  indicator,
  item,
  year,
  data,
  loading,
  features,
  country,
  onMap,
  move,
}: {
  topic: Topic;
  indicator: Indicator;
  item: string | null;
  year: number;
  data: IndicatorData | null;
  loading: boolean;
  features: CountryFeature[] | null;
  /** 選取的國家 */
  country: string | null;
  /** 地圖檢視（排名表、分析沒有地圖，回到地圖時再看一次） */
  onMap: boolean;
  move: Dispatch<SetStateAction<FocusTarget | null>>;
}): void {
  const focus = indicator.focus ?? topic.focus;
  // 還沒移動過就不必「回到預設」（第一個畫面不多畫一次）
  const go = (target: Omit<FocusTarget, 'key' | 'auto'>) =>
    move((f) => (target.box || f ? { ...target, auto: true, key: (f?.key ?? 0) + 1 } : f));
  useEffect(() => {
    // 主題的 focus 可以依年份給（板塊漂移：那個年代的大陸在哪裡），只在換過來時看一次
    if (focus && !country) go({ box: typeof focus === 'function' ? focus(year) : focus });
  }, [topic.id, indicator.focus]);

  const ready = onMap && !focus && !loading && features !== null;
  useEffect(() => {
    if (!ready || country) return;
    // 國家不上色（點、線的主題，國家的值只給排名表）與網格：圖上的東西不在國家的值裡，看不出範圍，當成全球；
    // 只有某一區的點圖（日本的櫻花、歐洲城市）在指標寫 focus
    const byCountry = data && indicator.layer.kind !== 'none' && !indicator.grid && !indicator.bareMap && !topic.bareMap;
    const covered = byCountry ? new Set(coveredCountries(data, indicator.layer.kind)) : null;
    const region = covered && regionOf(features.filter((f) => covered.has(f.iso3)).map((f) => f.anchor));
    go(region ? { ...region, maxZoom: REGION_MAX_ZOOM } : { box: null });
    // 換年份不動；選取、取消選取國家也不動
  }, [topic.id, indicator.id, item, ready]);
}
