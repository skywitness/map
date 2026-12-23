"""資料管線共用工具：路徑、下載快取、輸出 JSON。"""
from __future__ import annotations

import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "pipeline" / ".cache"
OUT_DIR = ROOT / "public" / "data"
REFRESH = False  # run.py --refresh 會設成 True，忽略下載快取
USER_AGENT = "world-map-viz-pipeline/0.1 (+https://github.com/skywitness/map)"

# Windows 中文環境的主控台預設是 cp950，統一改成 UTF-8 避免輸出國名時當掉
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


# 憑證缺 Subject Key Identifier 的主機（內政部統計查詢網、文化部、文化資產局、國科會、衛福部、勞動部、中央銀行與民航局的開放資料，2026-10-29；觀光署的開放資料 media.taiwan.net.tw，2026-10-29；教育部統計處，2026-10-30；中央銀行的國際收支 cpx.cbc.gov.tw、教育部的教育統計查詢網 eds.moe.gov.tw，2026-10-30；環境部的開放資料 data.moenv.gov.tw、內政部的開放資料 opdadm.moi.gov.tw、僑委會的開放資料 oas.ocac.gov.tw、中央氣象署 rdc28.cwa.gov.tw、內政部不動產資訊平台 pip.moi.gov.tw、內政部全球資訊網的下載 ws.moi.gov.tw、警政署統計查詢網 ba.npa.gov.tw，2026-10-30）：Python 3.13 預設的
# VERIFY_X509_STRICT 會拒絕，這幾個主機只拿掉這一項嚴格檢查，憑證鏈與主機名稱照樣驗證（curl、瀏覽器都接受這張憑證）
RELAXED_X509_HOSTS = {"statis.moi.gov.tw", "cloud.culture.tw", "mas.nstc.gov.tw", "www.mohw.gov.tw", "apiservice.mol.gov.tw",
                      "www.cbc.gov.tw", "www.caa.gov.tw", "data.boch.gov.tw", "stats.moe.gov.tw", "www.forest.gov.tw",
                      "stat.thb.gov.tw", "cpx.cbc.gov.tw", "eds.moe.gov.tw", "data.moenv.gov.tw",
                      "opdadm.moi.gov.tw", "oas.ocac.gov.tw", "rdc28.cwa.gov.tw",
                      "pip.moi.gov.tw", "ws.moi.gov.tw",
                      "ba.npa.gov.tw", "media.taiwan.net.tw", "www2.moeaea.gov.tw", "isbn.ncl.edu.tw"}
# 只接受 Python 預設排除的加密套件（RSA 金鑰交換）的主機（國科會的開放資料，2026-10-29）：改用 OpenSSL 的 DEFAULT 套件清單，
# 一樣是 TLS 1.2 加密、驗證憑證，只是沒有前向保密；下載的是公開資料
LEGACY_CIPHER_HOSTS = {"mas.nstc.gov.tw"}
# 沒有送出中繼憑證的主機（國健署，2026-10-30：只送伺服器憑證，curl、Python 都驗不過；瀏覽器會依憑證的 AIA 自己去抓）：
# 照憑證 AIA 寫的網址下載那張中繼憑證加進信任清單，一樣驗證到系統的根憑證（TWCA Global Root CA）
MISSING_INTERMEDIATE = {"www.hpa.gov.tw": "http://sslserver.twca.com.tw/cacert/secure_sha2_2023G3.crt"}


def _ssl_context(url: str):
    import ssl

    host = urllib.parse.urlsplit(url).hostname
    if host not in RELAXED_X509_HOSTS and host not in LEGACY_CIPHER_HOSTS and host not in MISSING_INTERMEDIATE:
        return None
    ctx = ssl.create_default_context()
    if host in MISSING_INTERMEDIATE:
        der = download(MISSING_INTERMEDIATE[host], "ca", MISSING_INTERMEDIATE[host].rsplit("/", 1)[1]).read_bytes()
        ctx.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(der))
    if host in RELAXED_X509_HOSTS:
        ctx.verify_flags &= ~ssl.VERIFY_X509_STRICT
    if host in LEGACY_CIPHER_HOSTS:
        ctx.set_ciphers("DEFAULT")
    return ctx


def download(url: str, source: str, filename: str) -> Path:
    """下載檔案到 .cache/<source>/<filename>；已存在就直接用快取。"""
    target = CACHE_DIR / source / filename
    if target.exists() and not REFRESH:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"  下載 {url}")
    tmp = target.with_suffix(target.suffix + ".part")
    # 有些網站（Harvard Dataverse）會擋 Python 預設的 User-Agent
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    # 429（維基百科連續下載幾頁就會限流，2026-11-06）：照 Retry-After 等，沒寫的等 30 秒，最多再試 4 次
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, context=_ssl_context(url)) as resp, open(tmp, "wb") as f:
                while chunk := resp.read(1 << 20):
                    f.write(chunk)
            break
        except urllib.error.HTTPError as err:
            if err.code != 429 or attempt == 4:
                raise
            wait = int(err.headers.get("Retry-After") or 30)
            print(f"    429，等 {wait} 秒", flush=True)
            time.sleep(wait + 1)
    tmp.replace(target)
    return target


def write_json(path: Path, data: object, quiet: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    if not quiet:
        print(f"  輸出 {path.relative_to(ROOT)} ({path.stat().st_size / 1024:.0f} KB)")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_manifest_part(out: Path, topic: str, part: str, data: dict) -> None:
    """合併的主題（第七批：南極、航空、運動…）由好幾個步驟輸出到同一個資料夾：manifest.json 的 parts 各步驟一份，
    generatedAt 是最後跑的那一步（頁尾的「資料更新」），別的步驟寫的那份留著"""
    path = out / "manifest.json"
    m = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if m.get("topic", topic) != topic:
        m = {"topic": topic, "parts": {}}
    # 主題自己的步驟寫的 manifest（沒有 topic 欄位）也留著，只加上 parts
    m["topic"] = topic
    now = now_iso()
    m["generatedAt"] = now
    m["parts"] = {**m.get("parts", {}), part: {"generatedAt": now, **data}}
    write_json(path, m)


def indicator_file(
    indicator: str,
    unit: str,
    years: list[int],
    values: dict[str, list[float | None]],
    **extra: object,
) -> dict:
    """所有主題共用的指標檔格式：每個國家一個陣列，與 years 一一對應，缺值為 null。

    extra 常用的欄位：projectionFrom、aggregates、notes（中文附註）與 notesEn（英文附註，英文介面用）。
    輸出前用 compact_indicator() 壓縮數值（前端 src/lib/data.ts 讀取時還原）。
    """
    return compact_indicator({"indicator": indicator, "unit": unit, "years": years, **extra, "values": values})


# ── 指標檔的數值壓縮（DESIGN.md 第 3 節） ──────────────────────────
# 每個序列存成 [十進位指數 e, 逐年差分的整數…]，值 = 累加 × 10^e。逐年變化通常很小，gzip 後檔案小很多。
# 精度：序列的最大值保留 5 位有效數字，每個非 0 的值至少保留 4 位（畫面上最多顯示 4 位，例如「2,332 萬」），
# 也不會比原本的小數位數更細。只有 6 位數以上的整數（例如人均 GDP 超過 10 萬）最後一位會變成 0。
SERIES_DIGITS = 5
MIN_DIGITS = 4


def _decimals(v: float) -> int:
    """這個數原本有幾位小數（最多 6 位）"""
    if isinstance(v, int) or float(v).is_integer():
        return 0
    return min(-int(Decimal(repr(v)).as_tuple().exponent), 6)


def series_exponent(series: list[float | None]) -> int:
    nonzero = [abs(v) for v in series if v]
    if not nonzero:
        return 0
    by_max = math.floor(math.log10(max(nonzero))) - (SERIES_DIGITS - 1)
    by_min = math.floor(math.log10(min(nonzero))) - (MIN_DIGITS - 1)
    finest = -max(_decimals(v) for v in series if v is not None)
    return max(min(by_max, by_min), finest)


def compact_series(series: list[float | None]) -> list[int | None]:
    """[e, d1, d2, …]：d 是跟前一個非 null 值的差，null 原樣保留、不影響累加。"""
    e = series_exponent(series)
    out: list[int | None] = [e]
    prev = 0
    for v in series:
        if v is None:
            out.append(None)
            continue
        q = round(v * 10**-e) if e < 0 else round(v / 10**e)
        out.append(q - prev)
        prev = q
    return out


def expand_series(compact: list[int | None]) -> list[float | None]:
    """compact_series() 的反向：讀回已經輸出的指標檔（例如來源暫時下載不到、沿用上次的值）"""
    e, acc, out = compact[0], 0, []
    for d in compact[1:]:
        if d is None:
            out.append(None)
            continue
        acc += d
        out.append(acc * 10**e if e >= 0 else acc / 10**-e)
    return out


def read_indicator(path: Path) -> tuple[list[int], dict[str, dict[int, float]]]:
    """已經輸出的指標檔 → (年份, {iso3 或子項: {年: 值}})"""
    data = json.loads(path.read_text(encoding="utf-8"))
    years = data["years"]
    series = data["values"]
    if data.get("encoding") == "delta":
        series = {k: expand_series(v) for k, v in series.items()}
    return years, {k: {y: v for y, v in zip(years, s) if v is not None} for k, s in series.items()}


def compact_indicator(data: dict) -> dict:
    """把指標檔的 values、aggregates 換成差分編碼；已經壓縮過的原樣回傳。"""
    if data.get("encoding") == "delta":
        return data
    out = {k: v for k, v in data.items() if k not in ("values", "aggregates")}
    out["encoding"] = "delta"
    if "aggregates" in data:
        out["aggregates"] = {k: compact_series(s) for k, s in data["aggregates"].items()}
    out["values"] = {k: compact_series(s) for k, s in data["values"].items()}
    return out


# ── 流向檔（前端 src/lib/data.ts 的 decode() 還原） ──────────
FLOW_WAYS = ("export", "import")
_BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz"
_FLOW_PARTNER = re.compile(r"([A-Z]{3})([0-9a-z]+)")


def _base36(n: int) -> str:
    out = ""
    while True:
        n, r = divmod(n, 36)
        out = _BASE36[r] + out
        if n == 0:
            return out


def compact_flows(data: dict) -> dict:
    """流向檔的每個國家 [總額, [[夥伴, 金額], …]] 接成一個字串（2026-12-24，DESIGN.md 第 3 節）：總額、夥伴代碼、金額、
    夥伴代碼、金額…，數字是 36 進位（小寫），代碼是大寫，所以不必分隔。數值完全不變，檔案約剩一半。
    只給數值是非負整數、沒有估算標記的流向檔用（topics/trade.py 的 _write_item()）；已經壓縮過的原樣回傳。

    export、import 留成空的，內容放在 packed：部署時已經開著的舊版網頁讀到新的檔，會寫「沒有資料」，不會出錯
    """
    if data.get("encoding") == "flow36":
        return data
    packed: dict[str, dict[str, str]] = {}
    for way in FLOW_WAYS:
        packed[way] = {}
        for iso3, (total, partners) in data[way].items():
            for code, value in [("AAA", total), *partners]:  # 有第三個值（估算）的在這裡就會報錯
                if type(value) is not int or value < 0 or not re.fullmatch("[A-Z]{3}", code):
                    raise ValueError(f"流向檔不能壓縮：{iso3} {code} {value!r}")
            packed[way][iso3] = _base36(total) + "".join(code + _base36(value) for code, value in partners)
    return {**{k: v for k, v in data.items() if k not in FLOW_WAYS}, "encoding": "flow36",
            **{way: {} for way in FLOW_WAYS}, "packed": packed}


def expand_flows(data: dict) -> dict:
    """compact_flows() 的反向：讀回已經輸出的流向檔。沒有壓縮的原樣回傳"""
    if data.get("encoding") != "flow36":
        return data
    out = {k: v for k, v in data.items() if k not in ("encoding", "packed")}
    for way in FLOW_WAYS:
        out[way] = {}
        for iso3, text in data["packed"][way].items():
            total = re.match("[0-9a-z]+", text)[0]
            partners = _FLOW_PARTNER.findall(text[len(total):])
            out[way][iso3] = [int(total, 36), [[code, int(value, 36)] for code, value in partners]]
    return out


# ── 疊加圖層的點與線（前端 src/map/Overlays.tsx 的 decodePoints、decodeLines 還原） ──────────
def more_path(path: Path) -> Path:
    """大型點檔的「其餘的點」：cities.json → cities-more.json（前端 PointsOverlayDef.more）"""
    return path.with_name(f"{path.stem}-more.json")


def text_path(path: Path) -> Path:
    """點檔的文字欄位（2026-11-06，城6）：castles.json → castles-text.json"""
    return path.with_name(f"{path.stem}-text.json")


def split_text(data: dict, text: tuple[str, ...] | list[str], name: str) -> tuple[dict, dict]:
    """點檔（points_file() 的輸出）的文字欄位分出去（2026-11-06，城6，DESIGN.md 第 13 節；前端 lib/data.ts 的 textFile）：
    主檔只留畫圖要的欄位（位置、大小、顏色、時間），加上 textFile（同一個資料夾的檔名）；文字檔是 {fields, columns}，
    列的順序跟主檔一樣。文字欄位只能是原樣存的字串（不能在 scale、delta、字串表裡）"""
    text = [f for f in data["fields"] if f in text]
    for f in text:
        if f in data.get("scale", {}) or f in data.get("delta", []) or f in (data.get("strings") or {}).get("fields", []):
            raise ValueError(f"文字欄位 {f} 不能是數值、差分或字串表的欄位")
    keep = [i for i, f in enumerate(data["fields"]) if f not in text]
    moved = [i for i, f in enumerate(data["fields"]) if f in text]
    main = {**data, "fields": [data["fields"][i] for i in keep], "columns": [data["columns"][i] for i in keep], "textFile": name}
    return main, {"fields": [data["fields"][i] for i in moved], "columns": [data["columns"][i] for i in moved]}


def write_points(path: Path, data: dict, text: tuple[str, ...] | list[str] = (), quiet: bool = False) -> None:
    """寫點檔；text 有欄位時分成兩個檔（split_text），沒有時跟 write_json 一樣"""
    if not text:
        write_json(path, data, quiet=quiet)
        return
    main, words = split_text(data, text, text_path(path).name)
    write_json(path, main, quiet=quiet)
    write_json(text_path(path), words, quiet=quiet)


def load_points_json(path: Path) -> dict:
    """讀回點檔（給其他主題用）：文字欄位分出去的（textFile）合併回來"""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    name = data.pop("textFile", None)
    if name:
        words = json.loads((Path(path).parent / name).read_text(encoding="utf-8"))
        data["fields"] = data["fields"] + words["fields"]
        data["columns"] = data["columns"] + words["columns"]
    return data


def write_layered_points(path: Path, rows: list[dict[str, object]], important, *args, text: tuple[str, ...] | list[str] = (), **kwargs) -> tuple[dict, dict]:
    """大型點檔分層（2026-10-31，DESIGN.md 第 13 節；前端 PointsOverlayDef.more）：path 只有重要的點
    （important(row) 為真，地圖縮小時會畫的那些），<name>-more.json 是其餘的，放大到 more.minZoom 才下載、接在後面。
    兩份各自照 rows 的順序（rows 依 delta 欄位排序過的話，兩份也是排序的）；其他參數照 points_file()。
    text：文字欄位另外放（write_points，兩份各自一個 -text.json）"""
    base = [r for r in rows if important(r)]
    rest = [r for r in rows if not important(r)]
    first = points_file(base, *args, **kwargs)
    more = points_file(rest, *args, **kwargs)
    write_points(path, first, text, quiet=True)
    write_points(more_path(path), more, text, quiet=True)
    print(f"  {path.name}：重要的 {len(base)} 個點，其餘 {len(rest)} 個在 {more_path(path).name}" + (f"（文字欄位 {list(text)} 另外放）" if text else ""))
    return first, more


def read_points_file(data: dict) -> list[dict[str, object]]:
    """points_file() 的反運算：還原成寫入時的紀錄（數值是量化過的），重新編碼時用同樣的參數會得到同樣的結果"""
    fields = data["fields"]
    scale = data.get("scale", {})
    delta = set(data.get("delta", []))
    strings = data.get("strings") or {}
    string_fields = set(strings.get("fields", []))
    table = strings.get("table", [])
    n = len(data["columns"][0]) if data["columns"] else 0
    rows: list[dict[str, object]] = [{} for _ in range(n)]
    for field, col in zip(fields, data["columns"]):
        q = scale.get(field)
        acc = 0
        for i, v in enumerate(col):
            if field in string_fields:
                rows[i][field] = table[v] if v else None
            elif v is None or q is None:
                rows[i][field] = v
            elif field in delta:
                acc += v
                rows[i][field] = acc * q
            else:
                rows[i][field] = v * q
    return rows


def points_params(data: dict) -> dict:
    """已經寫好的點檔的編碼參數（fields、scale、delta、strings），給 write_layered_points 重新編碼用"""
    strings = (data.get("strings") or {}).get("fields", [])
    return {"fields": data["fields"], "scale": data.get("scale", {}), "delta": data.get("delta", []), "strings": strings}


def points_file(
    rows: list[dict[str, object]],
    fields: list[str],
    scale: dict[str, float],
    delta: tuple[str, ...] | list[str] = (),
    strings: tuple[str, ...] | list[str] = (),
) -> dict:
    """一般點圖層的資料檔（src/topics/types.ts 的 PointsData），欄位分開存。

    - scale 裡的欄位是數值：存 round(值 / scale) 的整數，例如經緯度 0.01（約 1 公里）、規模 0.1；
      其他欄位原樣存（字串，或 None）。
    - delta 裡的欄位存跟前一個非 None 值的差：rows 先依這個欄位排序（年份、經度），差分後的數字很小，gzip 壓得很好。
    - strings 裡的欄位是重複很多次的字串（例如河流名稱）：存成字串表（輸出的 strings.table）的索引，0 是沒有值。
    """
    table: list[str] = [""]
    index: dict[str, int] = {}
    columns: list[list[object]] = []
    for field in fields:
        q = scale.get(field)
        col: list[object] = []
        prev = 0
        for row in rows:
            v = row.get(field)
            if field in strings:
                if v is None or v == "":
                    col.append(0)
                else:
                    if v not in index:
                        index[v] = len(table)
                        table.append(str(v))
                    col.append(index[v])
                continue
            if v is None or q is None:
                col.append(v)
                continue
            n = round(float(v) / q)
            if field in delta:
                col.append(n - prev)
                prev = n
            else:
                col.append(n)
        columns.append(col)
    out: dict[str, object] = {
        "fields": fields, "scale": {f: scale[f] for f in fields if f in scale}, "delta": list(delta), "columns": columns,
    }
    if strings:
        out["strings"] = {"fields": [f for f in fields if f in strings], "table": table}
    return out


VERTEX_CODES = "0123456789abcdefghijklmnopqrstuvwxyz"


def lines_file(
    lines: list[list[tuple[float, float]]],
    quantum: float = 0.01,
    types: list[int] | None = None,
    *,
    vertex_types: list[list[int]] | None = None,
    records: list[dict[str, object]] | None = None,
    record_fields: list[str] | None = None,
    record_scale: dict[str, float] | None = None,
    record_delta: tuple[str, ...] | list[str] = (),
    record_strings: tuple[str, ...] | list[str] = (),
    groups: tuple[str, dict] | None = None,
) -> dict:
    """一般線圖層的資料檔（LinesData）：跟鐵路同一種差分編碼，每條線第一個點是量化後的絕對座標，之後是差分。

    跨 180° 經線的線要先把經度展開成連續的（可以超過 ±180），否則 MapLibre 會畫出橫越整個地圖的線。
    types 是每條線的分類代碼（例如板塊邊界的種類），跟 lines 一一對應。

    records（選填）：每條線一筆紀錄（例如海底電纜的名稱、啟用年份），用 points_file() 的格式存
    （record_fields、record_scale、record_delta 同它的參數）；量化後不到兩個點而被丟掉的線，紀錄也一起拿掉，
    第 i 條線一定對應第 i 筆。前端的 tooltip 與時間篩選（timeField）用它。

    vertex_types（選填）：每條線每個頂點的分類代碼（0–35，例如颱風每個時間點的強度），存成一個字元一個頂點的字串；
    前端依代碼把線切成好幾段上色。量化後重疊的頂點只留第一個，代碼也跟著拿掉。

    record_strings：紀錄裡重複很多次的字串欄位，存成字串表（points_file() 的 strings）。
    groups（選填）：(欄位, points_file() 的輸出)，很多條線共用的資料（例如同一個河流系統的名稱、流入的海、長度）只存一次：
    groups 的每一筆也有這個欄位，前端還原時把欄位值相同的那一筆併進每條線的紀錄。
    """
    encoded: list[list[int]] = []
    kept: list[int] = []
    kept_vertex: list[str] = []
    kept_records: list[dict[str, object]] = []
    for i, line in enumerate(lines):
        q = [(round(x / quantum), round(y / quantum)) for x, y in line]
        keep = [j for j in range(len(q)) if j == 0 or q[j] != q[j - 1]]
        if len(keep) < 2:
            continue
        q = [q[j] for j in keep]
        flat = [q[0][0], q[0][1]]
        for (x0, y0), (x1, y1) in zip(q, q[1:]):
            flat += [x1 - x0, y1 - y0]
        encoded.append(flat)
        if types is not None:
            kept.append(types[i])
        if vertex_types is not None:
            codes = vertex_types[i]
            if len(codes) != len(line):
                raise ValueError(f"第 {i} 條線有 {len(line)} 個頂點，vertex_types 卻有 {len(codes)} 個")
            kept_vertex.append("".join(VERTEX_CODES[codes[j]] for j in keep))
        if records is not None:
            kept_records.append(records[i])
    out: dict[str, object] = {"quantum": quantum, "lines": encoded}
    if types is not None:
        out["types"] = kept
    if vertex_types is not None:
        out["vertexTypes"] = kept_vertex
    if records is not None:
        if not record_fields:
            raise ValueError("有 records 時要給 record_fields")
        out["records"] = points_file(kept_records, record_fields, record_scale or {}, record_delta, record_strings)
    if groups is not None:
        out["groups"] = {"field": groups[0], "records": groups[1]}
    return out


def year_span(series: dict[str, dict[int, float]], min_share: float = 0.3) -> list[int]:
    """各國資料涵蓋的連續年份。頭尾國家數不到最多那一年 min_share 倍的年份不收，
    否則最新一年常常只有少數國家先公布，地圖幾乎全灰。"""
    counts: dict[int, int] = {}
    for s in series.values():
        for y in s:
            counts[y] = counts.get(y, 0) + 1
    enough = [y for y, n in counts.items() if n >= max(counts.values()) * min_share]
    return list(range(min(enough), max(enough) + 1))


def latest_year_span(series: dict[str, dict[int, float]], within: int, min_share: float = 0.3) -> list[int]:
    """稀疏的指標（普查、隔幾年才調查一次）用：前端會用每個國家 within 年內最近一年的值（指標檔的 latestWithin），
    所以依「within 年內有資料的國家數」決定涵蓋的年份，頭尾國家數不到最多那年 min_share 倍的年份不收。"""
    observed = {y for s in series.values() for y in s}
    counts = {
        y: sum(1 for s in series.values() if any(y - within <= k <= y for k in s))
        for y in range(min(observed), max(observed) + 1)
    }
    enough = [y for y, n in counts.items() if n >= max(counts.values()) * min_share]
    return list(range(min(enough), max(enough) + 1))


def later_years_note(
    by_year: dict[int, float], years: list[int], fmt_zh, fmt_en=None, label_zh: str = "台灣", label_en: str = "Taiwan",
) -> tuple[str, str] | None:
    """某國（多半是台灣）比地圖時間軸更新的年份寫成附註的一句，例如「台灣 2025 年 81.27 歲（地圖的年份到 2023 年）」。
    時間軸依各國的資料量截（year_span），不為一國延長；那些年份不在指標檔的 values 裡，只能寫在附註
    （製作手冊第八批 159，使用者 2026-10-30 決定）。fmt_zh、fmt_en 把值轉成字串（含單位）。"""
    later = sorted(y for y in by_year if years and y > years[-1] and by_year[y] is not None)
    if not later:
        return None
    fmt_en = fmt_en or fmt_zh
    return (
        f"{label_zh} " + "、".join(f"{y} 年{_cjk_gap(fmt_zh(by_year[y]))}" for y in later) + f"（地圖的年份到 {years[-1]} 年）",
        f"{label_en}: " + ", ".join(f"{fmt_en(by_year[y])} in {y}" for y in later) + f" (the map runs to {years[-1]})",
    )


def _cjk_gap(text: str) -> str:
    """「2025 年」後面接中文不留空格、接數字留一個"""
    return text if text and "\u4e00" <= text[0] <= "\u9fff" else f" {text}"


def append_note(notes: dict, notes_en: dict, iso3: str, extra: tuple[str, str] | None) -> None:
    """在 notes、notes_en 的某國附註後面接一句（沒有附註就新增）"""
    if not extra:
        return
    zh, en = extra
    notes[iso3] = f"{notes[iso3].rstrip('。')}。{zh}。" if notes.get(iso3) else f"{zh}。"
    notes_en[iso3] = f"{notes_en[iso3].rstrip('.')}. {en}." if notes_en.get(iso3) else f"{en}."


def to_series(by_year: dict[int, float], years: list[int], digits: int | None = None) -> list[float | None]:
    """{year: value} → 對齊 years 的陣列，缺值為 None。"""
    out: list[float | None] = []
    for y in years:
        v = by_year.get(y)
        out.append(None if v is None else (round(v) if digits == 0 else round(v, digits) if digits else v))
    return out
