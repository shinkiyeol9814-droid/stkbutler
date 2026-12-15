"""
네이버 금융 공개 엔드포인트 (m.stock.naver.com / api.stock.naver.com).

- 종목 목록(시총순)         : universe()
- 종목 요약(시세·지표·컨센서스): integration(code)
- 요약 재무(연간 3~4년 + 추정, 분기 5개 + 추정): finance(code, "annual"|"quarter")
- 월봉(약 10년)              : monthly_candles(code, start_yyyymmdd)

10년치 재무는 네이버가 주지 않으므로 DART(stkler/dart.py)에서 받는다.
네이버에서는 '시세·컨센서스·추정치'처럼 DART에 없는 것만 가져온다.
"""
import time
from concurrent.futures import ThreadPoolExecutor

import requests

H = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
_S = requests.Session()
_S.headers.update(H)


def _get(url, timeout=10, tries=3):
    last = None
    for i in range(tries):
        try:
            r = _S.get(url, timeout=timeout)
            if r.status_code == 200:
                return r.json()
            last = RuntimeError(f"HTTP {r.status_code} {url}")
        except Exception as e:  # 일시적 끊김은 잠깐 쉬고 다시
            last = e
        time.sleep(0.6 * (i + 1))
    raise last


def num(s, default=None):
    """'1,234', '5.89배', '3.24%', '45,460원', '-' → float | default"""
    if s is None:
        return default
    t = str(s).replace(",", "").replace("배", "").replace("%", "").replace("원", "").strip()
    if t in ("", "-", "N/A"):
        return default
    try:
        return float(t)
    except ValueError:
        return default


def pmap(fn, items, workers=8):
    """실패한 항목은 None으로 두고 계속 간다 (한 종목 때문에 배치 전체가 멈추지 않게)."""
    def safe(x):
        try:
            return fn(x)
        except Exception as e:
            print(f"  ! {x}: {e}")
            return None
    with ThreadPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(safe, items))


# ---------------------------------------------------------------- 종목 목록
def _market_pages(market):
    url = "https://m.stock.naver.com/api/stocks/marketValue/{m}?page={p}&pageSize=100"
    first = _get(url.format(m=market, p=1))
    total = int(first.get("totalCount") or 0)
    rest = pmap(lambda p: _get(url.format(m=market, p=p)), range(2, (total + 99) // 100 + 1), workers=6)
    return [first] + [r for r in rest if r]


def universe():
    """[{code, name, market, price, chg, mktcap}] — 보통주·우선주 (ETF/ETN 제외).
    시총순 페이지를 받는 사이 순위가 바뀌면 경계 종목이 빠질 수 있어 두 번 받아 합친다."""
    out = {}
    for _ in range(2):
        for market in ("KOSPI", "KOSDAQ"):
            for page in _market_pages(market):
                for s in page.get("stocks", []):
                    if s.get("stockEndType") != "stock":
                        continue
                    out[s["itemCode"]] = {
                        "code": s["itemCode"],
                        "name": s.get("stockName", ""),
                        "market": market,
                        "price": num(s.get("closePriceRaw")),
                        "chg": num(s.get("fluctuationsRatio")),
                        "mktcap": num(s.get("marketValueRaw")),
                    }
    return sorted(out.values(), key=lambda r: -(r["mktcap"] or 0))


# ---------------------------------------------------------------- 종목 요약
_TOTAL_KEYS = {
    "per": "per", "eps": "eps", "cnsPer": "fper", "cnsEps": "feps",
    "pbr": "pbr", "bps": "bps", "dividendYieldRatio": "div_yield", "dividend": "dps",
    "foreignRate": "foreign_rate", "highPriceOf52Weeks": "high52", "lowPriceOf52Weeks": "low52",
    "lastClosePrice": "prev_close",
}


def integration(code):
    """시세 지표 + 컨센서스(목표주가·투자의견) + 업종 코드."""
    j = _get(f"https://m.stock.naver.com/api/stock/{code}/integration")
    row = {"code": code, "name": j.get("stockName", ""), "industry_code": j.get("industryCode") or ""}
    for t in j.get("totalInfos", []):
        k = _TOTAL_KEYS.get(t.get("code"))
        if k:
            row[k] = num(t.get("value"))
    c = j.get("consensusInfo") or {}
    row["target_price"] = num(c.get("priceTargetMean"))
    row["recomm"] = num(c.get("recommMean"))      # 1(매도)~5(강력매수)
    row["consensus_date"] = c.get("createDate") or ""
    row["description"] = (j.get("description") or "").strip()
    return row


# ---------------------------------------------------------------- 요약 재무
FIN_ROWS = {  # 네이버 행 이름 → 키
    "매출액": "revenue", "영업이익": "op", "당기순이익": "np", "지배주주순이익": "np_ctrl",
    "영업이익률": "opm", "순이익률": "npm", "ROE": "roe", "부채비율": "debt_ratio",
    "당좌비율": "quick_ratio", "유보율": "reserve_ratio", "EPS": "eps", "PER": "per",
    "BPS": "bps", "PBR": "pbr", "주당배당금": "dps",
}


def finance(code, period="annual"):
    """[{period:'YYYYMM', est:bool, revenue, op, ...}] — 금액 단위는 억원(네이버 원본 그대로)."""
    j = _get(f"https://m.stock.naver.com/api/stock/{code}/finance/{period}")
    info = j.get("financeInfo") or {}
    cols = info.get("trTitleList") or []
    rows = {c["key"]: {"period": c["key"], "est": c.get("isConsensus") == "Y"} for c in cols}
    for r in info.get("rowList") or []:
        k = FIN_ROWS.get(r.get("title"))
        if not k:
            continue
        for key, cell in (r.get("columns") or {}).items():
            if key in rows:
                rows[key][k] = num((cell or {}).get("value"))
    return [rows[c["key"]] for c in cols]


# ---------------------------------------------------------------- 컨센서스 3개년 (네이버 종목분석 = WiseReport)
WISE = "https://comp.wisereport.co.kr/company"
WISE_KEYS = {"SALES": "revenue", "OP": "op", "NP": "np_ctrl", "EPS": "eps", "BPS": "bps", "PER": "per",
             "PBR": "pbr", "ROE": "roe"}


def consensus(code, frq=0):
    """연간 추정치(올해~+2년) [{period:'YYYYMM', est:True, revenue, op, np_ctrl, eps, ...}] — 억원.
    네이버 모바일 API는 추정을 올해 한 해만 준다. 네이버 '종목분석' 화면이 쓰는 이 주소(encparam 불필요)는
    3개년을 준다 — 사용자의 Stockapp 가치평가가 쓰던 곳(2026-12-12). 커버리지가 없는 종목은 빈 목록."""
    # frq=1이면 분기 — 실적 4분기 + 추정 3분기(2026-12-14 확인)
    url = (f"{WISE}/ajax/c1050001_data.aspx?flag=2&cmp_cd={code}&finGubun=MAIN&frq={frq}"
           f"&sDT={time.strftime('%Y%m%d')}&chartType=svg")
    for i in range(3):                                   # 한 번 끊기면 그날 추정치가 통째로 빠진다(2026-12-15 000660)
        try:
            r = _S.get(url, timeout=10, headers={**H, "Referer": f"{WISE}/c1050001.aspx?cmp_cd={code}"})
            break
        except requests.RequestException:
            if i == 2:
                raise
            time.sleep(2 * (i + 1))
    if r.status_code != 200:
        raise RuntimeError(f"HTTP {r.status_code} wisereport {code}")
    out = []
    for row in (r.json() or {}).get("JsonData") or []:
        ym = str(row.get("YYMM") or "")
        if "(E)" not in ym:
            continue
        o = {"period": ym[:7].replace(".", ""), "est": True}
        for k, v in WISE_KEYS.items():
            o[v] = num(row.get(k))
        if o["revenue"] is None and o["op"] is None and o["np_ctrl"] is None:
            continue                                     # 커버리지 없는 해는 빈 줄로 온다
        o["np"] = o["np_ctrl"]
        out.append(o)
    return out


# ---------------------------------------------------------------- 월봉
def monthly_candles(code, start="20150101", end="20991231"):
    """[{ym:'YYYYMM', close, high, low, volume, foreign_rate}] — 월 첫 거래일 기준 행."""
    rows = _get(f"https://api.stock.naver.com/chart/domestic/item/{code}/month"
                f"?startDateTime={start}0000&endDateTime={end}2359", timeout=20)
    return [{
        "ym": r["localDate"][:6], "close": r.get("closePrice"), "high": r.get("highPrice"),
        "low": r.get("lowPrice"), "volume": r.get("accumulatedTradingVolume"),
        "foreign_rate": r.get("foreignRetentionRate"),
    } for r in rows if r.get("closePrice")]


# ---------------------------------------------------------------- 종목별 투자자 순매수 (일별)
def investor_trend(code, days=120):
    """[[YYYYMMDD, 외국인, 기관, 개인(주), 종가, 외국인 보유율%]] 오래된 순 — 한 번에 60일, bizdate로 앞 페이지."""
    out, cur = [], ""
    while len(out) < days:
        j = _get(f"https://m.stock.naver.com/api/stock/{code}/trend?pageSize=60" + (f"&bizdate={cur}" if cur else ""))
        if not j:
            break
        for r in j:
            out.append([r.get("bizdate"), num(r.get("foreignerPureBuyQuant"), 0), num(r.get("organPureBuyQuant"), 0),
                        num(r.get("individualPureBuyQuant"), 0), num(r.get("closePrice")), num(r.get("foreignerHoldRatio"))])
        if len(j) < 60:
            break
        cur = j[-1].get("bizdate")          # 이 날짜 이전(포함 여부는 응답에 따라 — 아래에서 중복 제거)
    seen, rows = set(), []
    for r in out:
        if r[0] and r[0] not in seen:
            seen.add(r[0])
            rows.append(r)
    return sorted(rows)[-days:]


def research_detail(rid):
    """리포트 한 건 → {opinion, goal, price} (목표가·작성일 주가, 원). 없으면 빈 값."""
    j = _get(f"https://m.stock.naver.com/api/research/company/{rid}") or {}
    c = j.get("researchContent") or {}
    return {"opinion": (c.get("opinion") or "").strip(), "goal": num(c.get("goalPrice")), "price": num(c.get("priceAtWriteDate"))}
