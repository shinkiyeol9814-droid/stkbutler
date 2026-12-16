"""
화면용 종목 묶음 만들기 — 원본 탭들을 종목별 JSON 하나로 합쳐 company 탭(code, updated, json)에 쓴다.
웹앱(Apps Script)은 종목 하나를 열 때 이 행 하나만 읽으면 된다(원본 탭 수십만 행을 거르지 않게).

금액 단위: 억원. 표는 {"k": [열 이름...], "d": [[...], ...]} 꼴(키를 반복하지 않아 작다).
"""
import json
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from stkler import screen
from stkler.signals import signals

KST = timezone(timedelta(hours=9))
EOK = 1e8
MAX_CELL = 49000          # 구글시트 셀 하나 50,000자 한도


def f(v):
    if v in (None, ""):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def eok(v):
    x = f(v)
    return None if x is None else round(x / EOK, 1)


def r2(v):
    x = f(v)
    return None if x is None else round(x, 2)


def group(rows):
    g = defaultdict(list)
    for r in rows:
        g[r["code"]].append(r)
    return g


def table(keys, rows):
    return {"k": keys, "d": [[r.get(k) for k in keys] for r in rows]}


# ---------------------------------------------------------------- 분기 (DART 주요계정)
Q_FLOW = ["revenue", "op", "np"]
Q_STOCK = ["assets", "liabilities", "equity", "cur_assets", "cur_liab", "retained"]


def quarters(rows):
    """보고서별 값 → 분기 단독 값. 4분기 = 연간 − 3분기 누적."""
    by = {(int(r["year"]), int(r["q"])): r for r in rows}
    out = []
    for (y, q) in sorted(by):
        r = by[(y, q)]
        o = {"p": f"{y}{q * 3:02d}"}
        for k in Q_FLOW:
            if q < 4:
                o[k] = eok(r.get(k))
            else:
                annual = f(r.get(k))
                cum3 = f((by.get((y, 3)) or {}).get(k + "_cum"))
                if cum3 is None:
                    parts = [f((by.get((y, i)) or {}).get(k)) for i in (1, 2, 3)]
                    cum3 = sum(parts) if None not in parts else None
                o[k] = None if annual is None or cum3 is None else round((annual - cum3) / EOK, 1)
        for k in Q_STOCK:
            o[k] = eok(r.get(k))
        out.append(o)
    return out


# ---------------------------------------------------------------- 연간 (전체 재무제표 + 주요계정 + 배당)
Y_KEYS = ["revenue", "cogs", "sga", "op", "np", "np_ctrl", "assets", "liabilities", "equity", "equity_ctrl",
          "cash", "cfo", "cfi", "cff", "capex", "div_paid", "buyback",
          "gp", "fin_inc", "fin_cost", "pretax", "tax", "cur_assets", "st_fin", "recv", "inv", "ncur_assets", "ppe",
          "intang", "cur_liab", "ncur_liab", "borrow_st", "borrow_cl", "bonds", "borrow_lt", "retained", "dep",
          "amort", "capex_int", "equity_inc", "oth_inc", "oth_cost", "inv_prop", "assoc", "goodwill", "payable"]


def years(full, main_q, divs):
    by = {}
    for r in main_q:                                   # 사업보고서 주요계정 (fallback)
        if str(r.get("q")) == "4":
            by[int(r["year"])] = {k: eok(r.get(k)) for k in Q_FLOW + Q_STOCK}
    for r in full:                                     # 전체 재무제표 (우선)
        d = by.setdefault(int(r["year"]), {})
        for k in Y_KEYS:
            v = eok(r.get(k))
            if v is not None:
                d[k] = v
    for r in divs:
        d = by.setdefault(int(r["year"]), {})
        d["dps"] = f(r.get("dps"))
        d["payout"] = r2(r.get("payout"))
        d["dyield"] = r2(r.get("yield"))
        d["div_total"] = None if f(r.get("total")) is None else round(f(r["total"]) / 100, 1)  # 백만원→억원
    return [{"y": y, **by[y]} for y in sorted(by)]


# ---------------------------------------------------------------- 수출(관세청)
X_MONTHS = 96       # 종목 묶음에 넣는 최근 개월 수(셀 한도)
X_ITEMS = 8


def export_index(ex_rows, mkt_rows):
    """export 탭 → {hs: {ym: (달러, kg)}}, 월평균 원/달러 {ym: 값}"""
    by = {}
    for r in ex_rows:
        by.setdefault(str(r["hs"]), {})[str(r["ym"])] = (f(r.get("usd")) or 0, f(r.get("kg")) or 0)
    fx = {}
    for r in mkt_rows:
        v = f(r.get("usdkrw"))
        if v:
            fx.setdefault(str(r["date"]).replace("-", "")[:6], []).append(v)
    return by, {m: sum(v) / len(v) for m, v in fx.items()}


def export_for(name, ex, fx):
    """종목명이 관련 종목에 든 품목들의 월별 수출. {m:[YYYYMM], fx:[원/달러], it:[[품목, 테마, 백만달러[], 톤[], [HS코드…]]]}"""
    from stkler.trade import items
    mine = [(th, nm, hs) for th, nm, hs, who in items() if name and name in who]
    if not mine or not ex:
        return None
    months = sorted({m for h in {x for _, _, hs in mine for x in hs} for m in ex.get(h, {})})[-X_MONTHS:]
    if not months:
        return None
    its = []
    for th, nm, hs in mine:
        usd = [sum(ex.get(h, {}).get(m, (0, 0))[0] for h in hs) for m in months]
        kg = [sum(ex.get(h, {}).get(m, (0, 0))[1] for h in hs) for m in months]
        if any(usd):
            its.append([nm, th, [round(v / 1e6, 2) for v in usd], [round(v / 1e3, 1) for v in kg], list(hs)])
    its.sort(key=lambda r: -sum(r[2][-12:]))
    if not its:
        return None
    last = None
    fxs = []
    for m in months:                                   # 환율이 빈 달은 앞 달 값으로
        last = fx.get(m, last)
        fxs.append(round(last, 1) if last else None)
    return {"m": months, "fx": fxs, "it": its[:X_ITEMS]}


# ---------------------------------------------------------------- 묶기
OY_KEYS = ["exec_n", "exec_total", "exec_avg", "ts_begin", "ts_acq", "ts_disp", "ts_burn", "ts_end",
           "mr_holders", "mr_holders_rate", "mr_shares_rate"]


def build_one(code, uni, snap, info, fin, dq, dy, dv, px, ch, emp=(), xp=None, shy=(), hold=(), oy=(), tg=()):
    num = lambda d, ks: {k: f(d.get(k)) for k in ks}
    obj = {
        "v": 1, "code": code, "name": uni.get("name"), "market": uni.get("market"),
        "updated": datetime.now(KST).strftime("%Y-%m-%d %H:%M"),
        "snap": num(snap, ["price", "chg", "mktcap", "per", "pbr", "eps", "bps", "fper", "feps", "div_yield",
                           "dps", "foreign_rate", "high52", "low52", "target_price", "recomm"]),
        "info": {k: info.get(k) for k in ["corp_name", "ceo", "est_dt", "homepage", "address", "induty_code",
                                          "acc_mt", "description"] if info.get(k)},
        "shares": num(info, ["issued", "treasury", "float"]),
        "Q": table(["p"] + Q_FLOW + Q_STOCK, quarters(dq)),
        "Y": table(["y"] + Y_KEYS + ["dps", "payout", "dyield", "div_total"], years(dy, dq, dv)),
        "N": table(["freq", "period", "est", "revenue", "op", "np", "np_ctrl", "opm", "npm", "roe", "debt_ratio",
                    "eps", "per", "bps", "pbr", "dps"],
                   [{**r, **{k: f(r.get(k)) for k in r if k not in ("code", "freq", "period", "est")},
                     "est": r.get("est") == "Y"} for r in fin]),
        # [월, 종가, 외국인 지분율, 거래량] — 거래량은 2026-12-14 끝에 붙였다(앞 열 순서를 바꾸지 말 것)
        "P": [[r["ym"], f(r["close"]), f(r.get("foreign_rate")), f(r.get("volume"))] for r in sorted(px, key=lambda r: r["ym"])],
        "CH": [[r["date"], r["period"], f(r.get("op")), f(r.get("eps")), f(r.get("target_price")), f(r.get("revenue"))]
               for r in ch],                             # 끝 열(매출)은 2026-12-14 추가 — 앞 열 순서를 바꾸지 말 것
        "E": [[int(r["year"]), f(r.get("emp")), f(r.get("emp_f")),
               None if f(r.get("salary_avg")) is None else round(f(r["salary_avg"]) / 1e4), f(r.get("execs"))]   # 평균급여 만원
              for r in sorted(emp, key=lambda r: str(r["year"]))],      # 직원·임원 (DART 사업보고서)
        # 연도별 [연도, 발행주식수, 자기주식수, 유통주식수, 최대주주+특수관계인 지분율%] (DART 사업보고서)
        "SH": [[int(float(r["year"])), f(r.get("issued")), f(r.get("treasury")), f(r.get("float")), f(r.get("major_ratio"))]
               for r in sorted(shy, key=lambda r: int(float(r["year"])))],
    }
    if oy:                                              # 연도별 임원 보수(원)·자기주식 변동(주)·소액주주 (DART 사업보고서)
        obj["OY"] = table(["y"] + OY_KEYS, [{"y": int(float(r["year"])), **{k: f(r.get(k)) for k in OY_KEYS}}
                                            for r in sorted(oy, key=lambda r: int(float(r["year"])))])
    if tg:                                              # 증권사별 목표주가 [날짜, 증권사, 의견, 목표가, 작성일 주가] (최근 1년)
        obj["TG"] = [[str(r["date"]), r.get("broker") or "", r.get("opinion") or "", f(r.get("goal")), f(r.get("price"))]
                     for r in sorted(tg, key=lambda r: str(r["date"]))][-80:]
    if hold:                                            # 최대주주·특수관계인 목록(최신 해)
        obj["HD"] = {"y": int(float(hold[0]["year"])),
                     "d": [[r["name"], r.get("relate") or "", f(r.get("shares")), f(r.get("ratio"))] for r in hold]}
    if xp:
        obj["X"] = xp                                   # 관련 품목 수출(관세청, 국가 전체)
    s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    if len(s) > MAX_CELL:                               # 넘치면 설명·컨센서스 이력부터 줄인다
        obj["info"].pop("description", None)
        obj["CH"] = obj["CH"][-24:]
        s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    while len(s) > MAX_CELL and obj.get("X"):           # 그래도 넘치면 수출 품목을 줄인다
        obj["X"]["it"].pop()
        if not obj["X"]["it"]:
            obj.pop("X")
        s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    return obj, s


def build_all(st, codes=None, cache=None, fresh=()):
    """codes가 있으면 그 종목만 만들어 company·screen의 해당 줄만 바꾼다.
    cache(dict)를 주면 fresh에 없는 탭은 한 번 읽은 것을 다시 쓴다 — 배치 도중 여러 번 부를 때 시트 읽기를 줄인다."""
    def read(t):
        if cache is None or t in fresh:
            return st.read(t)
        if t not in cache:
            cache[t] = st.read(t)
        return cache[t]

    uni = {r["code"]: r for r in read("universe")}
    snap = {r["code"]: r for r in read("snapshot")}
    info = {r["code"]: r for r in read("company_info")}
    fin, dq, dy, dv, px, ch, emp, shy, hold, oy = (group(read(t)) for t in
                                                  ("naver_fin", "dart_q", "dart_y", "dividend", "price_m", "consensus_hist",
                                                   "employee", "shares_y", "holder", "own_y"))
    tg = group([{**r, "code": str(r.get("code") or "").zfill(6)} for r in read("target")])
    sector = {r["code"]: r["sector"] for r in read("industry")}
    ex, fx = export_index(read("export"), read("market"))
    targets = [c for c in uni if not codes or c in codes]
    rows, srows, sig = [], [], []
    today = datetime.now(KST).strftime("%Y-%m-%d")
    for c in targets:
        obj, js = build_one(c, uni[c], snap.get(c, {}), info.get(c, {}), fin.get(c, []), dq.get(c, []),
                            dy.get(c, []), dv.get(c, []), px.get(c, []), ch.get(c, []), emp.get(c, []),
                            export_for(uni[c].get("name"), ex, fx), shy.get(c, []), hold.get(c, []), oy.get(c, []),
                            tg.get(c, []))
        rows.append({"code": c, "updated": datetime.now(KST).strftime("%Y-%m-%d"), "json": js})
        try:
            sr = screen.row(obj, [{k: f(v) if k != "code" else v for k, v in r.items()} for r in emp.get(c, [])])
            sr["sector"] = sector.get(c)
            srows.append(sr)
            sig += [{"date": today, "code": c, "name": obj.get("name"), **x} for x in signals(obj, sr)]
        except Exception as e:                           # 지표 한 종목이 깨져도 나머지는 만든다
            print(f"screen {c}: {e!r}")
    if codes:                                            # 일부 종목만: 그 줄만 바꾸고 나머지는 그대로 둔다
        st.upsert("company", rows)
        st.upsert("screen", srows)
        return len(targets)
    st.replace("company", rows)
    st.replace("screen", srows)
    st.replace("signal", sig)
    return len(targets)
