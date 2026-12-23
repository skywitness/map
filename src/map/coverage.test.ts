import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decode } from '../lib/data';
import type { IndicatorData } from '../topics/types';
import { boundingCap, coveredCountries, regionOf } from './coverage';

const PLACES: Record<string, [number, number]> = {
  ISL: [-18.6, 65],
  PRT: [-8, 39.6],
  FRA: [2.5, 46.6],
  DEU: [10.4, 51.1],
  FIN: [26.2, 64.5],
  TUR: [35.2, 39.1],
  USA: [-99, 39.5],
  JPN: [138, 36.5],
  NZL: [172, -41.5],
  FJI: [178, -17.8],
  WSM: [-172.2, -13.7],
  BRA: [-53, -10.8],
};
const at = (...codes: string[]) => codes.map((c) => PLACES[c]);

describe('regionOf（資料集中在哪一區）', () => {
  it('只有歐洲：範圍包住每一國', () => {
    const region = regionOf(at('ISL', 'PRT', 'FRA', 'DEU', 'FIN', 'TUR'))!;
    const [w, s, e, n] = region.box;
    for (const [lon, lat] of region.points) {
      expect(lon).toBeGreaterThan(w);
      expect(lon).toBeLessThan(e);
      expect(lat).toBeGreaterThan(s);
      expect(lat).toBeLessThan(n);
    }
    expect(e - w).toBeLessThan(70);
  });

  it('散在各洲、沒有資料：不算一區', () => {
    expect(regionOf(at('FRA', 'USA', 'JPN'))).toBeNull();
    expect(regionOf(at('DEU', 'BRA'))).toBeNull();
    expect(regionOf([])).toBeNull();
  });

  it('一國離得很遠（俄羅斯的中心在西伯利亞）：範圍略過它；國家太少時不略過', () => {
    const europe: [number, number][] = [...at('ISL', 'PRT', 'FRA', 'DEU', 'FIN', 'TUR'), [15, 62], [19, 52], [25, 46], [12, 43]];
    const russia: [number, number] = [96, 61];
    expect(regionOf([...europe, russia])!.box[2]).toBeLessThan(45);
    expect(regionOf([...at('FIN', 'TUR'), russia])!.box[2]).toBeCloseTo(100, 0);
  });

  it('跨 180° 經線：經度連續，不會繞地球一圈', () => {
    const [w, , e] = regionOf(at('NZL', 'FJI', 'WSM'))!.box;
    expect((w + 360) % 360).toBeCloseTo(168, 0);
    expect(e - w).toBeCloseTo(23.8, 0);
  });

  it('只有一國：以它為中心', () => {
    expect(regionOf(at('FRA'))!.box).toEqual([-1.5, 42.6, 6.5, 50.6]);
  });
});

describe('boundingCap（包住所有點的圓）', () => {
  it('赤道上相距 60° 的兩點：圓心在中間、半徑 30°', () => {
    const cap = boundingCap([
      [0, 0],
      [60, 0],
    ])!;
    expect(cap.center[0]).toBeCloseTo(30, 0);
    expect(cap.radius).toBeCloseTo(30, 0);
  });
});

describe('coveredCountries', () => {
  const data = { values: { AAA: [null, 0], BBB: [0, 3], CCC: [null, null] } };
  it('面量圖的 0 是資料；比例圓、流向圖的 0 不畫', () => {
    expect(coveredCountries(data, 'choropleth')).toEqual(['AAA', 'BBB']);
    expect(coveredCountries(data, 'bubble')).toEqual(['BBB']);
    expect(coveredCountries(data, 'flow')).toEqual(['BBB']);
  });

  it('真的資料檔：總人口涵蓋兩百多國', () => {
    const file = decode(JSON.parse(readFileSync('public/data/topics/population/total.json', 'utf8'))) as IndicatorData;
    expect(coveredCountries(file, 'bubble').length).toBeGreaterThan(200);
  });
});
