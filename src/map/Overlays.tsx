import { useEffect, useState } from 'react';
import { heatRamp } from './heatRamps';
import { ISOBATH_COLOR } from './isobathStyle';
import { tr, useLang, useT, type Text } from '../i18n';
import { saveClusterPref } from '../lib/clusterPref';
import { fixed } from '../lib/format';
import type { PointsOverlay } from '../topics/types';
import { setClassGridOnly } from './classGridHighlight';
import { LIGHTS_LOOK, MOON_COLOR, MOON_LOOK, NIGHT_LOOK, nightAlphas, SUN_COLOR } from './nightLook';
import { DEEP_BLUE, MAP_TOKENS, type Tokens } from '../theme/tokens';
import { DEFAULT_LAYERS as LAYER_DEFAULTS, type LayerVisibility, type OverlayLayer } from './overlayData';

// 資料的部分在 overlayData.ts（首頁的程式與側欄只要它）；地圖這邊照舊從這裡 import
export {
  type LayerVisibility,
  DEFAULT_LAYERS,
  decodeRailways,
  type DecodedLines,
  decodeLines,
  concatLines,
  decodePoints,
  type OverlayLayer,
  overlayVisible,
} from './overlayData';

/** 點圖層的半徑（px，縮放 2 時）：固定值，或依欄位在 stops 之間線性內插 */
export function pointRadius(def: PointsOverlay, value: number | null): number {
  return interpolateStops(def.radius, value);
}

/** 固定值，或依欄位在 stops [[值, 大小], …] 之間線性內插（點的半徑、線寬） */
export function interpolateStops(size: number | { stops: [number, number][] }, value: number | null): number {
  if (typeof size === 'number') return size;
  const stops = size.stops;
  if (value === null) return stops[0][1];
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [x1, r1] = stops[i];
    if (value <= x1) {
      const [x0, r0] = stops[i - 1];
      return r0 + ((value - x0) / (x1 - x0)) * (r1 - r0);
    }
  }
  return stops[stops.length - 1][1];
}

/** 圖例上的一個符號 */
/** 圖例的斜線（18 × 10 的框裡，x 1.5–16.5、y 1–9）：依方向每隔 4 px 一條，裁到框裡 */
export function hatchLines(angle: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const [x0, x1, y0, y1] = [1.5, 16.5, 1, 9];
  if (angle === 0) {
    for (const y of [3, 5, 7]) out.push([x0, y, x1, y]);
  } else if (angle === 90) {
    for (let x = 4; x < x1; x += 3.5) out.push([x, y0, x, y1]);
  } else {
    // 45°：x − (y1 − y) = c；135°：x − (y − y0) = c，c 每隔 4
    for (let c = x0 - 8; c < x1; c += 4) {
      const pts: [number, number][] = [];
      const at = (y: number) => c + (angle === 45 ? y1 - y : y - y0);
      for (const y of [y0, y1]) {
        const x = at(y);
        if (x >= x0 && x <= x1) pts.push([x, y]);
      }
      for (const x of [x0, x1]) {
        const y = angle === 45 ? y1 - (x - c) : y0 + (x - c);
        if (y > y0 && y < y1) pts.push([x, y]);
      }
      if (pts.length >= 2) out.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
    }
  }
  return out;
}

export interface OverlaySwatch {
  /**
   * band：半透明的帶子加上兩側的邊與中間的線（有 fill 的線圖層，例如日食的路徑）；
   * fill：一塊半透明的色塊（晝夜的夜色，opacity 是它的不透明度；0 是只有外框的白天）；
   * hatch：外框加上斜線（防空識別區，LinesOverlayDef.fill.hatch，angle 是線的方向）
   */
  shape: 'line' | 'dash' | 'dot' | 'triangle' | 'shade' | 'band' | 'fill' | 'hatch';
  /** hatch 的線的方向（度） */
  angle?: number;
  /** 線寬或半徑（px） */
  size: number;
  color: string;
  opacity?: number;
  /** fill 的色塊底下墊的顏色（像地圖的陸地：淺色底圖米白、深色底圖深藍灰） */
  base?: string;
  /** 圓點的樣式（PointsOverlayDef.look：空心粗框、空心細框、灰色），跟地圖上的一樣 */
  look?: 'hollow' | 'faint' | 'muted';
}

/** 圓點樣式在圖例上的畫法（overlayLayers.ts 的 lookPaint）：填色、填色不透明度、框的顏色與粗細 */
export function lookSwatch(look: OverlaySwatch['look'], color: string) {
  if (look === 'hollow') return { fill: color, fillOpacity: 0.12, stroke: color, strokeWidth: 1.6 };
  if (look === 'faint') return { fill: color, fillOpacity: 0, stroke: color, strokeWidth: 1 };
  if (look === 'muted') return { fill: MAP_TOKENS.inkMuted, fillOpacity: 0.6, stroke: '#ffffff', strokeWidth: 0.8 };
  return { fill: color, fillOpacity: 1, stroke: '#ffffff', strokeWidth: 0.8 };
}

/** 晝夜圖層的圖例：白天、三種曙暮光、夜晚的色塊（太陽在地平線下幾度），加上太陽直射點 */
const NIGHT_ROWS: { label: Text }[] = [
  { label: { zh: '白天', en: 'Day' } },
  { label: { zh: '民用曙暮光（太陽在地平線下 0.8°–6°）', en: 'Civil twilight (sun 0.8°–6° below the horizon)' } },
  { label: { zh: '航海曙暮光（6°–12°）', en: 'Nautical twilight (6°–12°)' } },
  { label: { zh: '天文曙暮光（12°–18°）', en: 'Astronomical twilight (12°–18°)' } },
  { label: { zh: '夜晚（18° 以下）', en: 'Night (more than 18°)' } },
];
const NIGHT_TITLE: Text = { zh: '晝夜與晨昏', en: 'Day, twilight and night' };
const MOON_TITLE: Text = { zh: '月亮在哪裡', en: 'Where the moon is' };
/** 夜色色塊（與面的分類）底下墊的顏色：彩色地形的陸地、深藍底圖的陸地 */
const NIGHT_BASE = { light: '#ece6d6', dark: '#33435a' };
/** 類別網格預設的不透明度（ClassGridOverlayDef.opacity） */
export const CLASS_GRID_OPACITY = 0.85;
/** 疊在海上的面的色塊底下墊的顏色：彩色地形、深藍底圖的海 */
const SEA_BASE = { light: '#9ebdff', dark: DEEP_BLUE.sea };

/** 一般疊加圖層的圖例：開關那一列的符號，加上打開時下面的分級說明（顏色分級、大小） */
export interface OverlayKey {
  swatch: OverlaySwatch;
  label: string;
  /**
   * chips：一格一格的小色塊加短名稱（類別網格的 30 類），hint 是滑過時的全名；
   * classValue 是類別網格的代碼，滑過時地圖只亮那一類（classGridHighlight.ts）
   */
  details: {
    title?: string;
    layout: 'rows' | 'sizes' | 'chips';
    rows: (OverlaySwatch & { label: string; hint?: string; classValue?: number; pointClass?: number })[];
  }[];
}

/** 線、點的外框與中性色：大小圖例不代表顏色，用中性的深灰 */
const SIZE_KEY_COLOR = MAP_TOKENS.inkMuted;

/**
 * 一般疊加圖層的圖例。tokens 是介面的配色：圖例卡片跟著深淺色切換，中性的深灰線（板塊邊界）
 * 在深色卡片上看不到，換成介面的文字色（跟鐵路一樣）。
 */
export function overlayKey(o: OverlayLayer, tokens?: Tokens, darkMap = false): OverlayKey {
  if (o.kind === 'tiles') {
    // 點陣圖磚（舊地圖、舊航照）：陰影色塊，說明寫在下面
    return {
      swatch: { shape: 'shade', size: 5, color: '#8a7a5c' },
      label: o.def.label,
      details: o.def.note ? [{ layout: 'rows', rows: [{ shape: 'shade', size: 5, color: '#8a7a5c', label: o.def.note }] }] : [],
    };
  }
  if (o.kind === 'wind') {
    // 粒子是一個顏色的小點：符號是一串由淡到濃的點，說明寫在下面
    const color = darkMap ? o.def.color.dark : o.def.color.light;
    return {
      swatch: { shape: 'dot', size: 3, color },
      label: o.def.label,
      details: [{ layout: 'rows', rows: [{ shape: 'dot', size: 3, color, label: o.def.legend }] }],
    };
  }
  if (o.kind === 'classGrid') {
    // 依分組（A 熱帶…）一組一列小色塊，色塊墊在像地圖陸地的底色上、跟地圖一樣的不透明度
    const base = darkMap ? NIGHT_BASE.dark : NIGHT_BASE.light;
    const opacity = o.def.opacity ?? CLASS_GRID_OPACITY;
    const details: OverlayKey['details'] = o.def.groups.map((title, g) => ({
      title,
      layout: 'chips',
      rows: o.def.classes
        .filter((c) => c.group === g)
        .map((c) => ({ shape: 'fill' as const, size: 5, color: c.color, opacity, base, label: c.short, hint: `${c.short} ${c.label}`, classValue: c.value })),
    }));
    const first = o.def.classes[0];
    return { swatch: { shape: 'fill', size: 5, color: first?.color ?? '#888888', opacity, base }, label: o.def.label, details };
  }
  if (o.kind === 'liveGrid') {
    // 一個顏色、依數值調不透明度：每一格是那個值的不透明度，墊在像地圖陸地的底色上
    const color = darkMap ? o.def.color.dark : o.def.color.light;
    const base = darkMap ? NIGHT_BASE.dark : NIGHT_BASE.light;
    const alpha = (v: number) => interpolateStops({ stops: o.def.opacity }, v);
    const rows = o.def.legend.rows.map((r) => ({ shape: 'fill' as const, size: 5, color, opacity: alpha(r.value), base, label: r.label }));
    return {
      swatch: { shape: 'fill', size: 5, color, opacity: alpha(o.def.opacity[o.def.opacity.length - 1][0]), base },
      label: o.def.label,
      details: [{ title: o.def.legend.title, layout: 'rows', rows }],
    };
  }
  if (o.kind === 'moon') {
    const look = darkMap ? MOON_LOOK.dark : MOON_LOOK.light;
    const base = darkMap ? NIGHT_BASE.dark : NIGHT_BASE.light;
    return {
      swatch: { shape: 'fill', size: 5, color: look.color, opacity: look.ring, base },
      label: o.def.label,
      details: [
        {
          title: tr(MOON_TITLE),
          layout: 'rows',
          rows: [
            { shape: 'line' as const, size: 2, color: look.color, label: o.def.edgeLabel },
            { shape: 'fill' as const, size: 5, color: look.color, opacity: look.opacity, base, label: o.def.upLabel },
            { shape: 'dot' as const, size: 4.5, color: MOON_COLOR, label: o.def.pointLabel },
          ],
        },
      ],
    };
  }
  if (o.kind === 'night') {
    const color = (darkMap ? NIGHT_LOOK.dark : NIGHT_LOOK.light).color;
    const alphas = [0, ...nightAlphas(darkMap)];
    const base = darkMap ? NIGHT_BASE.dark : NIGHT_BASE.light;
    return {
      swatch: { shape: 'fill', size: 5, color, opacity: alphas[4], base },
      label: o.def.label,
      details: [
        {
          title: tr(NIGHT_TITLE),
          layout: 'rows',
          rows: [
            ...NIGHT_ROWS.map((r, i) => ({ shape: 'fill' as const, size: 5, color, opacity: alphas[i], base, label: tr(r.label) })),
            // 夜半邊的燈光（暖黃色的小點）
            ...(o.def.lights
              ? [{ shape: 'dot' as const, size: 3, color: LIGHTS_LOOK.color, label: o.def.lights.label }]
              : []),
            { shape: 'dot' as const, size: 4.5, color: SUN_COLOR, label: o.def.sunLabel },
          ],
        },
      ],
    };
  }
  if (o.kind === 'lines') {
    const { def } = o;
    // 只有熱度圖的線圖層（航海日誌的航線密度）：熱度色的色塊
    if (def.heat?.only) {
      return {
        swatch: { shape: 'fill', size: 5, color: heatRamp(def.heat.ramp)[3][1], opacity: 0.85 },
        label: def.label,
        details: [{ layout: 'rows', rows: [{ shape: 'fill', size: 5, color: heatRamp(def.heat.ramp)[3][1], opacity: 0.85, label: def.heat.label }] }],
      };
    }
    // onlyTypes：圖例也只列畫出來的那幾類
    const classes =
      typeof def.color === 'string' ? null : def.color.classes.filter((c) => !def.onlyTypes || def.onlyTypes.includes(c.value));
    const neutral: Record<string, string> = tokens
      ? { [MAP_TOKENS.ink]: tokens.ink, [MAP_TOKENS.inkSecondary]: tokens.inkSecondary, [MAP_TOKENS.inkMuted]: tokens.inkMuted }
      : {};
    // 依欄位變粗的線，開關與顏色分級的符號用中間那一級的線寬
    const typical = typeof def.width === 'number' ? def.width : def.width.stops[Math.floor(def.width.stops.length / 2)][1];
    // 有 fill、每個環都畫外框的圖層畫成帶子（日食的路徑）；fill 只給部分分類外框時（地球的另一邊），線的分類是普通的線
    const banded = Boolean(def.fill) && def.fill?.outline === undefined;
    const lineSwatch = (color: string, dash?: boolean): OverlaySwatch => ({
      shape: banded ? 'band' : dash ? 'dash' : 'line',
      size: Math.max(1.5, typical),
      color: neutral[color] ?? color,
    });
    // 深色底圖上有另一個顏色的分類（河流的紫 → 淡紫），圖例跟地圖畫的一樣
    const classColor = (c: { color: string; dark?: string }) => (darkMap && c.dark ? c.dark : c.color);
    // 面的分類（地球的另一邊翻過去的陸地）：半透明的色塊，墊在像地圖陸地的底色上，不透明度跟地圖一樣
    const areaSwatch = (c: { value: number; color: string; dark?: string; area?: 'land' | 'sea' }): OverlaySwatch => {
      const [light, dark] = def.fill?.typeOpacity?.[c.value] ?? [def.fill?.opacity ?? 0.3, def.fill?.darkOpacity ?? def.fill?.opacity ?? 0.3];
      const base = c.area === 'sea' ? SEA_BASE : NIGHT_BASE;
      // 中性的深灰在深色底圖上換成淺色（跟地圖上的 ON_DARK 一樣）；色塊墊著地圖的底色，不跟著介面換
      const color = darkMap && !c.dark && c.color === MAP_TOKENS.ink ? '#f0efec' : classColor(c);
      return { shape: 'fill', size: 5, color, opacity: darkMap ? dark : light, base: darkMap ? base.dark : base.light };
    };
    // 斜線的面（防空識別區）：外框加上那一類方向的斜線，跟地圖上一樣
    const hatchSwatch = (c: (NonNullable<typeof classes>)[number]): OverlaySwatch | null => {
      const angle = def.fill?.hatch?.[c.value];
      return angle === undefined ? null : { shape: 'hatch', size: Math.max(1.5, typical), color: classColor(c), angle };
    };
    const swatchOf = (c: (NonNullable<typeof classes>)[number]) =>
      hatchSwatch(c) ?? (c.area ? areaSwatch(c) : lineSwatch(classColor(c), c.dash));
    const details: OverlayKey['details'] = [];
    if (classes && typeof def.color !== 'string' && def.keyClasses !== false) {
      details.push({
        title: def.color.title,
        layout: 'rows',
        rows: classes.map((c) => ({ ...swatchOf(c), label: c.label })),
      });
    }
    if (def.sizeLegend) {
      const { title, values, format } = def.sizeLegend;
      const ink = tokens?.inkSecondary ?? SIZE_KEY_COLOR;
      details.push({
        title,
        layout: 'rows',
        rows: values.map((v) => ({ shape: 'line', size: interpolateStops(def.width, v), color: ink, label: format(v) })),
      });
    }
    return {
      swatch: classes ? swatchOf(classes[0]) : lineSwatch(def.color as string),
      label: def.label,
      details,
    };
  }
  const { def } = o;
  const shape = def.shape === 'triangle' ? 'triangle' : 'dot';
  const classes = typeof def.color === 'string' ? null : def.color;
  const details: OverlayKey['details'] = [];
  if (classes) {
    details.push({
      title: classes.title,
      layout: 'rows',
      // pointClass：圖例上可以點來關掉、打開這一類（城3）
      rows: classes.classes.map((c, i) => ({ shape, size: 4, color: c.color, label: c.label, pointClass: i })),
    });
  }
  if (def.heatmap) {
    // 熱度圖（縮小時，點多的指標）：一格中間的顏色
    details.push({ layout: 'rows', rows: [{ shape: 'fill', size: 5, color: heatRamp(def.heatmap.ramp)[3][1], opacity: 0.85, label: def.heatmap.label }] });
  }
  if (def.sizeLegend) {
    const { title, values, format } = def.sizeLegend;
    details.push({
      title,
      layout: 'sizes',
      rows: values.map((v) => ({ shape, size: pointRadius(def, v), color: SIZE_KEY_COLOR, label: format(v) })),
    });
  }
  return {
    swatch: {
      shape,
      size: Math.min(5, typeof def.radius === 'number' ? def.radius : 4),
      color: classes ? classes.classes[0].color : (def.color as string),
      ...(def.look ? { look: def.look } : {}),
    },
    label: def.label,
    details,
  };
}

/** 圖層的圖例：畫面上的開關與匯出的圖片共用 */
export interface LayerKey {
  key: Exclude<keyof LayerVisibility, 'extra' | 'hiddenClasses' | 'clusters'>;
  /** relief：只有地形圖（海拔主題的 kind 'terrain' 指標）才有的 */
  source: 'railways' | 'airports' | 'terrain' | 'relief' | 'satellite' | 'satelliteExtra' | 'isobaths';
  label: Text;
  /** 線（鐵路）、圓點（機場）或陰影色塊（地形陰影），size 是線寬或半徑（px） */
  shape: 'line' | 'dot' | 'shade';
  size: number;
  /** 跟地圖上一樣的顏色（等深線的藍）；沒寫時線用介面的文字色 */
  color?: string;
}

export const LAYER_KEYS: LayerKey[] = [
  { key: 'railways', source: 'railways', label: { zh: '鐵路', en: 'Railways' }, shape: 'line', size: 1.2 },
  {
    key: 'largeAirports',
    source: 'airports',
    label: { zh: '大型機場', en: 'Large airports' },
    shape: 'dot',
    size: 4,
  },
  {
    key: 'mediumAirports',
    source: 'airports',
    label: { zh: '中型機場（有定期航班）', en: 'Medium airports (scheduled flights)' },
    shape: 'dot',
    size: 2.5,
  },
  { key: 'hillshade', source: 'terrain', label: { zh: '地形陰影', en: 'Hillshade' }, shape: 'shade', size: 5 },
  { key: 'contours', source: 'relief', label: { zh: '等高線（放大後）', en: 'Contour lines (zoomed in)' }, shape: 'line', size: 1 },
  {
    key: 'isobaths',
    source: 'isobaths',
    label: { zh: '等深線（200、1,000、4,000 公尺）', en: 'Depth contours (200, 1,000 and 4,000 m)' },
    shape: 'line',
    size: 1,
    color: ISOBATH_COLOR,
  },
  { key: 'satellite', source: 'satellite', label: { zh: '那一天的衛星照片（NASA）', en: 'Satellite image of the day (NASA)' }, shape: 'shade', size: 5 },
  { key: 'satelliteExtra', source: 'satelliteExtra', label: { zh: '同一天的另一種影像（NASA）', en: 'Another image of the same day (NASA)' }, shape: 'shade', size: 5 },
];

/** 圖層開關是不是開著：舊的記錄沒有的項目（contours）照預設 */
export function isOn(layers: LayerVisibility, key: LayerKey['key']): boolean {
  return layers[key] ?? LAYER_DEFAULTS[key] ?? false;
}

/** 陰影色塊：左上亮、右下暗（光源在西北方，跟地圖上的地形陰影一樣） */
export const SHADE_KEY: [string, string] = ['#f4f1ea', '#6b6355'];

/** 線用介面的文字色（圖例卡片跟著深淺色切換），機場點跟地圖上一樣用地圖色 */
export function layerKeyColor(k: LayerKey, tokens: Tokens): string {
  if (k.color) return k.color;
  return k.shape === 'line' ? tokens.ink : MAP_TOKENS.hues.orange;
}

/**
 * 開著的一般疊加圖層的圖例；同一組分級說明（例如規模 5–6 與 6 以上共用的震源深度）只列在第一個圖層下面。
 * 畫面上的圖層開關與匯出的圖片共用。
 */
export function overlayKeys(overlays: OverlayLayer[], tokens?: Tokens, darkMap = false): Map<OverlayLayer, OverlayKey> {
  const seen = new Set<string>();
  const out = new Map<OverlayLayer, OverlayKey>();
  for (const o of overlays) {
    const key = overlayKey(o, tokens, darkMap);
    if (o.visible) {
      key.details = key.details.filter((d) => {
        const signature = JSON.stringify(d);
        if (seen.has(signature)) return false;
        seen.add(signature);
        return true;
      });
    }
    out.set(o, key);
  }
  return out;
}

/** 匯出圖片的圖層圖例：鐵路、機場等固定的圖層，加上打開的一般疊加圖層（含分級說明） */
export function exportLayerKeys(
  fixed: { key: LayerKey; color: string }[],
  overlays: OverlayLayer[],
  tokens: Tokens,
  darkMap = false,
): { label: string; swatch: OverlaySwatch; details: OverlayKey['details'] }[] {
  const visible = overlays.filter((o) => o.visible);
  const keys = overlayKeys(visible, tokens, darkMap);
  return [
    ...fixed.map(({ key, color }) => ({ label: tr(key.label), swatch: { shape: key.shape, size: key.size, color }, details: [] })),
    ...visible.map((o) => keys.get(o)!),
  ];
}

interface LayerControlsProps {
  layers: LayerVisibility;
  onChange: (layers: LayerVisibility) => void;
  hasRailways: boolean;
  hasAirports: boolean;
  hasTerrain?: boolean;
  /** 地形圖（等高線） */
  hasRelief?: boolean;
  /** 那一天的衛星照片：有日期時寫在名稱後面（「· 2024-07-24」），沒有是不顯示 */
  satelliteDate?: string | null;
  /** 那一天的影像的名稱（主題的 satellite.label，臭氧、葉綠素、夜間影像） */
  satelliteLabel?: Text;
  /** 同一天另外疊的一層（主題的 satellite.extra）的名稱；沒有是 undefined */
  satelliteExtraLabel?: Text;
  /** 播放一季的影像（主題的 satellite.season）：按鈕的狀態與切換 */
  season?: { playing: boolean; toggle: () => void } | null;
  /** 主題有等深線（TopicDefinition.isobaths） */
  hasIsobaths?: boolean;
  /** 主題的一般疊加圖層（地震、火山、板塊邊界…） */
  overlays?: OverlayLayer[];
  /** 圖層開關旁的件數（圖層 id → 時間軸這一年的點數，overlayLayers.ts 的 overlayCount；參3） */
  counts?: Map<string, number>;
  /** 分類的點圖層每一類的件數（圖層 id → 各類的點數，overlayClassCounts；城3） */
  classCounts?: Map<string, number[]>;
  tokens: Tokens;
  /** 底圖是深色的（分類有深色底圖用的顏色時，圖例跟地圖一樣） */
  darkMap?: boolean;
}

const SHOW_DETAILS: Text = { zh: '顯示細項', en: 'More details' };
/** 分級說明有這麼多列以上時排成兩欄（2026-11-13，使用者要求圖例佔的版面縮小） */
const TWO_COLUMNS = 4;
/** 主題自己的圖層細項超過這麼多列時，預設收起（LayerControls 的 autoLevel） */
const MAX_DETAIL_LINES = 12;
/** 一段細項在圖例裡佔幾列：標題一列，兩欄的列數減半，大小圖例約兩列 */
function detailLines(d: OverlayKey['details'][number]): number {
  const rows = d.layout === 'sizes' ? 2 : d.layout === 'chips' ? Math.ceil(d.rows.length / 4) : d.rows.length >= TWO_COLUMNS ? Math.ceil(d.rows.length / 2) : d.rows.length;
  return rows + (d.title ? 1 : 0);
}
/** 點圖層縮小時聚成圓環的開關（LayerVisibility.clusters，2026-11-13 使用者要求可以取消） */
const CLUSTERS: Text = { zh: '縮小時聚成圓環', en: 'Group into rings when zoomed out' };
const CLUSTERS_HINT: Text = { zh: '取消後縮小時也一個個點畫出來', en: 'When off, points are drawn one by one at every zoom' };
const HIDE_DETAILS: Text = { zh: '收起細項', en: 'Fewer details' };
/** 手機上圖層開關下面的分級說明（震源深度、規模、邊界類型）預設收起，否則蓋住一半的地圖 */
const NARROW = '(max-width: 768px)';

/** 圖層開關，同時當作圖例 */
export function LayerControls({
  layers,
  onChange,
  hasRailways,
  hasAirports,
  hasTerrain = false,
  hasRelief = false,
  satelliteDate = null,
  satelliteLabel,
  satelliteExtraLabel,
  season = null,
  hasIsobaths = false,
  overlays = [],
  counts,
  classCounts,
  tokens,
  darkMap = false,
}: LayerControlsProps) {
  const t = useT();
  const lang = useLang();
  const toggle = (key: LayerKey['key']) => onChange({ ...layers, [key]: !isOn(layers, key) });
  const toggleOverlay = (o: OverlayLayer) => onChange({ ...layers, extra: { ...layers.extra, [o.def.id]: !o.visible } });
  // 點圖層的某一類關掉或打開（城3）；全部都關掉時等於整個圖層關掉，所以最後一類不能關（按了改成只留這一類以外的全部打開）
  const toggleClass = (o: OverlayLayer, i: number, total: number) => {
    const hidden = new Set(layers.hiddenClasses?.[o.def.id] ?? []);
    if (hidden.has(i)) hidden.delete(i);
    else if (hidden.size < total - 1) hidden.add(i);
    else hidden.clear();
    onChange({ ...layers, hiddenClasses: { ...layers.hiddenClasses, [o.def.id]: [...hidden].sort((a, b) => a - b) } });
  };
  const has = { railways: hasRailways, airports: hasAirports, terrain: hasTerrain, relief: hasRelief, satellite: Boolean(satelliteDate), satelliteExtra: Boolean(satelliteDate && satelliteExtraLabel), isobaths: hasIsobaths };
  const keys = LAYER_KEYS.filter((k) => has[k.source]);
  const extraKeys = overlayKeys(overlays, tokens, darkMap);
  // 分級說明顯示到哪裡：none（手機預設）、own（主題自己的圖層，桌機預設）、all（含從圖層選單加上的別的主題的圖層，
  // 2026-10-31：加了好幾個時卡片會蓋住半張地圖，預設只列名稱與符號）
  // 2026-11-13（使用者要求圖例佔的版面縮小）：主題自己的圖層細項加起來超過 MAX_DETAIL_LINES 列時（地震與火山），
  // 桌機也預設收起，按「顯示細項」再打開；換主題（圖層換了一組）時回到預設
  const ownLines = overlays
    .filter((o) => o.visible && !('added' in o.def && o.def.added))
    .reduce((n, o) => n + extraKeys.get(o)!.details.reduce((m, d) => m + detailLines(d), 0), 0);
  const autoLevel: 'none' | 'own' =
    (typeof matchMedia === 'function' && matchMedia(NARROW).matches) || ownLines > MAX_DETAIL_LINES ? 'none' : 'own';
  const [chosenLevel, setDetailLevel] = useState<'none' | 'own' | 'all' | null>(null);
  const overlayIds = overlays.map((o) => o.def.id).join(',');
  useEffect(() => setDetailLevel(null), [overlayIds]);
  const detailLevel = chosenLevel ?? autoLevel;
  const showsDetails = (o: OverlayLayer) => detailLevel === 'all' || (detailLevel === 'own' && !('added' in o.def && o.def.added));
  const withDetails = overlays.filter((o) => o.visible && extraKeys.get(o)!.details.length > 0);
  const hasDetails = withDetails.length > 0;
  const allShown = withDetails.every(showsDetails);
  // 換主題、收起圖例時，滑過的那一類不留在地圖上
  useEffect(() => () => setClassGridOnly(null), []);
  return (
    <fieldset className="legend map-layers">
      <legend className="legend-title">{t.layers}</legend>
      {keys.map((k) => (
        <label key={k.key}>
          <input type="checkbox" checked={isOn(layers, k.key)} onChange={() => toggle(k.key)} />
          <Swatch swatch={{ shape: k.shape, size: k.size, color: layerKeyColor(k, tokens) }} />
          {tr(k.key === 'satellite' && satelliteLabel ? satelliteLabel : k.key === 'satelliteExtra' && satelliteExtraLabel ? satelliteExtraLabel : k.label, lang)}
          {k.key === 'satellite' && satelliteDate ? ` · ${satelliteDate}` : ''}
          {k.key === 'satellite' && season && (
            <button
              type="button"
              className="map-layer-play"
              aria-pressed={season.playing}
              onClick={(e) => {
                e.preventDefault();
                season.toggle();
              }}
            >
              {tr(season.playing ? { zh: '停', en: 'Stop' } : { zh: '播放這一季', en: 'Play the season' }, lang)}
            </button>
          )}
        </label>
      ))}
      {overlays.map((o) => {
        const key = extraKeys.get(o)!;
        const count = counts?.get(o.def.id);
        const unit = o.kind === 'points' && o.def.count ? o.def.count.unit : undefined;
        return (
          <div key={o.def.id} className="map-layer">
            <label>
              <input type="checkbox" checked={o.visible} onChange={() => toggleOverlay(o)} />
              <Swatch swatch={key.swatch} />
              {key.label}
              {count !== undefined && <span className="map-layer-count">{unit ? `${fixed(count, 0)} ${unit}` : fixed(count, 0)}</span>}
            </label>
            {o.visible &&
              showsDetails(o) &&
              key.details.map((d) => (
                <div
                  key={d.title ?? d.rows[0]?.label}
                  className={`map-layer-detail${d.layout === 'sizes' ? ' is-sizes' : d.layout === 'chips' ? ' is-chips' : ''}`}
                >
                  {d.title && <div className="legend-note">{d.title}</div>}
                  <div className={`map-layer-rows${d.layout === 'rows' && d.rows.length >= TWO_COLUMNS ? ' is-two-columns' : ''}`}>
                    {d.rows.map((r) =>
                      r.pointClass !== undefined && o.kind === 'points' ? (
                        <ClassToggle
                          key={r.label}
                          row={r}
                          count={classCounts?.get(o.def.id)?.[r.pointClass]}
                          hidden={Boolean(o.hidden?.includes(r.pointClass))}
                          onToggle={() => toggleClass(o, r.pointClass!, d.rows.length)}
                        />
                      ) : (
                      <span
                        key={r.label}
                        title={r.hint}
                        onPointerEnter={r.classValue === undefined ? undefined : () => setClassGridOnly(r.classValue!)}
                        onPointerLeave={r.classValue === undefined ? undefined : () => setClassGridOnly(null)}
                      >
                        <Swatch swatch={r} />
                        {r.label}
                      </span>
                      ),
                    )}
                  </div>
                </div>
              ))}
          </div>
        );
      })}
      <div className="map-layer-footer">
      {overlays.some((o) => o.kind === 'points' && o.visible && (o.def.cluster || o.unclustered)) && (
        <label className="map-layer-option" title={tr(CLUSTERS_HINT, lang)}>
          <input
            type="checkbox"
            checked={layers.clusters !== false}
            onChange={() => {
              const on = layers.clusters === false;
              saveClusterPref(on);
              onChange({ ...layers, clusters: on });
            }}
          />
          {tr(CLUSTERS, lang)}
        </label>
      )}
      {hasDetails && (
        <button type="button" className="map-layer-toggle" aria-expanded={allShown} onClick={() => setDetailLevel(allShown ? 'none' : 'all')}>
          {tr(allShown ? HIDE_DETAILS : SHOW_DETAILS, lang)}
        </button>
      )}
      </div>
    </fieldset>
  );
}

const SHOW_CLASS: Text = { zh: '按一下在地圖上顯示這一類', en: 'Click to show this type on the map' };
const HIDE_CLASS: Text = { zh: '按一下在地圖上隱藏這一類', en: 'Click to hide this type on the map' };

/** 點圖層的一類（城3）：按一下隱藏、再按一下顯示，旁邊寫時間軸這一年的件數 */
function ClassToggle({ row, count, hidden, onToggle }: { row: OverlayKey['details'][number]['rows'][number]; count?: number; hidden: boolean; onToggle: () => void }) {
  const lang = useLang();
  return (
    <button type="button" className={`map-layer-class${hidden ? ' is-off' : ''}`} aria-pressed={!hidden} title={tr(hidden ? SHOW_CLASS : HIDE_CLASS, lang)} onClick={onToggle}>
      <Swatch swatch={row} />
      <span className="map-layer-label" title={row.label}>
        {row.label}
      </span>
      {count !== undefined && <span className="map-layer-count">{fixed(count, 0)}</span>}
    </button>
  );
}

function LookCircle({ cx, cy, r, color, look }: { cx: number; cy: number; r: number; color: string; look?: OverlaySwatch['look'] }) {
  const l = lookSwatch(look, color);
  return <circle cx={cx} cy={cy} r={r} fill={l.fill} fillOpacity={l.fillOpacity} stroke={l.stroke} strokeWidth={l.strokeWidth} />;
}

/** 圖例符號（SVG），大小圖例的圓點依半徑放大 */
function Swatch({ swatch }: { swatch: OverlaySwatch }) {
  const { shape, size, color } = swatch;
  if (shape === 'dot' || shape === 'triangle') {
    const r = size;
    const w = Math.max(18, 2 * r + 4);
    const h = Math.max(10, 2 * r + 2);
    return (
      <svg width={w} height={h} aria-hidden="true">
        {shape === 'dot' ? (
          <LookCircle cx={w / 2} cy={h / 2} r={r} color={color} look={swatch.look} />
        ) : (
          <polygon points={trianglePoints(w / 2, h / 2, r)} fill={color} stroke="#ffffff" strokeWidth={0.8} />
        )}
      </svg>
    );
  }
  if (shape === 'hatch') {
    return (
      <svg width="18" height="10" aria-hidden="true">
        <rect x="1.5" y="1" width="15" height="8" fill="none" stroke={color} strokeWidth={1.2} />
        <g stroke={color} strokeWidth={1}>
          {hatchLines(swatch.angle ?? 45).map(([x1, y1, x2, y2], k) => (
            <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} />
          ))}
        </g>
      </svg>
    );
  }
  if (shape === 'band') {
    // 半透明的帶子、兩側的邊、中間的線（跟地圖上的路徑一樣）
    return (
      <svg width="18" height="10" aria-hidden="true">
        <rect x="1" y="1" width="16" height="8" fill={color} fillOpacity={0.3} />
        <line x1="1" y1="1" x2="17" y2="1" stroke={color} strokeWidth={1} />
        <line x1="1" y1="9" x2="17" y2="9" stroke={color} strokeWidth={1} />
        <line x1="1" y1="5" x2="17" y2="5" stroke={color} strokeWidth={Math.min(size, 2)} />
      </svg>
    );
  }
  if (shape === 'fill') {
    // 夜色的色塊：畫在跟地圖一樣的淺色（或深色）底上，透明度跟地圖一樣；白天只有外框
    return (
      <svg width="18" height="10" aria-hidden="true">
        <rect x="2" y="0.5" width="14" height="9" rx="2" fill={swatch.base ?? '#ece6d6'} stroke="var(--grid)" strokeWidth="1" />
        <rect x="2" y="0.5" width="14" height="9" rx="2" fill={color} fillOpacity={swatch.opacity ?? 1} />
      </svg>
    );
  }
  return (
    <svg width="18" height="10" aria-hidden="true">
      {shape === 'shade' ? (
        <>
          <defs>
            <linearGradient id="shade-key" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor={SHADE_KEY[0]} />
              <stop offset="1" stopColor={SHADE_KEY[1]} />
            </linearGradient>
          </defs>
          <rect x="2" y="0" width="14" height="10" rx="2" fill="url(#shade-key)" />
        </>
      ) : (
        <line
          x1="1"
          y1="5"
          x2="17"
          y2="5"
          stroke={color}
          strokeWidth={size}
          strokeDasharray={shape === 'dash' ? '4 2.5' : undefined}
        />
      )}
    </svg>
  );
}

/** 正三角形（頂點朝上）的三個頂點，r 是外接圓半徑；地圖上的火山圖示與圖例共用同一個比例 */
export function trianglePoints(cx: number, cy: number, r: number): string {
  const h = r * 1.5;
  const half = r * Math.sqrt(3) * 0.5;
  return `${cx},${cy - r} ${cx + half},${cy - r + h} ${cx - half},${cy - r + h}`;
}
