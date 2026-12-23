/**
 * 網格圖層：指標有 grid 時，地圖可以從國家平均切到 pipeline 產生的 Web Mercator 點陣圖磚，依固定的分級上色。
 * - 人口密度的約 1.2 km 網格（pipeline/topics/population_density_tiles.py）：JRC GHS-POP R2023A，1975–2030 每 5 年一期。
 * - 暖化的 0.5° 網格（pipeline/topics/temperature_grid_tiles.py）：CRU TS，每年一期。
 * - 太陽能、風能的約 2 km 網格（pipeline/topics/renewables_grid_tiles.py）：長期平均，只有一期。
 * - 夜間燈光的約 500 m 網格（pipeline/topics/night_lights_tiles.py）：EOG VNL V2，幾年一期，有夜色底（backdrop）。
 *
 * - 圖磚不進版本控制，部署時才產生（.github/workflows/deploy.yml），放在 tiles/<資料夾>/<版本>/<年>/z/x/y.png。
 *   同一個資料夾的 meta.json 列出版本、有哪幾期、分級門檻與顏色、哪些圖磚有內容。
 * - 海洋、無人區的圖磚不存在：地圖用自訂協定（GRID_PROTOCOL）載入圖磚，先查 meta.json 的位元表，
 *   沒有內容的直接給一張透明圖，不發出請求（不會有一堆 404）。
 * - 這個檔不 import MapLibre：WorldMap.tsx 用 addProtocol 註冊 loadGridTile。
 */
import { useEffect, useState } from 'react';
import { defineMessages, getLang, type Lang, type Localized } from '../i18n';
import type { GridSpec } from '../topics/types';

/** pipeline 輸出的 meta.json */
export interface GridMeta {
  version: string;
  epochs: number[];
  /** 從這一期開始是推估（GHS-POP R2023A 的 2025、2030） */
  projectionFrom?: number;
  tileSize: number;
  maxzoom: number;
  /** 分級門檻（指標的單位，例如人/km²、°C），N 個門檻 → N+1 級，顏色依序對應 */
  thresholds: number[];
  /** 人口密度：每 km² 不到這麼多人的像素透明 */
  minDensity?: number;
  /**
   * 夜色底（夜間燈光）：圖磚裡第一級是透明的，地圖在這個緯度範圍（資料範圍）鋪一層 colors[0]，
   * 所以任何底圖上都是夜景；範圍外（沒有資料）透出底圖
   */
  backdrop?: { south: number; north: number };
  colors: string[];
  /** 有內容的圖磚：每個縮放級數一串位元（第 y × 2^z + x 個位元，低位元在前），base64 */
  tiles: string[];
  source: string;
  sourceUrl: string;
  /** 地圖右下角的來源標示（純文字，連到 sourceUrl）；沒有的是人口密度的 GHS-POP */
  attribution?: string;
  citation: string;
  generatedAt: string;
}

/** 目前畫在地圖上的網格 */
export interface GridLayer {
  /** tiles/ 底下的資料夾 */
  dir: string;
  /** 指標的網格設定（已依目前語言解析），圖例與標題的文字從這裡來 */
  spec: Localized<GridSpec>;
  meta: GridMeta;
  /** 這一期（時間軸的年份對應到的那一期） */
  epoch: number;
}

export const GRID_PROTOCOL = 'densitygrid';

function tilesUrl(path: string): string {
  // MapLibre 的圖磚網址要完整網址（BASE_URL 開發時是 /、建置後是 /map/）
  return new URL(`${import.meta.env.BASE_URL}tiles/${path}`, document.baseURI).href;
}

const metaCache = new Map<string, Promise<GridMeta>>();

export function fetchGridMeta(dir: string): Promise<GridMeta> {
  let promise = metaCache.get(dir);
  if (!promise) {
    // 一律向伺服器確認（沒變只回 304）：GitHub Pages 的 max-age=600 會讓部署後 10 分鐘內還拿到舊版本號，
    // 舊版本的圖磚已經不在伺服器上
    promise = fetch(tilesUrl(`${dir}/meta.json`), { cache: 'no-cache' }).then((res) => {
      if (!res.ok) throw new Error(`tiles/${dir}/meta.json (HTTP ${res.status})`);
      return res.json() as Promise<GridMeta>;
    });
    promise.catch(() => metaCache.delete(dir)); // 失敗不快取，下次重試
    metaCache.set(dir, promise);
  }
  return promise;
}

export function useGridMeta(dir: string | null): { data: GridMeta | null; error: Error | null } {
  const [state, setState] = useState<{ dir: string | null; data: GridMeta | null; error: Error | null }>({
    dir: null,
    data: null,
    error: null,
  });
  useEffect(() => {
    if (!dir) return;
    let cancelled = false;
    fetchGridMeta(dir).then(
      (data) => !cancelled && setState({ dir, data, error: null }),
      (error: Error) => !cancelled && setState({ dir, data: null, error }),
    );
    return () => {
      cancelled = true;
    };
  }, [dir]);
  return state.dir === dir ? state : { data: null, error: null };
}

/** 年份 → 那一年以前最近的一期（1975 年以前用 1975、2030 年以後用 2030） */
export function gridEpoch(epochs: number[], year: number): number {
  return epochs.reduce((best, e) => (e <= year ? e : best), epochs[0]);
}

export function gridTiles(layer: GridLayer): string {
  return `${GRID_PROTOCOL}://${layer.dir}/${layer.meta.version}/${layer.epoch}/{z}/{x}/{y}`;
}

const occupancyCache = new WeakMap<GridMeta, Uint8Array[]>();

function hasTile(meta: GridMeta, z: number, x: number, y: number): boolean {
  let bits = occupancyCache.get(meta);
  if (!bits) {
    bits = meta.tiles.map((b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    occupancyCache.set(meta, bits);
  }
  const i = y * 2 ** z + x;
  return Boolean(bits[z] && bits[z][i >> 3] & (1 << (i & 7)));
}

/** 1×1 的透明 PNG：沒有內容的圖磚 */
const EMPTY_PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);

/** MapLibre 的 addProtocol 載入函式：densitygrid://<資料夾>/<版本>/<期>/<z>/<x>/<y> */
export async function loadGridTile(
  params: { url: string },
  abort: AbortController,
): Promise<{ data: ArrayBuffer }> {
  const [dir, version, epoch, z, x, y] = params.url.slice(GRID_PROTOCOL.length + 3).split('/');
  const meta = await fetchGridMeta(dir);
  if (meta.version !== version || !hasTile(meta, Number(z), Number(x), Number(y))) {
    return { data: EMPTY_PNG.slice().buffer };
  }
  // 經過 service worker：看過的圖磚存在快取裡（src/sw.ts），離線也看得到
  const res = await fetch(tilesUrl(`${dir}/${version}/${epoch}/${z}/${x}/${y}.png`), { signal: abort.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { data: await res.arrayBuffer() };
}

// 預設是人口密度約 1.2 km 網格的文字；其他網格在指標的 grid 設定裡覆寫（gridLabels）
const GRID_TEXT = defineMessages({
  zh: {
    /** 「國家平均 / 約 1.2 km 網格」切換 */
    mode: '呈現方式',
    countryAverage: '國家平均',
    grid: '約 1.2 km 網格',
    title: (label: string, grid: string) => `${label}（${grid}）`,
    /** 匯出圖片的副標題；畫面上的說明再加一句 hover 的提示 */
    subtitle: '每個約 1.2 km 見方的格子裡，每平方公里住多少人（JRC GHS-POP，每 5 年一期）。',
    hoverHint: '滑鼠移到國家上會顯示國家平均。',
    /** 圖例：哪一期、縮小時是平均 */
    note: (epoch: number, projected: boolean) => `${epoch} 年網格${projected ? '（推估）' : ''} · 縮小時為範圍內平均`,
    flatIn3d: '3D 時網格不拉高，只傾斜地圖',
    empty: (min: string) => `每 km² 不到 ${min} 人（不上色）`,
    tooltip: '國家平均',
    failed: (grid: string) => `${grid}載入失敗，先顯示國家平均`,
    failedOnly: (grid: string) => `${grid}載入失敗`,
  },
  en: {
    mode: 'Display',
    countryAverage: 'Country average',
    grid: '~1.2 km grid',
    title: (label, grid) => `${label} (${grid})`,
    subtitle: 'People per km² in each cell of a grid about 1.2 km across (JRC GHS-POP, every 5 years).',
    hoverHint: ' Hover over a country to see its average.',
    note: (epoch, projected) => `${epoch} grid${projected ? ' (projection)' : ''} · averaged when zoomed out`,
    flatIn3d: 'In 3D the grid stays flat; only the map tilts',
    empty: (min) => `Under ${min} per km² (not coloured)`,
    tooltip: 'country average',
    failed: (grid) => `The ${grid} failed to load; showing country averages`,
    failedOnly: (grid) => `The ${grid} failed to load`,
  },
});

export function gridText(lang: Lang = getLang()) {
  return GRID_TEXT[lang];
}

/** 這個網格的文字：指標的 grid 設定有寫的用它的，沒寫的用預設（人口密度的 1 km 網格） */
export function gridLabels(spec: Localized<GridSpec>, lang: Lang = getLang()) {
  const g = GRID_TEXT[lang];
  const name = spec.label ?? g.grid;
  return {
    mode: g.mode,
    countryAverage: spec.countryValue?.label ?? g.countryAverage,
    /** 切換鈕上的名稱 */
    name,
    title: (label: string) => g.title(label, name),
    subtitle: spec.subtitle ?? g.subtitle,
    hoverHint: spec.countryValue?.hoverHint ?? g.hoverHint,
    note: spec.epochNote ?? g.note,
    flatIn3d: g.flatIn3d,
    empty: (meta: GridMeta) => spec.empty ?? g.empty(String(meta.minDensity ?? '')),
    tooltip: spec.countryValue?.tooltip ?? g.tooltip,
    failed: spec.only ? g.failedOnly(name) : g.failed(name),
  };
}
