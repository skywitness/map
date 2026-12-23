/**
 * 底圖樣式的下載與改寫。跟 WorldMap 分開放，才不會把 MapLibre 拉進首頁的 bundle：
 * App 一啟動就先抓樣式，跟 MapLibre 的 chunk、資料 JSON 平行下載。
 */
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { Lang } from '../i18n/lang';
import { DEEP_BLUE } from '../theme/tokens';
import { SATELLITE_MARK } from './basemaps';

/** 有些地名寫成「肯亞;肯尼亞」「巴布亞新幾內亞 / 巴布亞紐幾內亞」，只取第一個 */
function firstName(expr: ExpressionSpecification, separator: string): ExpressionSpecification {
  return ['case', ['in', separator, expr], ['slice', expr, 0, ['index-of', separator, expr]], expr];
}

// 底圖地名跟著介面語言：中文用繁體中文名稱，英文用英文名稱，都沒有的才用當地原文
const ZH_HANT: ExpressionSpecification = ['to-string', ['get', 'name:zh-Hant']];
export const LABELS: Record<Lang, ExpressionSpecification> = {
  zh: [
    'case',
    ['has', 'name:zh-Hant'],
    firstName(firstName(firstName(ZH_HANT, ';'), ' / '), '/'),
    ['coalesce', ['get', 'name:zh'], ['get', 'name']],
  ],
  en: ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']],
};

/**
 * 國名改用網站自己的名稱（跟側欄、tooltip 一樣，例如「台灣」，OpenStreetMap 的繁中名稱是「臺灣」）：
 * 底圖的國名有 iso_a2 欄位，其他地名照 LABELS。names 是 [iso2, 名稱] 的清單
 */
export function labelField(lang: Lang, names: [string, string][] = []): ExpressionSpecification {
  if (!names.length) return LABELS[lang];
  return ['match', ['coalesce', ['get', 'iso_a2'], ''], ...names.flat(), LABELS[lang]] as unknown as ExpressionSpecification;
}

/** 底圖裡顯示地名的文字圖層（道路編號、門牌號碼不算） */
export function isNameLayer(layer: LayerSpecification): boolean {
  if (layer.type !== 'symbol') return false;
  const field = layer.layout?.['text-field'];
  return Boolean(field && JSON.stringify(field).includes('name'));
}

export type Projection = 'globe' | 'mercator';

/**
 * 底圖的國名放大的倍數（2026-11-01，使用者要求放大地圖上的國名與數字）：底圖的國名圖層（id 含 country）的 text-size 乘上它；
 * 自己畫的數值（valueLabelLayer）、比例圓的國名（bubbleLabelLayer）也放大同樣的比例
 */
export const COUNTRY_LABEL_SCALE = 1.2;

/**
 * 深色、深藍底圖的地名顏色（2026-11-01，使用者要求再明顯一點）：OpenFreeMap 的深色底圖地名全是 rgb(101,101,101)、海名是 70% 的黑字，
 * 深藍底圖的國名是灰藍色，在深色的地圖上看不清楚。依底圖樣式的名稱（網址最後一段）換成亮一點的顏色與深一點的光暈：
 * 國名與洲名最亮，其他地名次之，海名偏藍，道路名稱最淡
 */
const DARK_LABELS: Record<string, { country: string; place: string; water: string; road: string; halo: string }> = {
  dark: { country: '#efeee9', place: '#cfcdc8', water: '#9db3c9', road: '#aaa8a3', halo: 'rgba(0, 0, 0, 0.9)' },
  fiord: { country: '#f1f5f9', place: '#d2e0e9', water: '#a9bedf', road: '#a6b8cf', halo: 'hsla(219, 45%, 12%, 0.95)' },
};

/**
 * 深色、深藍底圖的省名、城鎮名從哪一級開始畫（2026-12-23）：OpenFreeMap 的這兩個樣式從 0 級就全部畫，放大到 3 級時
 * 整片省名蓋過國名；改成跟淺色的樣式（liberty）一樣
 */
const DARK_PLACE_MINZOOM: Record<string, number> = {
  place_city_large: 3,
  place_city: 4,
  place_state: 5,
  place_town: 6,
  place_other: 8,
  place_village: 9,
  place_suburb: 10,
};

/** text-size 乘上倍數：數字、interpolate、step 運算式的輸出值，與舊的 { stops } 寫法 */
export function scaleTextSize(size: unknown, factor: number): unknown {
  const scale = (v: unknown) => (typeof v === 'number' ? Math.round(v * factor * 10) / 10 : v);
  if (typeof size === 'number') return scale(size);
  if (Array.isArray(size) && size[0] === 'interpolate') return [...size.slice(0, 3), ...size.slice(3).map((v, i) => (i % 2 ? scale(v) : v))];
  if (Array.isArray(size) && size[0] === 'step') return [size[0], size[1], scale(size[2]), ...size.slice(3).map((v, i) => (i % 2 ? scale(v) : v))];
  if (size && typeof size === 'object' && 'stops' in size) {
    const s = size as { stops: [number, number][] };
    return { ...s, stops: s.stops.map(([z, v]) => [z, scale(v)]) };
  }
  return size;
}

/** 國名放大，深色、深藍底圖的地名調亮（loadBaseStyle；世界視角複製的圖層在這之後複製，跟著一樣） */
function readableLabels(style: StyleSpecification, url: string): void {
  const colors = DARK_LABELS[url.split('/').pop() ?? ''];
  for (const layer of style.layers) {
    if (!isNameLayer(layer) || layer.type !== 'symbol') continue;
    const sourceLayer = 'source-layer' in layer ? layer['source-layer'] : '';
    const country = /country/.test(layer.id);
    if (country) {
      layer.layout = { ...layer.layout, 'text-size': scaleTextSize(layer.layout?.['text-size'] ?? 16, COUNTRY_LABEL_SCALE) as number };
    }
    if (!colors) continue;
    const from = DARK_PLACE_MINZOOM[layer.id];
    if (from !== undefined) layer.minzoom = Math.max(layer.minzoom ?? 0, from);
    const kind =
      country || /continent/.test(layer.id)
        ? 'country'
        : sourceLayer === 'water_name' || /water/.test(layer.id)
          ? 'water'
          : sourceLayer === 'transportation_name' || /highway|road/.test(layer.id)
            ? 'road'
            : 'place';
    const width = layer.paint?.['text-halo-width'];
    layer.paint = {
      ...layer.paint,
      'text-color': colors[kind],
      'text-halo-color': colors.halo,
      'text-halo-width': typeof width === 'number' ? Math.max(width, 1.7) : 1.7,
    };
  }
}

/**
 * 世界視角（縮放 WORLD_TILES_UNTIL 以下）的底圖改用 OpenFreeMap 的 0–1 級向量圖磚。
 * 2 級的圖磚一張約 600 KB（gzip 後），95% 是各國的州、省地名（每個地名 83 種語言），地球儀一開就要 9 張（約 4.7 MB）；
 * 0–1 級只有國名、海名與國界，4 張共約 450 KB，深色底圖也不會擠滿各省的名稱。
 * 底圖每個用到向量圖磚、這個縮放以下會畫的圖層都複製一份（id 加 WORLD_SUFFIX）改用 0–1 級的 source，原本的圖層從這裡開始。
 * 陸地改用我們的國界畫（WorldMap 的 base-land、base-lakes，到 LAND_UNTIL），水域不複製：0–1 級的海岸線約是
 * Natural Earth 1:110m，我們的國界是 1:50m。彩色地形例外：它的陰影點陣圖的海是不透明的白色（60% 不透明度），
 * 要靠上面的水域蓋住，否則海變成一片淡白
 */
export const WORLD_TILES_UNTIL = 3;
export const WORLD_SUFFIX = '--world';
/** 縮放這麼多以下，底色是海、陸地是我們的國界（base-land）：放大跨過 WORLD_TILES_UNTIL、新的圖磚還沒到時也不會露出一片底色 */
export const LAND_UNTIL = 4.5;

/** 深藍底圖（fiord）的陸地與海換成分得開的顏色（tokens.ts 的 DEEP_BLUE）；要在 splitWorldZoom 之前，世界視角才跟著換 */
function deepBlue(style: StyleSpecification): void {
  // 洲名（亞洲、Eurasia）淡到看不出字，在上了色的國家上只剩一塊灰影
  style.layers = style.layers.filter((l) => l.id !== 'place_continent');
  for (const layer of style.layers) {
    if (layer.type === 'background') layer.paint = { ...layer.paint, 'background-color': DEEP_BLUE.land };
    else if (layer.type === 'fill' && layer['source-layer'] === 'water') layer.paint = { ...layer.paint, 'fill-color': DEEP_BLUE.sea };
    // 碼頭畫成跟陸地同色
    else if (layer.id === 'road_area_pier' && layer.type === 'fill') layer.paint = { ...layer.paint, 'fill-color': DEEP_BLUE.land };
    else if (layer.id === 'road_pier' && layer.type === 'line') layer.paint = { ...layer.paint, 'line-color': DEEP_BLUE.land };
  }
}

/**
 * 地球邊緣大氣層的濃度（0–1）。原本是 1：受光的那一側白成一片，蓋住邊緣的圓點與國名（2026-12-23）。放大到看不到地球邊緣時淡出
 */
export const atmosphereBlend = (strength: number): ExpressionSpecification => [
  'interpolate',
  ['linear'],
  ['zoom'],
  0,
  strength,
  5,
  strength,
  7,
  0,
];

/** 底圖的陸地與海的顏色（splitWorldZoom 記在樣式的 metadata）；沒有改寫過的樣式回傳 null */
export function worldColors(style: StyleSpecification): { land: string; sea: string } | null {
  const meta = style.metadata as { worldColors?: { land: string; sea: string } } | undefined;
  return meta?.worldColors ?? null;
}

function splitWorldZoom(style: StyleSpecification): void {
  // 陸地是背景色，海是水域的填色；依縮放變化的（不是單純的顏色）就不改寫，照原本的圖磚
  const background = style.layers.find((l) => l.type === 'background');
  const water = style.layers.find((l) => l.type === 'fill' && l['source-layer'] === 'water');
  const land = background?.type === 'background' ? background.paint?.['background-color'] : undefined;
  const sea = water?.type === 'fill' ? water.paint?.['fill-color'] : undefined;
  if (typeof land !== 'string' || typeof sea !== 'string') return;
  const colors = { land, sea };
  style.metadata = { ...(style.metadata as object | undefined), worldColors: colors };
  const vector = new Set(Object.keys(style.sources).filter((id) => style.sources[id].type === 'vector'));
  const raster = style.layers.some((l) => l.type === 'raster');
  for (const id of vector) style.sources[id + WORLD_SUFFIX] = { ...style.sources[id], maxzoom: 1 } as typeof style.sources[string];
  const layers: LayerSpecification[] = [];
  for (const layer of style.layers) {
    const source = 'source' in layer ? layer.source : undefined;
    if (layer.type === 'background') {
      layers.push({ ...layer, paint: { ...layer.paint, 'background-color': ['step', ['zoom'], colors.sea, LAND_UNTIL, colors.land] } });
      continue;
    }
    if (!source || !vector.has(source) || (layer.minzoom ?? 0) >= WORLD_TILES_UNTIL) {
      layers.push(layer);
      continue;
    }
    const water = 'source-layer' in layer && layer['source-layer'] === 'water';
    // 原本在 WORLD_TILES_UNTIL 之前就結束的圖層（例如洲名）整個改用 0–1 級的圖磚
    if ((layer.maxzoom ?? 24) > WORLD_TILES_UNTIL) layers.push({ ...layer, minzoom: WORLD_TILES_UNTIL } as LayerSpecification);
    if (!water || raster) {
      layers.push({
        ...layer,
        id: layer.id + WORLD_SUFFIX,
        source: source + WORLD_SUFFIX,
        maxzoom: Math.min(layer.maxzoom ?? 24, WORLD_TILES_UNTIL),
      } as LayerSpecification);
    }
  }
  style.layers = layers;
}

/**
 * 彩色地形的陰影點陣圖（Natural Earth II，ne2sr）在世界視角改用我們自己放的 WebP（2026-10-30）：
 * OpenFreeMap 的是 256px 的 PNG，地球儀一開就要 32 張、約 3.2 MB（比例圓、點圖層的主題；面量圖的主題世界視角不畫，
 * 見 WorldMap 的 baseRastersRef）。public/relief/ 是 0–3 級的 85 張 WebP（共約 0.6 MB，pipeline/relief_tiles.py）。
 * 同一個 source 的網址改成自訂協定 relief://z/x/y（WorldMap 用 addProtocol 註冊 loadReliefTile）：0–3 級讀我們的、
 * 4 級以上讀 OpenFreeMap 的。不分成兩個 source：放大時新的圖磚到之前，MapLibre 會先放大上一級的墊著（分開的話會露出空白）
 */
export const RELIEF_PROTOCOL = 'relief';
const RELIEF_LOCAL_MAX = 3;
const RELIEF_TILES = /\/natural_earth\/ne2sr\//;
/** OpenFreeMap 原本的網址（{z}/{x}/{y}），4 級以上用 */
let reliefRemote: string | null = null;

function localRelief(style: StyleSpecification): void {
  for (const source of Object.values(style.sources)) {
    if (source.type !== 'raster') continue;
    const remote = source.tiles?.find((url) => RELIEF_TILES.test(url));
    if (!remote) continue;
    reliefRemote = remote;
    source.tiles = [`${RELIEF_PROTOCOL}://{z}/{x}/{y}`];
  }
}

/** MapLibre 的 addProtocol 載入函式：relief://<z>/<x>/<y>；經過 service worker，看過的存在快取 */
export async function loadReliefTile(params: { url: string }, abort: AbortController): Promise<{ data: ArrayBuffer }> {
  const [z, x, y] = params.url.slice(RELIEF_PROTOCOL.length + 3).split('/');
  const url =
    Number(z) <= RELIEF_LOCAL_MAX || !reliefRemote
      ? `${import.meta.env.BASE_URL}relief/${z}/${x}/${y}.webp`
      : reliefRemote.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url, { signal: abort.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { data: await res.arrayBuffer() };
}

const cache = new Map<string, Promise<StyleSpecification>>();

/**
 * 下載底圖樣式，改成目前語言的地名、指定的投影、深藍夜空的大氣層。
 * 同一個網址只下載一次（App 啟動時先抓），每次呼叫都在複本上改寫（MapLibre 可能會改動樣式物件）。
 */
/** NASA GIBS 的 Blue Marble（Web Mercator 的 GoogleMapsCompatible_Level8，JPEG） */
const BLUE_MARBLE =
  'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg';
/** GIBS 要求的致謝（https://nasa-gibs.github.io/gibs-api-docs/#data-use-guidance-and-acknowledgements） */
export const GIBS_ATTRIBUTION =
  '<a href="https://nasa-gibs.github.io/gibs-api-docs/" target="_blank" rel="noreferrer">Imagery provided by services from NASA’s Global Imagery Browse Services (GIBS), part of NASA’s ESDIS</a>';

/**
 * 衛星底圖（basemaps.ts 的 satellite）：拿掉深色底圖所有的面、線（國界除外）與點陣圖層，背景後面放 Blue Marble，
 * 只留地名與國界畫在影像上。沒有水域的填色，splitWorldZoom 不會加世界視角的陸地（整個地球都是影像）
 */
function satelliteStyle(style: StyleSpecification): void {
  style.sources.bluemarble = { type: 'raster', tiles: [BLUE_MARBLE], tileSize: 256, maxzoom: 8, attribution: GIBS_ATTRIBUTION };
  const kept = style.layers.filter(
    (l) => l.type === 'background' || l.type === 'symbol' || (l.type === 'line' && /boundary/.test(l.id)),
  );
  const background = kept.findIndex((l) => l.type === 'background');
  kept.splice(background + 1, 0, { id: 'satellite-base', type: 'raster', source: 'bluemarble', paint: { 'raster-fade-duration': 150 } });
  style.layers = kept;
}

export function loadBaseStyle(url: string, projection: Projection = 'globe', lang: Lang = 'zh'): Promise<StyleSpecification> {
  let promise = cache.get(url);
  if (!promise) {
    promise = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`basemap style HTTP ${res.status}`);
      return res.json() as Promise<StyleSpecification>;
    });
    promise.catch(() => cache.delete(url)); // 失敗不快取，下次重試
    cache.set(url, promise);
  }
  return promise.then((raw) => {
    const style = structuredClone(raw);
    if (url.endsWith(SATELLITE_MARK)) satelliteStyle(style);
    if (url.endsWith('/fiord')) deepBlue(style);
    readableLabels(style, url.split('#')[0]);
    splitWorldZoom(style);
    localRelief(style);
    for (const layer of style.layers) {
      if (isNameLayer(layer) && layer.type === 'symbol') layer.layout = { ...layer.layout, 'text-field': LABELS[lang] };
    }
    style.projection = { type: projection };
    // 深藍夜空（背景本身是 CSS 的漸層，tokens.ts 的 SPACE_GRADIENT），地球邊緣一圈淡藍色大氣層
    style.sky = {
      'sky-color': '#0c1830',
      'horizon-color': '#6fa3e0',
      'fog-color': '#6fa3e0',
      'atmosphere-blend': atmosphereBlend(0.45),
    };
    return style;
  });
}
