"""
스크리너 지표 표 — 종목 하나에 한 행. 화면은 screen 탭을 통째로 한 번 읽어 브라우저에서 거른다.

입력은 build.py가 만든 종목 묶음(obj)과 직원 표. 금액은 억원, 비율은 %, 배수는 배.
키 이름은 docs/app.js의 SCREEN_METRICS와 같아야 한다.

TTM = 최근 4개 분기 합(DART 분기 단독 값). DART가 없는 종목은 네이버 연간 요약으로 대신한다.
"""

COLS = [
    # 기본
    "code", "name", "market", "sector", "mktcap", "price", "chg",
    # 재무 (억원)
    "rev", "gp", "op", "np", "assets", "equity", "liab", "cfo", "capex", "fcf", "netcash",
    # 펀더멘탈 (%)
    "roe", "roa", "gpa", "gpm", "opm", "npm", "cogs_r", "sga_r",
    "rev_g", "gp_g", "op_g", "np_g", "eq_g", "debt_r", "cur_r", "capex_r",
    # 밸류에이션 (배)
    "per", "pbr", "psr", "por", "pfcfr", "peg", "fper", "netcash_r",
    # 주주환원
    "dps", "dyield", "payout", "dps_g", "div_years", "treasury_r", "buyback",
    # 주식
    "ret_1m", "ret_3m", "ret_6m", "ret_1y", "ret_3y", "hi52_gap", "lo52_gap", "foreign_rate", "float_r",
    # 컨센서스
    "target", "upside", "recomm", "feps_g",
    # 사업 (직원)
    "emp", "emp_f_r", "emp_g", "salary_avg", "rev_per_emp", "op_per_emp", "execs",
]


def _t(tbl):
    """{"k":[..], "d":[[..]]} → [dict]."""
    return [dict(zip(tbl["k"], row)) for row in tbl.get("d", [])]


def _div(a, b, mul=1.0, nd=2):
    if a is None or b in (None, 0):
        return None
    return round(a / b * mul, nd)


def _growth(a, b):
    if a is None or b is None or b <= 0:
        return None
    return round((a / b - 1) * 100, 1)


def _sum(rows, k):
    vs = [r.get(k) for r in rows]
    return None if not vs or any(v is None for v in vs) else round(sum(vs), 1)


def _back(ttm, a1, a0):
    """TTM과 같은 성장률이 되도록 전년 값을 역산 — 네이버 연간 증가율을 TTM 비교에 쓴다."""
    if ttm is None or not a1 or a0 is None:
        return None
    return ttm * a0 / a1


def row(obj, emp_rows):
    s = obj.get("snap") or {}
    price, mktcap_won = s.get("price"), s.get("mktcap")
    mc = None if mktcap_won is None else round(mktcap_won / 1e8, 1)     # 억원
    Q = [q for q in _t(obj["Q"]) if q.get("revenue") is not None or q.get("op") is not None]
    Y = _t(obj["Y"])
    NA = [n for n in _t(obj["N"]) if n.get("freq") == "Y" and not n.get("est")]
    NQ = [n for n in _t(obj["N"]) if n.get("freq") == "Q" and not n.get("est")]

    # ---- 손익 TTM (DART 분기 → 없으면 네이버 최근 연간)
    last4, prev4 = Q[-4:], Q[-8:-4]
    if len(last4) == 4:
        rev, op, np_ = _sum(last4, "revenue"), _sum(last4, "op"), _sum(last4, "np")
        rev0, op0, np0 = (_sum(prev4, k) for k in ("revenue", "op", "np")) if len(prev4) == 4 else (None,) * 3
    elif len(NQ) >= 4:                                   # 네이버 최근 4개 분기 + 성장률은 연간 비교
        rev, op, np_ = (_sum(NQ[-4:], k) for k in ("revenue", "op", "np"))
        a1, a0 = (NA[-1] if NA else {}), (NA[-2] if len(NA) > 1 else {})
        rev0, op0, np0 = (_back(x, a1.get(k), a0.get(k)) for x, k in ((rev, "revenue"), (op, "op"), (np_, "np")))
    elif NA:
        rev, op, np_ = NA[-1].get("revenue"), NA[-1].get("op"), NA[-1].get("np")
        p = NA[-2] if len(NA) > 1 else {}
        rev0, op0, np0 = p.get("revenue"), p.get("op"), p.get("np")
    else:
        rev = op = np_ = rev0 = op0 = np0 = None

    # ---- 재무상태 (최근 분기말 → 없으면 최근 연간)
    bq = Q[-1] if Q else {}
    yl = Y[-1] if Y else {}
    yp = Y[-2] if len(Y) > 1 else {}
    assets = bq.get("assets") if bq.get("assets") is not None else yl.get("assets")
    equity = bq.get("equity") if bq.get("equity") is not None else yl.get("equity")
    liab = bq.get("liabilities") if bq.get("liabilities") is not None else yl.get("liabilities")
    eq_prev = Q[-5].get("equity") if len(Q) >= 5 else yp.get("equity")

    # ---- 연간 (원가·현금흐름·배당)
    ycf = next((y for y in reversed(Y) if y.get("cfo") is not None), {})
    yrev = next((y for y in reversed(Y) if y.get("revenue") is not None and y.get("cogs") is not None), {})
    gp = None if yrev.get("cogs") is None else round(yrev["revenue"] - yrev["cogs"], 1)
    yrev_p = next((y for y in Y if y["y"] == yrev.get("y", 0) - 1), {})
    gp0 = None if yrev_p.get("cogs") is None or yrev_p.get("revenue") is None else yrev_p["revenue"] - yrev_p["cogs"]
    cfo, capex = ycf.get("cfo"), ycf.get("capex")
    fcf = None if cfo is None else round(cfo - abs(capex or 0), 1)
    cash = ycf.get("cash")
    netcash = None if cash is None or liab is None else round(cash - liab, 1)

    dy = [y for y in Y if y.get("dps")]
    dps_last = dy[-1]["dps"] if dy else None
    dps_prev = dy[-2]["dps"] if len(dy) > 1 else None
    streak = 0
    for y in reversed(Y):
        if y.get("dps"):
            streak += 1
        elif streak:
            break

    sh = obj.get("shares") or {}
    issued = sh.get("issued")

    # ---- 주가 수익률 (월말 종가 기준)
    P = [p for p in obj.get("P", []) if p[1]]

    def ret(m):
        return _growth(price, P[-m][1]) if price and len(P) >= m else None

    hi, lo = s.get("high52"), s.get("low52")
    eps = s.get("eps")
    np_g = _growth(np_, np0)
    per = s.get("per") or (_div(mc, np_) if np_ and np_ > 0 else None)

    # ---- 직원 (최근 두 해)
    er = sorted(emp_rows, key=lambda r: int(r["year"]))
    e1 = er[-1] if er else {}
    e0 = er[-2] if len(er) > 1 else {}
    emp = e1.get("emp")

    out = {
        "code": obj["code"], "name": obj.get("name"), "market": obj.get("market"),
        "mktcap": mc, "price": price, "chg": s.get("chg"),
        "rev": rev, "gp": gp, "op": op, "np": np_, "assets": assets, "equity": equity, "liab": liab,
        "cfo": cfo, "capex": None if capex is None else abs(capex), "fcf": fcf, "netcash": netcash,
        "roe": _div(np_, equity, 100, 1) if equity else (NA[-1].get("roe") if NA else None), "roa": _div(np_, assets, 100, 1), "gpa": _div(gp, assets, 100, 1),
        "gpm": _div(gp, yrev.get("revenue"), 100, 1), "opm": _div(op, rev, 100, 1), "npm": _div(np_, rev, 100, 1),
        "cogs_r": _div(yrev.get("cogs"), yrev.get("revenue"), 100, 1),
        "sga_r": _div(yrev.get("sga"), yrev.get("revenue"), 100, 1),
        "rev_g": _growth(rev, rev0), "gp_g": _growth(gp, gp0), "op_g": _growth(op, op0), "np_g": np_g,
        "eq_g": _growth(equity, eq_prev), "debt_r": _div(liab, equity, 100, 1) if equity else (NA[-1].get("debt_ratio") if NA else None),
        "cur_r": _div(bq.get("cur_assets"), bq.get("cur_liab"), 100, 1),
        "capex_r": _div(abs(capex) if capex is not None else None, ycf.get("revenue"), 100, 1),
        "per": per, "pbr": s.get("pbr") or _div(mc, equity),
        "psr": _div(mc, rev) if rev and rev > 0 else None, "por": _div(mc, op) if op and op > 0 else None,
        "pfcfr": _div(mc, fcf) if fcf and fcf > 0 else None,
        "peg": _div(per, np_g) if per and np_g and np_g > 0 else None,
        "fper": s.get("fper"), "netcash_r": _div(netcash, mc, 100, 1),
        "dps": s.get("dps") or dps_last, "dyield": s.get("div_yield"), "payout": dy[-1].get("payout") if dy else None,
        "dps_g": _growth(dps_last, dps_prev), "div_years": streak or None,
        "treasury_r": _div(sh.get("treasury"), issued, 100, 2),
        "buyback": 1 if (ycf.get("buyback") or 0) > 0 else 0 if ycf else None,
        "ret_1m": ret(1), "ret_3m": ret(3), "ret_6m": ret(6), "ret_1y": ret(12), "ret_3y": ret(36),
        "hi52_gap": _growth(price, hi), "lo52_gap": _growth(price, lo),
        "foreign_rate": s.get("foreign_rate"), "float_r": _div(sh.get("float"), issued, 100, 1),
        "target": s.get("target_price"), "upside": _growth(s.get("target_price"), price),
        "recomm": s.get("recomm"), "feps_g": _growth(s.get("feps"), eps) if eps and eps > 0 else None,
        "emp": emp, "emp_f_r": _div(e1.get("emp_f"), emp, 100, 1), "emp_g": _growth(emp, e0.get("emp")),
        "salary_avg": None if e1.get("salary_avg") is None else round(e1["salary_avg"] / 1e4),   # 만원
        "rev_per_emp": _div(rev, emp, 1, 2), "op_per_emp": _div(op, emp, 1, 2),                  # 억원/인
        "execs": e1.get("execs"),
    }
    return out
