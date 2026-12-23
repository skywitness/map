import { useCallback, useEffect, useState } from 'react';

const cache = new Map<string, Promise<unknown>>();

export function dataUrl(path: string): string {
  return `${import.meta.env.BASE_URL}data/${path}`;
}

type Series = (number | null)[];

/**
 * 差分編碼的序列還原成跟 years 對齊的數值（格式見 DESIGN.md 第 3 節、pipeline/common.py 的 compact_series）：
 * 第一個數是十進位指數 e，之後每個數是跟前一個非 null 值的差（整數），值 = 累加 × 10^e。
 */
function decodeSeries(series: Series): Series {
  const exponent = series[0] ?? 0;
  const out: Series = new Array(series.length - 1);
  let acc = 0;
  for (let i = 1; i < series.length; i++) {
    const d = series[i];
    if (d === null) {
      out[i - 1] = null;
      continue;
    }
    acc += d;
    // 用除的（不是乘 0.01）才會跟直接寫成小數的 JSON 解析出同一個浮點數
    out[i - 1] = exponent < 0 ? acc / 10 ** -exponent : acc * 10 ** exponent;
  }
  return out;
}

function decodeRecord(record: Record<string, Series>): Record<string, Series> {
  const out: Record<string, Series> = {};
  for (const [key, series] of Object.entries(record)) out[key] = decodeSeries(series);
  return out;
}

/** 流向檔裡一個國家：總額、夥伴代碼、金額、夥伴代碼、金額…，數字是 36 進位（小寫）、代碼是大寫 */
type PackedFlows = Record<'export' | 'import', Record<string, string>>;

function decodeFlowSide(packed: Record<string, string>): Record<string, [number, [string, number][]]> {
  const out: Record<string, [number, [string, number][]]> = {};
  for (const [iso3, text] of Object.entries(packed)) {
    const partners = [...text.matchAll(/([A-Z]{3})([0-9a-z]+)/g)].map((m): [string, number] => [m[1], parseInt(m[2], 36)]);
    // parseInt 遇到大寫的代碼會繼續讀（36 進位不分大小寫），所以先切出開頭的總額
    out[iso3] = [parseInt(/^[0-9a-z]+/.exec(text)![0], 36), partners];
  }
  return out;
}

/**
 * 指標檔有 "encoding": "delta"、貿易類的流向檔有 "encoding": "flow36"（pipeline/common.py 的 compact_flows）就還原；
 * 沒有的（舊格式、其他檔案）原樣回傳（data.test.ts 測）
 */
export function decode(json: unknown): unknown {
  const d = json as {
    encoding?: unknown;
    values?: Record<string, Series>;
    aggregates?: Record<string, Series>;
    packed?: PackedFlows;
  };
  if (d && typeof d === 'object' && d.encoding === 'flow36' && d.packed) {
    const { encoding: _, packed, ...rest } = d;
    return { ...rest, export: decodeFlowSide(packed.export), import: decodeFlowSide(packed.import) };
  }
  if (!d || typeof d !== 'object' || d.encoding !== 'delta') return json;
  const { encoding: _, ...rest } = d;
  return {
    ...rest,
    ...(d.values && { values: decodeRecord(d.values) }),
    ...(d.aggregates && { aggregates: decodeRecord(d.aggregates) }),
  };
}

/**
 * 本機匯入的資料（DESIGN.md 第 11 節「本機匯入」）：路徑裡有 `local:`（主題資料夾接上指標的 file，例如
 * `topics/tourism/local:p01-un-tourism/arrivals`）就從這個瀏覽器的 IndexedDB 讀（lib/localData.ts，用到才載入）；
 * 匯入後才出現的主題沒有 manifest.json，給匯入的時間
 */
const LOCAL_PATH = /local:(.+)$/;
const LOCAL_MANIFEST = /^topics\/local-[\w-]+\/manifest\.json$/;

function fetchLocal(path: string): Promise<unknown> | null {
  const m = LOCAL_PATH.exec(path);
  if (m) return import('./localData').then((local) => local.localJson(m[1]));
  if (LOCAL_MANIFEST.test(path)) return Promise.resolve({ generatedAt: '' });
  return null;
}

/**
 * 點檔的文字欄位另外一個檔（2026-11-06，城6，參考 thecastlemap.com 先送畫點要的、照片與介紹隨後到）：pipeline 的
 * write_points(text=…) 把名稱、照片路徑這些只有 tooltip 與清單用的欄位放在 textFile（同一個資料夾），主檔只有畫圖要的。
 * 主檔一到就回傳（地圖先畫），同時讀文字檔；到了以後合併成完整的資料，取代快取，通知用這個檔的畫面（onJsonUpdate）。
 * 文字檔讀不到時隔 5 秒再試一次，還是不行就只有畫圖用的（tooltip 沒有名稱）
 */
const updates = new Map<string, Set<(data: unknown) => void>>();

/** 這個檔合併好文字欄位時通知（useJson、useJsonManyStatus、疊加圖層的 useJsonEach 用）；回傳取消函式 */
export function onJsonUpdate(path: string, callback: (data: unknown) => void): () => void {
  let set = updates.get(path);
  if (!set) updates.set(path, (set = new Set()));
  set.add(callback);
  return () => {
    set!.delete(callback);
  };
}

interface WithText {
  fields: string[];
  columns: unknown[][];
  textFile?: string;
}

function loadText(path: string, data: WithText, attempt = 0) {
  const textPath = path.slice(0, path.lastIndexOf('/') + 1) + data.textFile;
  fetch(dataUrl(textPath), { priority: 'low' })
    .then((res) => {
      if (!res.ok) throw new Error(`${textPath} (HTTP ${res.status})`);
      return res.json() as Promise<{ fields: string[]; columns: unknown[][] }>;
    })
    .then((text) => {
      const { textFile: _file, ...rest } = data;
      const merged = { ...rest, fields: [...data.fields, ...text.fields], columns: [...data.columns, ...text.columns] };
      cache.set(path, Promise.resolve(merged));
      updates.get(path)?.forEach((callback) => callback(merged));
    })
    .catch(() => {
      if (attempt === 0) setTimeout(() => loadText(path, data, 1), 5000);
    });
}

function withText<T>(path: string, data: T): T {
  const d = data as unknown as WithText | null;
  if (d && typeof d === 'object' && typeof d.textFile === 'string' && Array.isArray(d.fields)) loadText(path, d);
  return data;
}

export function fetchJson<T>(path: string, priority?: RequestPriority): Promise<T> {
  let promise = cache.get(path) as Promise<T> | undefined;
  const local = promise ? null : fetchLocal(path);
  if (local) {
    // 匯入、刪除後內容會變：不放進記憶體快取（localData.ts 自己有快取，匯入時清掉）
    return local as Promise<T>;
  }
  if (!promise) {
    promise = fetch(dataUrl(path), priority ? { priority } : undefined).then((res) => {
      // 訊息不帶語言，畫面上的「資料載入失敗」由呼叫端依介面語言加上
      if (!res.ok) throw new Error(`${path} (HTTP ${res.status})`);
      return res.json().then((json) => withText(path, decode(json))) as Promise<T>;
    });
    promise.catch(() => cache.delete(path)); // 失敗不快取，下次重試
    cache.set(path, promise);
  }
  return promise;
}

/**
 * 閒置時一個一個預先下載（放進上面的記憶體快取，之後 useJson 立刻拿到）。
 * 開了省流量模式或 2G 網路時不做。回傳取消函式，給 useEffect 清除用。
 */
export function prefetchJson(paths: string[]): () => void {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || /2g/.test(connection?.effectiveType ?? '')) return () => {};
  const idle = window.requestIdleCallback ?? ((callback: () => void) => window.setTimeout(callback, 200));
  const queue = paths.filter((p) => !cache.has(p));
  let cancelled = false;
  const next = () => {
    const path = queue.shift();
    if (cancelled || !path) return;
    idle(() => {
      if (!cancelled) fetchJson(path, 'low').then(next, next);
    });
  };
  next();
  return () => {
    cancelled = true;
  };
}

/**
 * 讀取 data/ 底下的 JSON。切換檔案時保留上一份資料直到新資料到達，
 * 畫面不會閃成空白（loading 期間由呼叫端調淡顯示）。
 */
export function useJson<T>(path: string | null): { data: T | null; loading: boolean; error: Error | null } {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: Error | null }>({
    path: null,
    data: null,
    error: null,
  });

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    // 點檔的文字欄位到了（城6）：換成合併好的
    const off = onJsonUpdate(path, (data) => !cancelled && setState({ path, data: data as T, error: null }));
    fetchJson<T>(path).then(
      (data) => !cancelled && setState({ path, data, error: null }),
      (error: Error) => !cancelled && setState((s) => ({ ...s, path, error })),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [path]);

  return { data: state.data, loading: path !== state.path, error: state.error };
}

/**
 * 側欄依國家分檔的資料（pipeline/panel_parts.py，2026-10-31）：先讀 <dir>/index.json（有檔的國家與各國共用的欄位），
 * 這一國有檔才下載 <dir>/<ISO3>.json。index 沒列的國家：part 是 null、loading 是 false（這一國沒有資料）。
 * 換國家時不留上一國的資料（part 在新的檔到之前是 null）
 */
export function useCountryPart<T, S extends object = object>(
  dir: string,
  iso3: string,
): { index: (S & { countries: string[] }) | null; part: T | null; loading: boolean; error: Error | null } {
  const index = useJson<S & { countries: string[] }>(`${dir}/index.json`);
  const has = index.data?.countries.includes(iso3) ?? false;
  const file = useJson<T>(has ? `${dir}/${iso3}.json` : null);
  return {
    index: index.data,
    part: has && !file.loading ? file.data : null,
    loading: index.loading || (has && file.loading),
    error: index.error ?? (has ? file.error : null),
  };
}

/** 一次讀多個檔案（例如一個主題的所有指標），還沒到的位置是 null（失敗的也是 null；要分辨用 useJsonManyStatus） */
export function useJsonMany<T>(paths: string[]): (T | null)[] {
  return useJsonManyStatus<T>(paths).data;
}

/**
 * 同 useJsonMany，另外回報哪些檔案下載失敗（failed），retry() 重新下載（失敗的不在快取裡，會真的再抓一次）。
 * 國家側欄用：原本失敗的指標當成還沒到，數值卡片與圖表一直是灰色的「載入中」（2026-10-31）
 */
export function useJsonManyStatus<T>(paths: string[]): { data: (T | null)[]; failed: boolean[]; retry: () => void } {
  const key = paths.join('|');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; attempt: number; data: (T | null)[]; failed: boolean[] }>({
    key: '',
    attempt: 0,
    data: [],
    failed: [],
  });

  // 點檔的文字欄位到了（城6）：重讀一次（快取已經是合併好的）
  const [merged, setMerged] = useState(0);
  useEffect(() => {
    const list = key ? key.split('|') : [];
    const offs = list.map((p) => onJsonUpdate(p, () => setMerged((n) => n + 1)));
    return () => offs.forEach((off) => off());
  }, [key]);
  useEffect(() => {
    let cancelled = false;
    const list = key ? key.split('|') : [];
    Promise.all(
      list.map((p) =>
        fetchJson<T>(p).then(
          (data) => ({ data, failed: false }),
          () => ({ data: null, failed: true }),
        ),
      ),
    ).then((rows) => {
      if (!cancelled) setState({ key, attempt, data: rows.map((r) => r.data), failed: rows.map((r) => r.failed) });
    });
    return () => {
      cancelled = true;
    };
  }, [key, attempt, merged]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  // 重試中：照舊是 null、還不算失敗（畫面回到載入中）
  const current = state.key === key && state.attempt === attempt;
  return {
    data: state.key === key ? state.data : paths.map(() => null),
    failed: current ? state.failed : paths.map(() => false),
    retry,
  };
}
