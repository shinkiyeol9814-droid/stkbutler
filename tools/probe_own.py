"""새 DART 수집(임원 보수·자기주식·소액주주·5% 대량보유·임원 소유보고·자사주 결정·공급계약, 재무 fv3 계정) 시험.
시트에 쓰지 않는다. 결과는 probe_biz/own_{코드}.json · own_y_{코드}.json (화면 확인용으로 docs/local에 복사)."""
import json
import os
import sys
import time
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stkler import biz, dart  # noqa: E402
import batch  # noqa: E402

out = Path("probe_biz")
out.mkdir(exist_ok=True)
codes = [c.strip() for c in (sys.argv[1] if len(sys.argv) > 1 else "005930").split(",") if c.strip()]
cc = dart.corp_codes()
fy = batch._latest_fy()
t_end, t_bgn = date.today().strftime("%Y%m%d"), (date.today() - timedelta(days=3 * 365)).strftime("%Y%m%d")


def raw_keys(path, **kw):
    rows = dart._get(path, **kw)
    if isinstance(rows, list) and rows:
        print(f"    {path} 첫 행: {json.dumps(rows[0], ensure_ascii=False)[:600]}")
    else:
        print(f"    {path}: 없음")


for code in codes:
    c = cc.get(code)
    if not c:
        print(code, "고유번호 없음")
        continue
    if os.environ.get("DUMP_ACCT"):                 # 계정 ID 찾기용 — 이것만 하고 다음 종목
        import re
        kw = re.compile(os.environ["DUMP_ACCT"])
        for r in dart._get("fnlttSinglAcntAll.json", corp_code=c, bsns_year=str(fy), reprt_code="11011", fs_div="CFS") or []:
            if kw.search(r.get("account_nm", "")):
                print(f"  ACCT {code} {r.get('sj_div')} {r.get('account_id')} | {r.get('account_nm')} | {r.get('thstrm_amount')}")
        continue
    t0, n0 = time.time(), dart.CALLS
    print(f"== {code}")
    years = []
    for y in range(fy, fy - 3, -1):
        d = {"year": y}
        d.update(dart.exec_pay(c, y))
        d.update(dart.treasury_moves(c, y))
        d.update(dart.minority(c, y))
        print("  연도", d)
        years.append(d)
    mj, el = dart.major_holders(c), dart.insiders(c)
    td = dart.treasury_decisions(c, t_bgn, t_end)
    print(f"  5% 대량보유 {len(mj)}건 최근 {mj[-3:]}")
    print(f"  임원 소유보고 {len(el)}건 최근 {el[-3:]}")
    print(f"  자사주 결정 {len(td)}건 {td[-4:]}")
    if os.environ.get("RAW"):
        for p in ("tsstkAqDecsn.json", "tsstkDpDecsn.json", "tsstkAqTrctrCnsDecsn.json"):
            raw_keys(p, corp_code=c, bgn_de=t_bgn, end_de=t_end)
        for p in ("hmvAuditAllSttus.json", "tesstkAcqsDspsSttus.json", "mrhlSttus.json"):
            raw_keys(p, corp_code=c, bsns_year=str(fy), reprt_code="11011")
    rows = dart._get("list.json", corp_code=c, bgn_de=t_bgn, end_de=t_end, pblntf_ty="I", page_count="100")
    lst = [{"rcept_no": x["rcept_no"], "date": x.get("rcept_dt", ""), "title": x.get("report_nm", "")}
           for x in (rows if isinstance(rows, list) else []) if biz.is_contract(x.get("report_nm"))]
    print(f"  공급계약 공시 {len(lst)}건 (거래소공시 {len(rows) if isinstance(rows, list) else 0}건 중)")
    ct = batch._contracts(sorted(lst, key=lambda x: x["rcept_no"])[-5:])
    for x in ct:
        print("   ", x)
    if lst and not ct:
        txt = biz.document(lst[-1]["rcept_no"]) or ""
        for tm in list(biz._TABLE.finditer(txt))[:3]:
            for row in biz.grid(tm.group(0))[:25]:
                print("     |", " | ".join(row)[:160])
    full = dart.full_annual(c, fy)
    print("  재무 fv3:", {y: {k: v for k, v in d.items() if k in ("equity_inc", "oth_inc", "oth_cost", "inv_prop", "assoc", "goodwill", "payable", "ppe", "intang")}
                         for y, d in full.items()})
    obj = {"code": code, "mj": mj[-60:], "el": el[-200:], "td": td, "ct": ct}
    (out / f"own_{code}.json").write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
    (out / f"own_y_{code}.json").write_text(json.dumps(years, ensure_ascii=False), encoding="utf-8")
    print(f"  {time.time() - t0:.0f}초 · DART {dart.CALLS - n0}회")
