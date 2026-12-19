"""
저장소 — 구글시트(운영) 또는 로컬 CSV(개발).

STORE=sheets  : 환경변수 GCP_SA_JSON(서비스계정 키 JSON 문자열), SHEET_ID 필요
STORE=local   : ./local_db/<탭>.csv (구글 설정 없이 배치·화면을 시험할 때)

모든 탭은 1행이 헤더. 값은 문자열/숫자 그대로 넣고, 읽을 때는 dict 목록으로 돌려준다.
"""
import csv
import json
import os
from pathlib import Path

# 탭 이름 → 헤더. 배치가 처음 돌 때 없는 탭은 이 헤더로 만든다.
from stkler.screen import COLS as SCREEN_COLS

SCHEMA = {
    "universe": ["code", "name", "market", "price", "chg", "mktcap", "corp_code", "industry_code", "updated"],
    "snapshot": ["code", "name", "market", "price", "chg", "mktcap", "per", "pbr", "eps", "bps", "fper", "feps",
                 "div_yield", "dps", "foreign_rate", "high52", "low52", "target_price", "recomm",
                 "consensus_date", "updated"],
    "naver_fin": ["code", "freq", "period", "est", "revenue", "op", "np", "np_ctrl", "opm", "npm", "roe",
                  "debt_ratio", "eps", "per", "bps", "pbr", "dps"],
    "dart_q": ["code", "year", "q", "fs", "revenue", "op", "np", "revenue_cum", "op_cum", "np_cum",
               "assets", "liabilities", "equity", "cur_assets", "cur_liab", "retained"],
    "dart_y": ["code", "year", "fs", "revenue", "cogs", "sga", "op", "np", "np_ctrl", "assets", "liabilities",
               "equity", "equity_ctrl", "cash", "cfo", "cfi", "cff", "capex", "div_paid", "buyback",
               "fv", "gp", "fin_inc", "fin_cost", "pretax", "tax", "cur_assets", "st_fin", "recv", "inv",
               "ncur_assets", "ppe", "intang", "cur_liab", "ncur_liab", "borrow_st", "borrow_cl", "bonds",
               "borrow_lt", "retained", "dep", "amort", "capex_int",      # fv 뒤는 2026-12-12 추가
               "equity_inc", "oth_inc", "oth_cost", "inv_prop", "assoc", "goodwill", "payable"],   # 2026-12-14 (fv=3)
    # 1~3분기 전체 재무제표(종목당 한 줄) — json {"2026.3": {항목: 억원}}, 손익·현금흐름은 그 해 누적. have는 받은 분기(쉼표)
    "fin_q": ["code", "updated", "have", "json"],
    "dividend": ["code", "year", "dps", "payout", "yield", "total"],
    "price_m": ["code", "ym", "close", "high", "low", "volume", "foreign_rate"],
    "company_info": ["code", "corp_name", "ceo", "est_dt", "homepage", "address", "induty_code", "acc_mt",
                     "issued", "treasury", "float", "description", "updated"],
    "consensus_hist": ["date", "code", "period", "revenue", "op", "np", "eps", "target_price"],
    "employee": ["code", "year", "emp", "emp_f", "salary_total", "salary_avg", "execs"],
    "shares_y": ["code", "year", "issued", "treasury", "float", "major_ratio"],   # 연도별 주식수·최대주주 지분율(사업보고서)
    "holder": ["code", "year", "name", "relate", "shares", "ratio"],              # 최대주주·특수관계인 — 종목마다 최신 연도만
    # 연도별 임원 보수·자기주식 변동·소액주주(사업보고서) — 2026-12-14
    "own_y": ["code", "year", "exec_n", "exec_total", "exec_avg", "ts_begin", "ts_acq", "ts_disp", "ts_burn", "ts_end",
              "mr_holders", "mr_holders_rate", "mr_shares_rate"],
    # 종목별 이력 묶음(JSON) — 5% 대량보유·임원 소유보고·자사주 결정·공급계약. 화면이 종목 하나씩 읽는다
    "own": ["code", "updated", "parts", "json"],     # parts: 한 번이라도 받은 묶음(mj,el,td,ct) — 백필 진행 표시
    "target": ["date", "code", "id", "broker", "opinion", "goal", "price"],      # 증권사별 목표주가(네이버 리포트) — 1년 보관
    "flow_s": ["code", "updated", "json"],      # 종목별 투자자 순매수(네이버, 최근 약 6개월) — 화면이 종목 하나씩 읽는다
    "meta": ["key", "value"],
    # 인사이트 (stkler/insight.py)
    "disclosure": ["date", "rcept_no", "code", "name", "market", "cat", "title", "filer", "rm"],
    "research": ["date", "kind", "id", "code", "name", "category", "title", "broker", "reads"],
    "news": ["dt", "office", "oid", "aid", "title", "body"],
    "sector": ["no", "name", "count", "mktcap", "chg", "r1m", "r3m", "r6m", "ytd", "r1y", "rise", "fall"],
    "industry": ["code", "sector_no", "sector"],
    "market": ["date", "kospi", "kosdaq", "usdkrw", "breadth", "hl", "foreign", "fg",
               "s_mom", "s_str", "s_vol", "s_fx", "s_br", "s_hl", "s_fr"],
    "econ": ["group", "name", "code", "price", "chg", "at"],
    "signal": ["date", "code", "name", "type", "text", "v"],
    "company": ["code", "updated", "json"],      # 화면용 종목별 묶음(파생 데이터, 매일 다시 만든다)
    "biz": ["code", "updated", "lvl", "src", "json"],
    "export": ["hs", "ym", "usd", "kg"],         # 관세청 품목별 수출(HS 10자리 · 월) — 달러·kg, 2017년부터   # 사업정보(정기보고서 원문) — lvl 수집 단계, src 읽은 접수번호(쉼표)
    "screen": SCREEN_COLS,                       # 스크리너 지표 표(파생, 매일 다시 만든다)
}


# 큰 원본 탭은 시트에 '종목당 한 줄'로 묶어 둔다 — 칸 수가 많으면 구글이 파일을 여는 데 오래 걸린다(2026-12-15, 620만 칸에 11~14초).
# 실제 탭 이름은 '{탭}_c', 열은 (code, json), json은 code를 뺀 SCHEMA 순서의 줄 목록 [[...], ...].
# 같은 code가 여러 줄이면 위에서부터 이어 붙인다: append는 뒤에 줄만 더하고(싸다), replace가 다시 한 줄로 모은다.
# 쓰는 쪽(batch·build)은 모른다 — read/replace/append가 예전과 같은 dict 목록을 주고받는다.
PACKED = ("price_m", "dart_q", "dart_y", "naver_fin")
PACK_HDR = ["code", "json"]
PACK_MAX = 45000      # 셀 한도 50,000자


def _num(v):
    """'123' → 123. 되돌렸을 때 글자가 똑같은 것만 숫자로 바꾼다(앞자리 0, 끝자리 0은 글자 그대로)."""
    if isinstance(v, str) and v and len(v) < 16:
        for f in (int, float):
            try:
                if str(f(v)) == v and v[-1].isdigit():
                    return f(v)
            except ValueError:
                pass
    return v


def pack(tab, rows):
    """dict 목록 → [[code, json], ...] (종목당 한 줄, 길면 나눈다). 종목 안의 줄 순서는 지킨다."""
    cols = SCHEMA[tab][1:]
    by = {}
    for r in rows:
        by.setdefault(str(r["code"]), []).append(
            json.dumps([_num(_cell(r.get(c))) for c in cols], ensure_ascii=False, separators=(",", ":")))
    out = []
    for code, items in by.items():
        part, size = [], 0
        for s in items:
            if part and size + len(s) > PACK_MAX:
                out.append([code, f"[{','.join(part)}]"])
                part, size = [], 0
            part.append(s)
            size += len(s) + 1
        out.append([code, f"[{','.join(part)}]"])
    return out


def unpack(tab, vals):
    """[[code, json], ...](머리 줄 빼고) → dict 목록. 값은 예전 read처럼 모두 글자."""
    cols = SCHEMA[tab][1:]
    by = {}
    for r in vals:
        if len(r) > 1 and r[0] != "" and r[1]:
            code = str(r[0])
            by.setdefault(code.zfill(6) if code.isdigit() else code, []).extend(json.loads(r[1]))
    return [{"code": code, **dict(zip(cols, (str(v) for v in row + [""] * (len(cols) - len(row)))))}
            for code, rows in by.items() for row in rows]


def _cell(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "Y" if v else ""
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e15:
        return int(v)
    return v


class LocalStore:
    def __init__(self, root="local_db"):
        self.root = Path(root)
        self.root.mkdir(exist_ok=True)

    def _p(self, tab):
        return self.root / f"{tab}.csv"

    def read(self, tab):
        p = self._p(tab)
        if not p.exists():
            return []
        with p.open(encoding="utf-8", newline="") as f:
            return list(csv.DictReader(f))

    def replace(self, tab, rows):
        hdr = SCHEMA[tab]
        with self._p(tab).open("w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(hdr)
            for r in rows:
                w.writerow([_cell(r.get(h)) for h in hdr])

    def upsert(self, tab, rows, key="code"):
        """key가 같은 줄은 바꾸고 없는 건 뒤에 붙인다."""
        new = {str(r[key]): r for r in rows}
        old = [r for r in self.read(tab) if str(r.get(key)) not in new]
        self.replace(tab, old + list(new.values()))

    def read_cols(self, tab, n):
        return [{k: r.get(k) for k in SCHEMA[tab][:n]} for r in self.read(tab)]

    def read_where(self, tab, keys, key="code"):
        keys = {str(k) for k in keys}
        return [r for r in self.read(tab) if str(r.get(key)) in keys]

    def append(self, tab, rows):
        if not rows:
            return
        p = self._p(tab)
        new = not p.exists()
        hdr = SCHEMA[tab]
        with p.open("a", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            if new:
                w.writerow(hdr)
            for r in rows:
                w.writerow([_cell(r.get(h)) for h in hdr])


def _retry_client():
    """구글 시트가 잠깐 내는 오류(429·5xx)면 2·4·8·16·32·64초 쉬고 다시 보내는 gspread HTTP 클라이언트.
    2026-12-18 새벽 build가 company 탭을 쓰다 APIError [500]으로 끝났다 — 그때까지 재시도가 없었다.
    줄 덧붙이기(:append)는 5xx면 다시 보내지 않는다(서버가 실제로 받고 500을 냈으면 줄이 두 번 붙는다)."""
    import time
    import gspread

    class RetryClient(gspread.HTTPClient):
        WAITS = (2, 4, 8, 16, 32, 64)

        def request(self, method, endpoint, *a, **k):
            for n, w in enumerate(self.WAITS + (None,)):
                try:
                    return super().request(method, endpoint, *a, **k)
                except gspread.exceptions.APIError as e:
                    code = e.response.status_code
                    again = code in (408, 429) or (code >= 500 and ":append" not in str(endpoint))
                    if w is None or not again:
                        raise
                    print(f"  ! 시트 {code} — {w}초 뒤 다시 보냄 ({n + 1}/{len(self.WAITS)})", flush=True)
                    time.sleep(w)

    return RetryClient


class SheetStore:
    CHUNK = 5000      # 한 번에 보내는 행 수 (요청 크기·분당 쓰기 한도 고려)
    MAX_WRITE = 5_000_000  # 한 번에 보내는 글자 수 상한 — company 전체(2,773줄 JSON, 수십 MB)를 한 요청으로 보내지 않게
    PACK_ROWS = 12000 # 묶은 탭이 이 줄 수를 넘으면 append가 다시 모은다(종목 약 2,800)
    PACK_CHUNK = 500  # 묶은 탭은 한 줄이 1만 자 안팎

    def __init__(self):
        import gspread
        info = json.loads(_env("GCP_SA_JSON"))
        self.gc = gspread.service_account_from_dict(info, http_client=_retry_client())
        self.sh = self.gc.open_by_key(_env("SHEET_ID"))
        self._ws = {w.title: w for w in self.sh.worksheets()}
        self._hdr_ok = set()

    def packed(self, tab):
        """묶은 탭을 쓰는가 — 묶은 탭이 있거나, 옛 탭도 없으면(새 시트) 그렇다."""
        return tab in PACKED and (f"{tab}_c" in self._ws or tab not in self._ws)

    def ws(self, tab):
        if tab not in self._ws:
            hdr = PACK_HDR if tab.endswith("_c") else SCHEMA[tab]
            w = self.sh.add_worksheet(title=tab, rows=2, cols=len(hdr))
            w.update([hdr], "A1")
            self._ws[tab] = w
            self._hdr_ok.add(tab)
        w = self._ws[tab]
        if tab not in self._hdr_ok:          # SCHEMA 뒤에 열을 늘렸으면 머리 줄을 맞춘다(옛 줄의 새 열은 빈칸)
            self._hdr_ok.add(tab)
            hdr = SCHEMA.get(tab)
            if hdr:
                cur = w.row_values(1)
                if cur != hdr and hdr[:len(cur)] == cur:
                    if w.col_count < len(hdr):
                        w.resize(cols=len(hdr))
                    w.update([hdr], "A1")
        return w

    def read(self, tab):
        if self.packed(tab):
            return unpack(tab, self.ws(f"{tab}_c").get_all_values()[1:])
        vals = self.ws(tab).get_all_values()
        if not vals:
            return []
        hdr = vals[0]
        return [dict(zip(hdr, r)) for r in vals[1:] if any(r)]

    def replace(self, tab, rows):
        if self.packed(tab):
            return self._write(self.ws(f"{tab}_c"), PACK_HDR, pack(tab, rows), self.PACK_CHUNK)
        hdr = SCHEMA[tab]
        self._write(self.ws(tab), hdr, [[_cell(r.get(h)) for h in hdr] for r in rows], self.CHUNK)

    def _write(self, w, hdr, data, step):
        # 먼저 지우면 그 사이 앱이 빈 탭을 읽는다 → 지우지 않고 덮어쓴 뒤 남는 아래 줄만 지운다.
        need = len(data) + 1
        if w.row_count < need or w.col_count < len(hdr):
            w.resize(rows=max(need, w.row_count, 2), cols=max(len(hdr), w.col_count))
        w.update([hdr], "A1")
        i = 0
        while i < len(data):                 # step줄 또는 MAX_WRITE자 중 먼저 차는 쪽에서 끊어 보낸다
            j, size = i, 0
            while j < len(data) and j - i < step:
                size += sum(len(str(v)) for v in data[j])
                if j > i and size > self.MAX_WRITE:
                    break
                j += 1
            w.update(data[i:j], f"A{i + 2}", value_input_option="RAW")
            i = j
        if w.row_count > need:
            w.batch_clear([f"A{need + 1}:{_col(w.col_count)}{w.row_count}"])
            w.resize(rows=max(need, 2))

    def read_cols(self, tab, n):
        """앞 n개 열만 읽는다 — 큰 JSON 열을 건너뛰려고(biz 탭)."""
        assert tab not in PACKED
        w = self.ws(tab)
        vals = w.get(f"A1:{_col(n)}{max(w.row_count, 1)}")
        if not vals:
            return []
        hdr = vals[0]
        return [dict(zip(hdr, r)) for r in vals[1:] if any(r)]

    def read_where(self, tab, keys, key="code"):
        """key(A열)가 keys에 든 줄만 읽는다."""
        assert tab not in PACKED
        w = self.ws(tab)
        keys = {str(k) for k in keys}
        where = [i for i, v in enumerate(w.col_values(1)[1:], start=2)
                 if (str(v).zfill(6) if str(v).isdigit() else str(v)) in keys]
        if not where:
            return []
        hdr = SCHEMA[tab]
        last = _col(len(hdr))
        out = []
        for i in range(0, len(where), 100):
            got = w.batch_get([f"A{j}:{last}{j}" for j in where[i:i + 100]])
            out += [dict(zip(hdr, (g[0] if g else []))) for g in got]
        return out

    MAX_REQ = 8_000_000   # 한 번에 보내는 글자 수 상한 (company JSON이 한 줄 수만 자)

    def upsert(self, tab, rows, key="code"):
        """key(A열)가 같은 줄만 그 자리에서 바꾸고, 없는 건 뒤에 붙인다 — 탭 전체를 다시 쓰지 않는다."""
        assert tab not in PACKED
        if not rows:
            return
        w = self.ws(tab)
        hdr = SCHEMA[tab]
        assert hdr[0] == key
        where = {}
        for i, v in enumerate(w.col_values(1)[1:], start=2):
            where.setdefault(str(v).zfill(6) if str(v).isdigit() else str(v), i)
        last = _col(len(hdr))
        upd, add, size = [], [], 0
        for r in rows:
            vals = [_cell(r.get(h)) for h in hdr]
            i = where.get(str(r[key]))
            if i is None:
                add.append(r)
                continue
            upd.append({"range": f"A{i}:{last}{i}", "values": [vals]})
            size += sum(len(str(v)) for v in vals)
            if size >= self.MAX_REQ:
                w.batch_update(upd, value_input_option="RAW")
                upd, size = [], 0
        if upd:
            w.batch_update(upd, value_input_option="RAW")
        self.append(tab, add)

    def append(self, tab, rows):
        if not rows:
            return
        if self.packed(tab):
            w, data, step = self.ws(f"{tab}_c"), pack(tab, rows), self.PACK_CHUNK
            if w.row_count + len(data) > self.PACK_ROWS:      # 덧붙인 줄이 쌓였으면 종목당 한 줄로 다시 모은다
                return self.replace(tab, self.read(tab) + [dict(r, code=str(r["code"])) for r in rows])
        else:
            hdr = SCHEMA[tab]
            w, data, step = self.ws(tab), [[_cell(r.get(h)) for h in hdr] for r in rows], self.CHUNK
        for i in range(0, len(data), step):
            w.append_rows(data[i:i + step], value_input_option="RAW", insert_data_option="INSERT_ROWS")


def _env(k):
    """시크릿 앞의 BOM·공백 제거 (PowerShell로 넣으면 BOM이 붙는다)."""
    return os.environ.get(k, "").lstrip("\ufeff").strip()


def _col(n):
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def open_store():
    return SheetStore() if os.environ.get("STORE", "local") == "sheets" else LocalStore()


class Meta:
    """진행 상태(백필 커서 등)를 meta 탭에 key/value로 둔다."""

    PART = 40000      # 셀 하나 50,000자 한도 → 긴 값은 key#1, key#2 … 여러 줄로 나눠 둔다

    def __init__(self, store):
        self.store = store
        self.d, parts = {}, {}
        for r in store.read("meta"):
            k, v = str(r["key"]), r["value"]
            base, _, i = k.rpartition("#")
            if base and i.isdigit():
                parts.setdefault(base, {})[int(i)] = v
            else:
                self.d[k] = v
        for base, p in parts.items():
            self.d[base] = self.d.get(base, "") + "".join(p[i] for i in sorted(p))

    def get(self, k, default=None):
        v = self.d.get(k)
        return json.loads(v) if v else default

    def set(self, k, v):
        self.d[k] = json.dumps(v, ensure_ascii=False)

    def save(self):
        rows = []
        for k, v in sorted(self.d.items()):
            chunks = [v[i:i + self.PART] for i in range(0, len(v), self.PART)] or [""]
            rows.append({"key": k, "value": chunks[0]})
            rows += [{"key": f"{k}#{i}", "value": c} for i, c in enumerate(chunks[1:], 1)]
        self.store.replace("meta", rows)
