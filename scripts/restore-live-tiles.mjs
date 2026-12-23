#!/usr/bin/env node
/**
 * 部署時的備援（2026-12-23）：網格圖磚不在版本庫，GitHub 的快取 7 天沒用會被清掉，這時原始資料的主機又連不上
 * （JRC 停機過）就沒有圖磚可以部署。上一版的圖磚還在線上的網站裡，照線上的 meta.json 把同一批檔拿回來。
 *
 *   node scripts/restore-live-tiles.mjs <資料夾> [<資料夾> ...]      例如 population-density warming
 *
 * - public/tiles/<資料夾>/meta.json 已經在的跳過。
 * - 每一期的總大小要跟 meta.json 的 bytes 一樣，全部拿齊才寫 meta.json（deploy.yml 用它判斷這種網格在不在）。
 * - 有拿回任何一種時，在 GITHUB_OUTPUT 寫 restored=true。
 * 環境變數：TILES_FROM 網站的網址（預設線上的網站）、TILES_OUT 輸出的資料夾（預設 public/tiles）、CONCURRENCY 同時幾個請求（預設 48）。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FROM = new URL('tiles/', process.env.TILES_FROM ?? 'https://skywitness.github.io/map/');
const OUT = process.env.TILES_OUT ?? join(fileURLToPath(new URL('..', import.meta.url)), 'public/tiles');
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 48);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 讀一個檔；連線失敗、429、5xx 等一下再試，照 Retry-After */
async function get(path) {
  let last;
  for (let i = 0; i < 6; i++) {
    let wait = 1000 * 2 ** i;
    try {
      const res = await fetch(new URL(path, FROM), { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      last = new Error(`HTTP ${res.status} ${path}`);
      if (res.status !== 429 && res.status < 500) break;
      wait = Math.max(wait, Number(res.headers.get('retry-after') ?? 0) * 1000);
    } catch (e) {
      last = e;
    }
    await sleep(Math.min(wait, 60_000));
  }
  throw last;
}

/** meta.json 的 tiles（每個縮放級數一串位元，第 y × 2^z + x 個，低位元在前）→ 有內容的 z/x/y */
function* occupied(meta) {
  for (const [z, b64] of meta.tiles.entries()) {
    const bits = Buffer.from(b64, 'base64');
    for (let i = 0; i < 4 ** z; i++) if (bits[i >> 3] & (1 << (i & 7))) yield `${z}/${i % 2 ** z}/${Math.floor(i / 2 ** z)}`;
  }
}

async function restore(dir) {
  if (existsSync(join(OUT, dir, 'meta.json'))) return false;
  const started = Date.now();
  const metaRaw = await get(`${dir}/meta.json`);
  const meta = JSON.parse(metaRaw);
  const tiles = [...occupied(meta)];
  const queue = meta.epochs.flatMap((epoch) => tiles.map((t) => [epoch, t]));
  const tmp = join(OUT, `${dir}.live-tmp`);
  rmSync(tmp, { recursive: true, force: true });
  const bytes = Object.fromEntries(meta.epochs.map((e) => [e, 0]));
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < queue.length) {
        const [epoch, t] = queue[next++];
        const path = `${meta.version}/${epoch}/${t}.png`;
        const data = await get(`${dir}/${path}`);
        mkdirSync(dirname(join(tmp, path)), { recursive: true });
        writeFileSync(join(tmp, path), data);
        bytes[epoch] += data.length;
      }
    }),
  );
  for (const e of meta.epochs) {
    if (meta.bytes && meta.bytes[e] !== bytes[e]) throw new Error(`${dir} ${e}：大小 ${bytes[e]}，應為 ${meta.bytes[e]}`);
  }
  writeFileSync(join(tmp, 'meta.json'), metaRaw);
  rmSync(join(OUT, dir), { recursive: true, force: true });
  renameSync(tmp, join(OUT, dir));
  const total = Object.values(bytes).reduce((a, b) => a + b, 0);
  console.log(`${dir}：從線上拿回 ${queue.length} 張、${(total / 1e6).toFixed(0)} MB，${((Date.now() - started) / 1000).toFixed(0)} 秒`);
  return true;
}

let restored = false;
let failed = false;
for (const dir of process.argv.slice(2)) {
  try {
    restored = (await restore(dir)) || restored;
  } catch (e) {
    console.log(`::warning::${dir} 沒辦法從線上拿回：${e.message}`);
    failed = true;
  }
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `restored=${restored}\n`);
process.exitCode = failed ? 1 : 0;
