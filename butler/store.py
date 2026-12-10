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
from butler.screen import COLS as SCREEN_COLS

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
               "equity", "equity_ctrl", "cash", "cfo", "cfi", "cff", "capex", "div_paid", "buyback"],
    "dividend": ["code", "year", "dps", "payout", "yield", "total"],
    "price_m": ["code", "ym", "close", "high", "low", "volume", "foreign_rate"],
    "company_info": ["code", "corp_name", "ceo", "est_dt", "homepage", "address", "induty_code", "acc_mt",
                     "issued", "treasury", "float", "description", "updated"],
    "consensus_hist": ["date", "code", "period", "revenue", "op", "np", "eps", "target_price"],
    "employee": ["code", "year", "emp", "emp_f", "salary_total", "salary_avg", "execs"],
    "meta": ["key", "value"],
    # 인사이트 (butler/insight.py)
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
    "screen": SCREEN_COLS,                       # 스크리너 지표 표(파생, 매일 다시 만든다)
}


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


class SheetStore:
    CHUNK = 5000      # 한 번에 보내는 행 수 (요청 크기·분당 쓰기 한도 고려)

    def __init__(self):
        import gspread
        info = json.loads(_env("GCP_SA_JSON"))
        self.gc = gspread.service_account_from_dict(info)
        self.sh = self.gc.open_by_key(_env("SHEET_ID"))
        self._ws = {w.title: w for w in self.sh.worksheets()}

    def ws(self, tab):
        if tab not in self._ws:
            hdr = SCHEMA[tab]
            w = self.sh.add_worksheet(title=tab, rows=2, cols=len(hdr))
            w.update([hdr], "A1")
            self._ws[tab] = w
        return self._ws[tab]

    def read(self, tab):
        vals = self.ws(tab).get_all_values()
        if not vals:
            return []
        hdr = vals[0]
        return [dict(zip(hdr, r)) for r in vals[1:] if any(r)]

    def replace(self, tab, rows):
        w = self.ws(tab)
        hdr = SCHEMA[tab]
        data = [[_cell(r.get(h)) for h in hdr] for r in rows]
        need = len(data) + 1
        if w.row_count < need or w.col_count < len(hdr):
            w.resize(rows=max(need, 2), cols=len(hdr))
        w.batch_clear([f"A2:{_col(len(hdr))}{max(w.row_count, 2)}"])
        w.update([hdr], "A1")
        for i in range(0, len(data), self.CHUNK):
            w.update(data[i:i + self.CHUNK], f"A{i + 2}", value_input_option="RAW")
        if w.row_count > need:
            w.resize(rows=max(need, 2))

    def append(self, tab, rows):
        if not rows:
            return
        w = self.ws(tab)
        hdr = SCHEMA[tab]
        data = [[_cell(r.get(h)) for h in hdr] for r in rows]
        for i in range(0, len(data), self.CHUNK):
            w.append_rows(data[i:i + self.CHUNK], value_input_option="RAW", insert_data_option="INSERT_ROWS")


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

    def __init__(self, store):
        self.store = store
        self.d = {r["key"]: r["value"] for r in store.read("meta")}

    def get(self, k, default=None):
        v = self.d.get(k)
        return json.loads(v) if v else default

    def set(self, k, v):
        self.d[k] = json.dumps(v, ensure_ascii=False)

    def save(self):
        self.store.replace("meta", [{"key": k, "value": v} for k, v in sorted(self.d.items())])
