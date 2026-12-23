/**
 * 指標的資料集中在哪一區（2026-12-24，第三輪美化）：歐盟統計局的指標只有歐洲，預設的視角（東亞在中間）看到的幾乎都是
 * 沒有資料的灰色。換到這種指標時地圖自己轉過去（app/topicCamera.ts、WorldMap 的 focusBox）；資料遍布全球的不算一區
 */
import type { Indicator, IndicatorData } from '../topics/types';

type LonLat = [number, number];

export interface Region {
  /** 有資料的國家的範圍 [西, 南, 東, 北]；經度是連續的，跨 180° 經線的一區會超出 ±180 */
  box: [number, number, number, number];
  /** 有資料的國家的位置：已經看得到大半時就不必移動 */
  points: LonLat[];
}

/** 包得住所有有資料的國家的圓（球面上的角度）比這個大就不算一區：只有歐洲的約 22°，德國與巴西兩國是 43° */
export const REGION_MAX_RADIUS = 40;
/** 範圍往外多留幾度：位置是國家的中心，國土在外面 */
const PAD = 4;
/** 框範圍時最多略過這個比例的國家，而且略過一國要讓圓小到這個比例以下（俄羅斯的中心在西伯利亞，歐洲會被擠到畫面左邊） */
const OUTLIER_SHARE = 0.1;
const OUTLIER_SHRINK = 0.85;

const RAD = Math.PI / 180;
const toVector = ([lon, lat]: LonLat): [number, number, number] => [
  Math.cos(lat * RAD) * Math.cos(lon * RAD),
  Math.cos(lat * RAD) * Math.sin(lon * RAD),
  Math.sin(lat * RAD),
];

/** 包住所有點的最小圓（近似：圓心一直往最遠的點靠，每次靠近的幅度越來越小），半徑是角度 */
export function boundingCap(points: LonLat[]): { center: LonLat; radius: number } | null {
  if (!points.length) return null;
  const vectors = points.map(toVector);
  let c = vectors[0];
  let radius = 0;
  for (let k = 1; k <= 200; k++) {
    let far = vectors[0];
    let least = Infinity;
    for (const v of vectors) {
      const dot = v[0] * c[0] + v[1] * c[1] + v[2] * c[2];
      if (dot < least) [least, far] = [dot, v];
    }
    radius = Math.acos(Math.max(-1, Math.min(1, least))) / RAD;
    const next = c.map((x, i) => x + (far[i] - x) / (k + 1));
    const length = Math.hypot(...next) || 1;
    c = next.map((x) => x / length) as [number, number, number];
  }
  return { center: [Math.atan2(c[1], c[0]) / RAD, Math.asin(Math.max(-1, Math.min(1, c[2]))) / RAD], radius };
}

/** 拿掉離圓心最遠、拿掉後範圍明顯變小的少數幾國 */
function withoutOutliers(points: LonLat[], cap: { center: LonLat; radius: number }): { points: LonLat[]; cap: { center: LonLat; radius: number } } {
  for (let left = Math.floor(points.length * OUTLIER_SHARE); left > 0; left--) {
    const c = toVector(cap.center);
    const dots = points.map(toVector).map((v) => v[0] * c[0] + v[1] * c[1] + v[2] * c[2]);
    const far = dots.indexOf(Math.min(...dots));
    const rest = points.filter((_, i) => i !== far);
    const smaller = boundingCap(rest)!;
    if (smaller.radius > cap.radius * OUTLIER_SHRINK) break;
    [points, cap] = [rest, smaller];
  }
  return { points, cap };
}

/** 這些位置集中在一區時的範圍；沒有點、或散在各洲時是 null。是不是一區看全部的點，範圍略過少數離群的 */
export function regionOf(all: LonLat[]): Region | null {
  const whole = boundingCap(all);
  if (!whole || whole.radius > REGION_MAX_RADIUS) return null;
  const { points, cap } = withoutOutliers(all, whole);
  // 經度展開成跟圓心連續的：跨 180° 經線的一區（紐西蘭與斐濟、薩摩亞）才不會變成繞地球一圈
  const lons = points.map(([lon]) => cap.center[0] + ((((lon - cap.center[0] + 180) % 360) + 360) % 360) - 180);
  const lats = points.map(([, lat]) => lat);
  return {
    box: [Math.min(...lons) - PAD, Math.max(-85, Math.min(...lats) - PAD), Math.max(...lons) + PAD, Math.min(85, Math.max(...lats) + PAD)],
    points,
  };
}

/**
 * 這個指標（所有年份）有資料的國家。比例圓與流向圖只算大於 0 的（0 不畫），其他的 0 也是有上色的資料。
 * 不看目前的年份：拖時間軸時鏡頭不會跟著跑
 */
export function coveredCountries(data: Pick<IndicatorData, 'values'>, kind: Indicator['layer']['kind']): string[] {
  const drawn = kind === 'bubble' || kind === 'flow' ? (v: number | null) => v !== null && v > 0 : (v: number | null) => v !== null;
  return Object.entries(data.values).flatMap(([iso3, series]) => (series.some(drawn) ? [iso3] : []));
}
