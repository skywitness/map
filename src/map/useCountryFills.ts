/**
 * 地圖上國家的顏色（WorldMap.tsx，2026-10-29 拆出來）：面量圖、類別圖的顏色放在 feature-state，換年份時漸變；圖例強調某一類時其他國家淡化。
 */
import { useEffect, useRef } from 'react';
import { bisectRight } from 'd3-array';
import type { GeoJSONSource, Map as MaplibreMap } from 'maplibre-gl';
import type { Indicator } from '../topics/types';
import type { CountryFeature } from './geometry';
import { categoryScale } from './categories';
import { setFineNoData } from './fineBorders';
import { choroplethScale } from './scales';
import {
  FILL_FADE_MIN_MS,
  FILL_FADE_MS,
  FILL_FADE_SHARE,
  FILL_SWITCH_MS,
  NO_DATA,
  NO_DATA_SOURCE,
  CATEGORY_HATCH_SOURCE,
  REDUCED_MOTION,
  classHeight,
  hatchOpacity,
  mixColor,
} from './worldMapLayers';
import type { RefObject } from 'react';
import { drawHatch, hatchImageId } from './overlayLayers';

/** WorldMap 的地圖狀態，抽出去的 effect 都要：地圖建好、資料圖層加上了才動作；換底圖時 revision 加一，圖層要重新加上 */
export interface MapContext {
  mapRef: RefObject<MaplibreMap | null>;
  installedRef: RefObject<boolean>;
  ready: boolean;
  revision: number;
}

export function useCountryFills(
  { mapRef, installedRef, ready, revision }: MapContext,
  {
    countries,
    shapeless,
    values,
    colorScale,
    categories,
    indicator,
    flagsOn,
    highlightCategory,
    threeD,
  }: {
    countries: CountryFeature[];
    shapeless: [string, [number, number]][];
    values: Map<string, number>;
    colorScale: ReturnType<typeof choroplethScale> | null;
    categories: ReturnType<typeof categoryScale> | null;
    indicator: Indicator;
    flagsOn: boolean;
    highlightCategory: number | null;
    /** 3D 打開時高度也漸變；平面時高度沒有畫出來，直接換 */
    threeD: boolean;
  },
): void {
  // 面量圖、類別圖的顏色（與面量圖的 3D 高度）放在 feature-state，換年份時只改狀態，不重送幾何。
  // 顏色換年份、換指標時漸變（FILL_FADE_MS）：feature-state 的改變 MapLibre 不會自己做過渡，所以逐格算中間色
  const fillShownRef = useRef(new Map<string, string>());
  /** 畫面上的 3D 高度（0–1） */
  const heightShownRef = useRef(new Map<string, number>());
  const fillFrameRef = useRef(0);
  const fillRevisionRef = useRef(-1);
  /** 上一次顏色改變的時間（performance.now()） */
  const fillChangedRef = useRef(-Infinity);
  /** 斜線的國家（data-nodata）上次設的是哪一組 */
  const noDataKeyRef = useRef('');
  /** 變形的類別的斜線上次設的是哪一組 */
  const hatchKeyRef = useRef('');
  /** 上一次的色階（換了就是換了指標或主題） */
  const scaleRef = useRef<object | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !installedRef.current) return;
    // 國旗地圖：國家本身不上色（data-fill 透明，見 3D 的 effect），on 讓國界照常畫在國旗上
    const on = indicator.layer.kind === 'choropleth' || indicator.layer.kind === 'categorical' || flagsOn;
    const thresholds = colorScale?.domain() ?? [];
    const colorOf = (v: number | undefined) =>
      // 類別圖裡不屬於任何一類（也沒有「其他」）的代碼當成無資料
      v === undefined ? null : colorScale ? colorScale(v) : (categories?.color(v) ?? null);
    /** iso3 → 要畫的顏色；shapeless 的國家只有 tiny 的圓點 */
    const target = new Map<string, string>();
    const heights = new Map<string, number>();
    const noData: CountryFeature[] = [];
    for (const c of countries) {
      const v = values.get(c.iso3);
      const color = colorOf(v);
      // 類別沒有高低，3D 時不拉高（只傾斜地圖），高度只給面量圖
      const h = on && v !== undefined && colorScale ? classHeight(thresholds, v) : 0;
      heights.set(c.iso3, h);
      map.setFeatureState({ source: 'countries', id: c.iso3 }, { on });
      // 有上色、沒資料的國家加斜線（data-nodata）；國旗地圖不畫
      if (on && !flagsOn && color === null) noData.push(c);
      map.setFeatureState({ source: 'tiny-columns', id: c.iso3 }, { on });
      map.setFeatureState({ source: 'tiny', id: c.iso3 }, { on: on && color !== null });
      target.set(c.iso3, on && color !== null ? color : NO_DATA);
    }
    // 變形的類別（CategoryDef.hatch）：底色已經是 base 那一類的顏色，再疊斜線（強調某一類時只留那一類的）
    const hatched: GeoJSON.Feature[] = [];
    if (categories && on) {
      for (const c of countries) {
        const v = values.get(c.iso3);
        const i = v === undefined ? null : categories.index(v);
        const item = i === null ? null : categories.items[i];
        if (!item?.hatch || (highlightCategory !== null && highlightCategory !== i)) continue;
        const pat = hatchImageId(item.hatch, 45);
        if (!map.hasImage(pat)) {
          const ratio = Math.min(2, Math.max(1, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1));
          const image = drawHatch(item.hatch, 45, ratio);
          if (image) map.addImage(pat, image, { pixelRatio: ratio });
        }
        hatched.push({ ...c.feature, properties: { ...c.feature.properties, pat } });
      }
    }
    const hatchKey = `${revision}|${hatched.map((f) => `${f.properties?.iso3}:${f.properties?.pat}`).join(',')}`;
    if (hatchKey !== hatchKeyRef.current) {
      hatchKeyRef.current = hatchKey;
      (map.getSource(CATEGORY_HATCH_SOURCE) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: hatched });
    }
    // 斜線的國家換了才換資料（播放時大多不變，不必每一年重切圖磚）
    const noDataKey = `${revision}|${noData.map((c) => c.iso3).join(',')}`;
    if (noDataKey !== noDataKeyRef.current) {
      noDataKeyRef.current = noDataKey;
      (map.getSource(NO_DATA_SOURCE) as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: noData.map((c) => c.feature),
      });
      // 縮放 FINE_ZOOM 以上的 1:10m 國界用 filter 選出同一批（fineBorders.ts）
      setFineNoData(
        map,
        noData.map((c) => c.iso3),
      );
    }
    const shapelessIds = new Set<string>();
    for (const [iso3] of shapeless) {
      const color = colorOf(values.get(iso3));
      map.setFeatureState({ source: 'tiny', id: iso3 }, { on: on && color !== null });
      target.set(iso3, color ?? NO_DATA);
      shapelessIds.add(iso3);
    }
    const paint = (iso3: string, fill: string) => {
      if (!shapelessIds.has(iso3)) {
        map.setFeatureState({ source: 'countries', id: iso3 }, { fill });
        map.setFeatureState({ source: 'tiny-columns', id: iso3 }, { fill });
      }
      map.setFeatureState({ source: 'tiny', id: iso3 }, { fill });
    };
    const shownHeights = heightShownRef.current;
    const raise = (iso3: string, h: number) => {
      map.setFeatureState({ source: 'countries', id: iso3 }, { h });
      map.setFeatureState({ source: 'tiny-columns', id: iso3 }, { h });
      shownHeights.set(iso3, h);
    };

    const shown = fillShownRef.current;
    const now = performance.now();
    // 換了指標、主題（色階換了）：慢一點（FILL_SWITCH_MS），看得出整張地圖換成另一個指標（2026-10-30）
    const scale = colorScale ?? categories;
    const switched = scaleRef.current !== null && scaleRef.current !== scale;
    scaleRef.current = scale;
    // 漸變的時間：單獨一次變化（點時間軸）是 FILL_FADE_MS；播放時連續變化，只用間隔的 FILL_FADE_SHARE，
    // 下一年來之前就變完，顏色不會落後（2026-10-29 以前播放時不漸變，一格一格跳）
    const duration = switched ? FILL_SWITCH_MS : Math.min(FILL_FADE_MS, (now - fillChangedRef.current) * FILL_FADE_SHARE);
    // 換底圖後 feature-state 都清掉了，第一次畫、拖時間軸（間隔太短）、使用者要求減少動態效果時直接換
    const fade =
      revision === fillRevisionRef.current &&
      shown.size > 0 &&
      duration >= FILL_FADE_MIN_MS * FILL_FADE_SHARE &&
      !matchMedia(REDUCED_MOTION).matches;
    fillRevisionRef.current = revision;
    fillChangedRef.current = now;
    if (!fade || !threeD) for (const [iso3, h] of heights) raise(iso3, h);
    if (!fade) {
      for (const [iso3, fill] of target) {
        paint(iso3, fill);
        shown.set(iso3, fill);
      }
      return;
    }
    const lifts = [...heights].flatMap(([iso3, to]) => {
      const from = shownHeights.get(iso3) ?? 0;
      return from === to ? [] : [{ iso3, from, to }];
    });
    const changes = [...target].flatMap(([iso3, to]) => {
      const from = shown.get(iso3) ?? to;
      return from === to ? [] : [{ iso3, from, to }];
    });
    if (!changes.length && !lifts.length) return;
    const start = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - (1 - k) ** 3;
      for (const { iso3, from, to } of changes) {
        const fill = k === 1 ? to : mixColor(from, to, eased);
        paint(iso3, fill);
        shown.set(iso3, fill);
      }
      for (const { iso3, from, to } of lifts) raise(iso3, k === 1 ? to : from + (to - from) * eased);
      if (k < 1) fillFrameRef.current = requestAnimationFrame(step);
    };
    fillFrameRef.current = requestAnimationFrame(step);
    // 漸變到一半又換年份：從畫面上現在的中間色接著變（shown 已經記下）
    return () => cancelAnimationFrame(fillFrameRef.current);
  }, [revision, countries, shapeless, values, colorScale, categories, indicator.layer.kind, flagsOn]);

  // 強調圖例上的某一類（類別圖）或某一級（面量圖，d3 的 scaleThreshold 也是用 bisectRight 分級），其他國家淡化
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !installedRef.current) return;
    const thresholds = colorScale?.domain();
    const classOf = (v: number) => (categories ? categories.index(v) : thresholds ? bisectRight(thresholds, v) : null);
    const dimOf = (v: number | undefined) =>
      highlightCategory !== null && (categories !== null || colorScale !== null) && (v === undefined || classOf(v) !== highlightCategory);
    for (const c of countries) {
      const dim = dimOf(values.get(c.iso3));
      map.setFeatureState({ source: 'countries', id: c.iso3 }, { dim });
      map.setFeatureState({ source: 'tiny', id: c.iso3 }, { dim });
    }
    for (const [iso3] of shapeless) {
      map.setFeatureState({ source: 'tiny', id: iso3 }, { dim: dimOf(values.get(iso3)) });
    }
    if (map.getLayer('data-nodata')) {
      map.setPaintProperty('data-nodata', 'fill-opacity', hatchOpacity(highlightCategory !== null && (categories !== null || colorScale !== null)));
    }
  }, [revision, countries, shapeless, values, categories, colorScale, highlightCategory]);
}
