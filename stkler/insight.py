"""
인사이트 수집 — 공시(DART), 리포트·뉴스·업종·시장지표(네이버). 모두 공개 API.

탭
  disclosure : 최근 30일 상장사 공시 + 분류(실적·주주가치·계약투자·지분이슈·자본구조·투자위험·IR·기타)
  research   : 최근 90일 증권사 리포트(기업·산업)
  news       : 최근 3일 증시 주요 뉴스
  sector     : 네이버 업종 — 1일 등락 + 소속 종목 월말 종가로 계산한 기간 수익률(시총 가중)
  industry   : 종목 → 업종 (스크리너 '업종' 필터에도 쓴다)
  market     : 날짜별 코스피·코스닥·환율·시장 폭 + 시장심리 지수(독자 계산, 0~100)
  econ       : 주요 경제지표 현재값(환율·금리·원자재·해운)
"""
import math
import re
from datetime import datetime, timedelta, timezone

from stkler import naver

KST = timezone(timedelta(hours=9))
M = "https://m.stock.naver.com"


def _today():
    return datetime.now(KST).date()


# ---------------------------------------------------------------- 공시
CATS = [   # (분류, 보고서명에 들어가는 말) — 위에서부터 먼저 맞는 것
    ("투자위험", ["거래정지", "매매거래정지", "관리종목", "상장폐지", "불성실공시", "횡령", "배임", "감사의견", "회생", "파산",
               "부도", "투자주의", "투자경고", "투자위험", "실질심사", "기한의이익상실", "소송", "조회공시", "해산"]),
    ("IR", ["기업설명회", "IR"]),
    ("실적", ["영업(잠정)실적", "잠정실적", "매출액또는손익구조", "손익구조", "분기보고서", "반기보고서", "사업보고서",
            "결산실적", "연결재무제표기준영업"]),
    ("주주가치", ["배당", "자기주식", "자사주", "주식소각", "기업가치제고", "무상증자", "주주환원"]),
    ("자본구조", ["유상증자", "전환사채", "신주인수권", "교환사채", "감자", "차입", "사채권", "주식분할", "주식병합", "증권신고서",
              "투자설명서"]),
    ("계약·투자", ["단일판매", "공급계약", "신규시설투자", "타법인주식", "유형자산", "영업양수", "영업양도", "자산양수", "자산양도",
               "투자판단", "수주"]),
    ("지분·이슈", ["최대주주", "대량보유", "임원ㆍ주요주주", "임원·주요주주", "합병", "분할", "공개매수", "경영권", "주식교환",
               "특정증권등소유"]),
]


def classify(title):
    t = title.replace(" ", "")
    for cat, keys in CATS:
        if any(k.replace(" ", "") in t for k in keys):
            return cat
    return "기타"


def disclosures(dart, since, until):
    """DART 공시 목록 — 코스피(Y)·코스닥(K)만."""
    out = []
    for cls in ("Y", "K"):
        page = 1
        while True:
            j = dart._get("list.json", bgn_de=since.strftime("%Y%m%d"), end_de=until.strftime("%Y%m%d"),
                          corp_cls=cls, page_no=str(page), page_count="100")
            rows = j if isinstance(j, list) else (j.get("list") or [])
            for r in rows:
                rn = r.get("rcept_no", "")
                title = re.sub(r"\s+", " ", r.get("report_nm", "")).strip()
                out.append({"date": r.get("rcept_dt"), "rcept_no": rn, "code": r.get("stock_code", ""),
                            "name": r.get("corp_name", ""), "title": title, "filer": r.get("flr_nm", ""),
                            "market": "KOSPI" if cls == "Y" else "KOSDAQ", "cat": classify(title),
                            "rm": r.get("rm", "")})
            total = (j.get("total_page") if isinstance(j, dict) else None) or (page if len(rows) < 100 else page + 1)
            if page >= int(total) or len(rows) < 100:
                break
            page += 1
    return out


# ---------------------------------------------------------------- 리포트·뉴스
def research(kind, pages=3, start=1):
    rows = []
    for p in range(start, start + pages):
        j = naver._get(f"{M}/api/research/{kind}?page={p}&pageSize=50")
        if not j:
            break
        for r in j:
            rows.append({"date": r.get("writeDate"), "kind": "기업" if kind == "company" else "산업",
                         "id": r.get("researchId"), "code": r.get("itemCode", ""), "name": r.get("itemName", ""),
                         "category": r.get("category", ""), "title": r.get("title", ""),
                         "broker": r.get("brokerName", ""), "reads": naver.num(r.get("readCount"))})
    return rows


def news(pages=3):
    rows = []
    for p in range(1, pages + 1):
        j = naver._get(f"{M}/front-api/news/category?category=mainnews&page={p}&pageSize=20")
        for r in (j or {}).get("result") or []:
            dt = r.get("datetime", "")
            rows.append({"dt": f"{dt[:4]}-{dt[4:6]}-{dt[6:8]} {dt[8:10]}:{dt[10:12]}", "office": r.get("officeName", ""),
                         "oid": r.get("officeId", ""), "aid": r.get("articleId", ""),
                         "title": r.get("titleFull") or r.get("title", ""), "body": (r.get("body") or "")[:200]})
    return rows


# ---------------------------------------------------------------- 업종
def sectors():
    """[(업종 행), (종목→업종 행)]"""
    groups = []
    p = 1
    while True:
        j = naver._get(f"{M}/api/stocks/industry?page={p}&pageSize=100") or {}
        groups += j.get("groups") or []
        if len(groups) >= (j.get("totalCount") or 0) or not j.get("groups"):
            break
        p += 1

    def members(g):
        out, page = [], 1
        while True:
            j = naver._get(f"{M}/api/stocks/industry/{g['no']}?page={page}&pageSize=100") or {}
            st = j.get("stocks") or []
            out += [s["itemCode"] for s in st if s.get("stockEndType") == "stock"]
            if len(st) < 100:
                return out
            page += 1

    mem = naver.pmap(members, groups, workers=6)
    srows, irows = [], []
    for g, ms in zip(groups, mem):
        srows.append({"no": g["no"], "name": g["name"], "count": g.get("totalCount"),
                      "chg": naver.num(g.get("changeRate")), "rise": g.get("riseCount"), "fall": g.get("fallCount")})
        for c in ms or []:
            irows.append({"code": c, "sector_no": g["no"], "sector": g["name"]})
    return srows, irows


def sector_returns(srows, irows, snap, price_m):
    """업종별 시총가중 기간 수익률 — 현재가 vs 월말 종가(1·3·6개월, 연초, 1년)."""
    by_code = {}
    for r in price_m:
        by_code.setdefault(r["code"], []).append((r["ym"], float(r["close"] or 0)))
    for v in by_code.values():
        v.sort()
    t = _today()
    ytd_ym = f"{t.year - 1}12"
    sec = {}
    for r in irows:
        sec.setdefault(r["sector_no"], []).append(r["code"])
    for s in srows:
        acc = {k: [0.0, 0.0] for k in ("r1m", "r3m", "r6m", "ytd", "r1y")}
        cap = 0.0
        for c in sec.get(s["no"], []):
            sn = snap.get(c) or {}
            price, mc = naver.num(sn.get("price")), naver.num(sn.get("mktcap"))
            if not price or not mc:
                continue
            cap += mc
            closes = by_code.get(c) or []
            for k, back in (("r1m", 1), ("r3m", 3), ("r6m", 6), ("r1y", 12)):
                if len(closes) >= back and closes[-back][1]:
                    acc[k][0] += mc * (price / closes[-back][1] - 1)
                    acc[k][1] += mc
            yc = next((cl for ym, cl in closes if ym == ytd_ym), None)
            if yc:
                acc["ytd"][0] += mc * (price / yc - 1)
                acc["ytd"][1] += mc
        s["mktcap"] = round(cap / 1e8)
        for k, (num_, den) in acc.items():
            s[k] = round(num_ / den * 100, 2) if den else None
    return srows


# ---------------------------------------------------------------- 시장지표·시장심리
def index_daily(code, start="20150101"):
    j = naver._get(f"https://api.stock.naver.com/chart/domestic/index/{code}/day"
                   f"?startDateTime={start}0000&endDateTime=209912312359") or []
    return {r["localDate"]: float(r["closePrice"]) for r in j}


def usdkrw_daily(pages=45):
    out = {}
    for p in range(1, pages + 1):
        j = naver._get(f"https://api.stock.naver.com/marketindex/exchange/FX_USDKRW/prices?page={p}&pageSize=60") or []
        for r in j:
            out[r["localTradedAt"].replace("-", "")] = naver.num(r["closePrice"])
        if len(j) < 60:
            break
    return out


def foreign_today():
    j = naver._get(f"{M}/api/index/KOSPI/trend") or {}
    return j.get("bizdate"), naver.num(j.get("foreignValue"))


def econ():
    j = (naver._get(f"{M}/front-api/marketIndex/majors") or {}).get("result") or {}
    names = {"exchange": "환율", "bond": "국채 금리", "domesticInterest": "국내 금리", "standardInterest": "기준금리",
             "energy": "에너지", "metals": "금속", "transport": "해운 운임"}
    rows = []
    for g, label in names.items():
        for r in j.get(g) or []:
            rows.append({"group": label, "name": r.get("name"), "code": r.get("reutersCode"),
                         "price": naver.num(r.get("closePrice")), "chg": naver.num(r.get("fluctuationsRatio")),
                         "at": (r.get("localTradedAt") or "")[:10]})
    return rows


def _pct_rank(series, i, win=252, minn=20):
    lo = max(0, i - win + 1)
    xs = [x for x in series[lo:i + 1] if x is not None]
    v = series[i]
    if v is None or len(xs) < minn:
        return None
    return sum(1 for x in xs if x <= v) / len(xs) * 100


def fear_greed(rows):
    """rows: 날짜순 dict(kospi, usdkrw, breadth, hl, foreign) → 구성 점수(s_*)와 지수(fg)를 채운다.
    각 구성은 최근 1년 안에서의 백분위(높을수록 탐욕). 변동성·환율 상승은 공포 쪽으로 뒤집는다."""
    k = [r.get("kospi") for r in rows]
    n = len(rows)
    mom, strength, vol, fx, br, hl, fr = ([None] * n for _ in range(7))
    for i in range(n):
        if i >= 124 and k[i]:
            ma = sum(k[i - 124:i + 1]) / 125
            mom[i] = k[i] / ma - 1
        if i >= 251 and k[i]:
            w = k[i - 251:i + 1]
            hi, lo = max(w), min(w)
            strength[i] = (k[i] - lo) / (hi - lo) if hi > lo else None
        if i >= 20:
            rets = [math.log(k[j] / k[j - 1]) for j in range(i - 19, i + 1) if k[j] and k[j - 1]]
            if len(rets) >= 15:
                m = sum(rets) / len(rets)
                vol[i] = -math.sqrt(sum((x - m) ** 2 for x in rets) / len(rets))
        u0, u1 = rows[i - 20].get("usdkrw") if i >= 20 else None, rows[i].get("usdkrw")
        if u0 and u1:
            fx[i] = -(u1 / u0 - 1)
        b = [r.get("breadth") for r in rows[max(0, i - 9):i + 1] if r.get("breadth") is not None]
        br[i] = sum(b) / len(b) if b and rows[i].get("breadth") is not None else None
        hl[i] = rows[i].get("hl")
        f = [r.get("foreign") for r in rows[max(0, i - 9):i + 1] if r.get("foreign") is not None]
        fr[i] = sum(f) if f and rows[i].get("foreign") is not None else None
    comps = {"s_mom": mom, "s_str": strength, "s_vol": vol, "s_fx": fx, "s_br": br, "s_hl": hl, "s_fr": fr}
    for i, r in enumerate(rows):
        scores = []
        for key, ser in comps.items():
            s = _pct_rank(ser, i, minn=5 if key in ("s_br", "s_hl", "s_fr") else 60)
            r[key] = None if s is None else round(s, 1)
            if s is not None:
                scores.append(s)
        r["fg"] = round(sum(scores) / len(scores), 1) if len(scores) >= 3 else None
    return rows


def breadth_today(snap_rows):
    """오늘 상승 종목 비율, (52주 고가 5% 이내 − 저가 5% 이내) / 전체."""
    up = n = near_hi = near_lo = 0
    for r in snap_rows:
        chg, price = naver.num(r.get("chg")), naver.num(r.get("price"))
        hi, lo = naver.num(r.get("high52")), naver.num(r.get("low52"))
        if chg is None or not price:
            continue
        n += 1
        up += chg > 0
        if hi and price >= hi * 0.95:
            near_hi += 1
        if lo and price <= lo * 1.05:
            near_lo += 1
    if not n:
        return None, None
    return round(up / n * 100, 2), round((near_hi - near_lo) / n * 100, 2)
