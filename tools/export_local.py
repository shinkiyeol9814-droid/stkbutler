"""local_db(CSV) → docs/local/*.json — 로그인 없이 화면을 시험할 때 (http://localhost:8000/?local).
docs/local은 .gitignore에 있다(공개 리포에 데이터가 올라가지 않게)."""
import csv
import json
import sys
from pathlib import Path

csv.field_size_limit(sys.maxsize if sys.maxsize < 2**31 else 2**31 - 1)
src, dst = Path("local_db"), Path("docs/local")
dst.mkdir(parents=True, exist_ok=True)
uni = list(csv.DictReader((src / "universe.csv").open(encoding="utf-8")))
json.dump([[u["code"], u["name"], u["market"], round(float(u["mktcap"] or 0) / 1e8)] for u in uni],
          (dst / "universe.json").open("w", encoding="utf-8"), ensure_ascii=False)
n = 0
for r in csv.DictReader((src / "company.csv").open(encoding="utf-8")):
    (dst / f"{r['code']}.json").write_text(r["json"], encoding="utf-8")
    n += 1
scr = src / "screen.csv"
def num(v):
    try:
        return float(v)
    except ValueError:
        return v or None


if scr.exists():                                   # 스크리너: 숫자로 바꿔 [{...}] 로
    rows = [{k: (v if k in ("code", "name", "market") else num(v)) for k, v in r.items()}
            for r in csv.DictReader(scr.open(encoding="utf-8"))]
    json.dump(rows, (dst / "screen.json").open("w", encoding="utf-8"), ensure_ascii=False)
for tab in ("disclosure", "research", "news", "sector", "industry", "market", "econ", "signal"):
    f = src / f"{tab}.csv"
    if f.exists():
        rows = list(csv.DictReader(f.open(encoding="utf-8")))
        json.dump([{k: (num(v) if k not in ("code", "rcept_no", "date", "name", "title", "aid", "oid") else v) for k, v in r.items()}
                   for r in rows], (dst / f"insight_{tab}.json").open("w", encoding="utf-8"), ensure_ascii=False)
for tab, pre in (("flow_s", "flow"), ("own", "own"), ("biz", "biz"), ("fin_q", "fin_q")):   # 종목별 JSON 탭 → local/{pre}_{코드}.json
    f = src / f"{tab}.csv"
    if f.exists():
        for r in csv.DictReader(f.open(encoding="utf-8")):
            (dst / f"{pre}_{r['code']}.json").write_text(r["json"], encoding="utf-8")
# 데이터 점검 화면: 긴 json 열만 뺀 [[머리], [값...], ...]
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from stkler.store import PACKED, SCHEMA  # noqa: E402
for tab in ("universe", "snapshot", "naver_fin", "price_m", "flow_s", "company", "screen", "dart_q", "dart_y", "dividend", "biz", "employee",
            "shares_y", "own_y", "own", "fin_q", "disclosure", "research", "news", "market", "meta"):
    f = src / f"{tab}.csv"
    rows = [[("" if k == "json" else v) for k, v in r.items()] for r in csv.DictReader(f.open(encoding="utf-8"))] if f.exists() else []
    name = f"{tab}_c" if tab in PACKED else tab
    json.dump([SCHEMA[tab], *rows], (dst / f"cols_{name}.json").open("w", encoding="utf-8"), ensure_ascii=False)
print(f"docs/local: universe {len(uni)}, company {n}")
