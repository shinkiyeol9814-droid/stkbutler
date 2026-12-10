"""
새벽 배치 — 네이버·DART에서 받아 구글시트(또는 local_db)에 쌓고, 화면용 종목 묶음(company 탭)을 다시 만든다.

    python batch.py                    # 전 단계
    python batch.py --steps snapshot,build
    python batch.py --codes 005930,000660 --steps all   # 일부 종목만 (시험용)

단계
  universe  : 종목 목록(네이버 시총순) + DART 고유번호
  snapshot  : 시세·지표·컨센서스(네이버 integration) + 요약재무(연간/분기·추정치)
  prices    : 월봉 — 없는 종목은 2015년부터, 있는 종목은 지난달까지 빠진 달만 추가
  dart_q    : 분기 주요계정(100개사 단위) — 이미 있는 (종목, 분기)는 다시 받지 않는다
  dart_full : 사업보고서 전체 재무제표·배당·기업개요 — 하루 호출 한도 안에서 시총 큰 종목부터 백필
  dart_emp  : 직원·임원 현황(최근 두 해) — 남은 호출 몫으로
  disclosure, research, news, sector, market : 인사이트(공시·리포트·뉴스·업종·시장지표)
  build     : 화면용 JSON 묶음(company 탭) + 스크리너 지표(screen) + 투자신호(signal)

과거 데이터는 바뀌지 않는다고 보고 '없는 것만' 받는다. 그래서 첫 백필 뒤로는 빠르다.
"""
import argparse
import json
import os
import time
from datetime import date, datetime, timedelta, timezone

from butler import dart, insight, naver
from butler.build import build_all
from butler.store import Meta, open_store

KST = timezone(timedelta(hours=9))
FIRST_YEAR = 2015
DART_BUDGET = int(os.environ.get("DART_BUDGET", "15000"))   # 하루 20,000회 중 이 배치가 쓸 몫
# 배치 시작부터 이 시간(분)이 지나면 DART 단계는 멈추고 다음 단계로 넘어간다.
# GitHub 잡 제한(5시간)에 걸려 통째로 취소되면 받은 것도 못 남기고 인사이트·build도 못 돈다.
DART_MINUTES = float(os.environ.get("DART_MINUTES", "210"))
FLUSH_CALLS = 500       # DART를 이만큼 부를 때마다 받은 행과 진행 상태를 저장한다
T0 = time.time()


def dart_stop():
    """오늘 DART 몫(호출 수·시간)을 다 썼는가."""
    return dart.CALLS >= DART_BUDGET or time.time() - T0 > DART_MINUTES * 60


def today():
    return datetime.now(KST).date()


def now_str():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M")


def has_dart():
    return bool(os.environ.get("DART_API_KEY", "").strip())


# ---------------------------------------------------------------- 1. universe
def step_universe(st, meta, codes):
    uni = naver.universe()
    if codes:
        uni = [u for u in uni if u["code"] in codes]
    cc = {}
    if has_dart():
        cc = dart.corp_codes()
    old = {r["code"]: r for r in st.read("universe")}
    rows = []
    for u in uni:
        o = old.get(u["code"], {})
        rows.append({**u, "corp_code": cc.get(u["code"]) or o.get("corp_code", ""),
                     "industry_code": o.get("industry_code", ""), "updated": now_str()})
    st.replace("universe", rows)
    print(f"universe: {len(rows)}종목")


def merge_replace(st, tab, rows, codes):
    """일부 종목만 돌릴 땐 나머지 종목의 기존 행을 지우지 않는다."""
    if codes:
        rows = [r for r in st.read(tab) if r["code"] not in codes] + rows
    st.replace(tab, rows)


def load_universe(st, codes):
    uni = st.read("universe")
    return [u for u in uni if not codes or u["code"] in codes]


# ---------------------------------------------------------------- 2. snapshot
def step_snapshot(st, meta, codes):
    uni = load_universe(st, codes)
    t = time.time()
    snaps = naver.pmap(naver.integration, [u["code"] for u in uni], workers=8)
    fins = naver.pmap(lambda c: (naver.finance(c, "annual"), naver.finance(c, "quarter")),
                      [u["code"] for u in uni], workers=8)
    print(f"snapshot: 네이버 {len(uni)}종목 {time.time() - t:.0f}초")

    snap_rows, fin_rows, desc = [], [], {}
    for u, s, f in zip(uni, snaps, fins):
        if s:
            desc[u["code"]] = s.pop("description", "")
            u["industry_code"] = s.pop("industry_code", "") or u.get("industry_code", "")
            snap_rows.append({**s, "market": u["market"], "price": u.get("price"), "chg": u.get("chg"),
                              "mktcap": u.get("mktcap"), "updated": now_str()})
        if f:
            for freq, rows in (("Y", f[0]), ("Q", f[1])):
                for r in rows:
                    fin_rows.append({"code": u["code"], "freq": freq, **r})
    merge_replace(st, "snapshot", snap_rows, codes)
    merge_replace(st, "naver_fin", fin_rows, codes)
    if not codes:
        st.replace("universe", uni)

    # 컨센서스 추정치 이력 — 매달 첫 배치에서만 한 줄씩 쌓는다(일별로 쌓으면 시트 한도를 넘는다)
    ym = today().strftime("%Y-%m")
    if meta.get("cons_hist_month") != ym and not codes:
        snap_by = {s["code"]: s for s in snap_rows}
        hist = [{"date": today().isoformat(), "code": r["code"], "period": r["period"], "revenue": r.get("revenue"),
                 "op": r.get("op"), "np": r.get("np"), "eps": r.get("eps"),
                 "target_price": snap_by.get(r["code"], {}).get("target_price")}
                for r in fin_rows if r["freq"] == "Y" and r.get("est")]
        st.append("consensus_hist", hist)
        meta.set("cons_hist_month", ym)

    # 기업 설명(네이버) — company_info에 반영
    info = {r["code"]: r for r in st.read("company_info")}
    for c, d in desc.items():
        if d:
            info.setdefault(c, {"code": c})["description"] = d
    st.replace("company_info", list(info.values()))


# ---------------------------------------------------------------- 3. prices
def step_prices(st, meta, codes):
    uni = load_universe(st, codes)
    have = {}
    for r in st.read("price_m"):
        if r["ym"] > have.get(r["code"], ""):
            have[r["code"]] = r["ym"]
    this_month = today().strftime("%Y%m")

    def fetch(code):
        last = have.get(code)
        start = f"{FIRST_YEAR}0101" if not last else _next_month(last) + "01"
        if last and _next_month(last) >= this_month:
            return []
        rows = naver.monthly_candles(code, start)
        return [dict(code=code, **r) for r in rows if r["ym"] < this_month and (not last or r["ym"] > last)]

    out = naver.pmap(fetch, [u["code"] for u in uni], workers=8)
    new = [r for rs in out if rs for r in rs]
    st.append("price_m", new)
    print(f"prices: +{len(new)}행")


def _next_month(ym):
    y, m = int(ym[:4]), int(ym[4:6])
    return f"{y + (m == 12)}{(m % 12) + 1:02d}"


# ---------------------------------------------------------------- 4. dart_q
# 분기보고서 제출 기한(12월 결산 기준) — 이 날짜 + 여유일이 지나야 그 분기를 받는다.
DEADLINE = {1: (5, 15), 2: (8, 14), 3: (11, 14), 4: (3, 31)}


def _deadline(year, q):
    m, d = DEADLINE[q]
    return date(year + (q == 4), m, d)


def step_dart_q(st, meta, codes):
    if not has_dart():
        print("dart_q: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]
    have = {(r["code"], r["year"], r["q"]) for r in st.read("dart_q")}
    done = set(meta.get("dart_q_done", []))
    by_cc = {u["corp_code"]: u["code"] for u in uni}
    t = today()
    added = 0
    for year in range(FIRST_YEAR, t.year + 1):
        for q in (1, 2, 3, 4):
            key = f"{year}Q{q}"
            dl = _deadline(year, q)
            if key in done or t < dl - timedelta(days=30):      # 아직 낼 때가 안 된 분기
                continue
            missing = [u["corp_code"] for u in uni if (u["code"], str(year), str(q)) not in have]
            rows = []
            cut = False
            try:
                for i in range(0, len(missing), 100):
                    if dart_stop():
                        cut = True
                        break
                    res = dart.multi_main(missing[i:i + 100], year, q)
                    for cc, d in res.items():
                        rows.append({"code": by_cc[cc], "year": year, "q": q, **d})
                    time.sleep(0.2)
            except dart.RateLimited:
                print("dart_q: 호출 한도 도달")
                cut = True
            finally:
                st.append("dart_q", rows)
                added += len(rows)
            # 기한 + 60일이 지난 분기는 늦게 낸 회사까지 받았다고 보고 다음부터 건너뛴다 (끝까지 받았을 때만)
            if not cut and t > dl + timedelta(days=60) and not codes:
                done.add(key)
            meta.set("dart_q_done", sorted(done))
            meta.save()
            if cut:
                print(f"dart_q: 오늘 몫을 다 써서 {key}에서 멈춤 — 내일 이어서")
                print(f"dart_q: +{added}행 (DART {dart.CALLS}회)")
                return
    print(f"dart_q: +{added}행 (DART {dart.CALLS}회)")


# ---------------------------------------------------------------- 5. dart_full
def _latest_fy():
    t = today()
    return t.year - 1 if t >= date(t.year, 4, 15) else t.year - 2


def step_dart_full(st, meta, codes):
    if not has_dart():
        print("dart_full: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]   # 시총 큰 순
    have_y = {(r["code"], r["year"]) for r in st.read("dart_y")}
    have_d = {(r["code"], r["year"]) for r in st.read("dividend")}
    info = {r["code"]: r for r in st.read("company_info")}
    empty = set(meta.get("dart_full_empty", []))
    fy = _latest_fy()
    anchors = [y for y in range(fy, FIRST_YEAR, -3)]
    y_rows, d_rows = [], []
    n_y = n_d = 0
    mark = dart.CALLS

    def flush():                     # 받은 만큼 시트에 남긴다 — 중간에 끊겨도 다음 실행이 이어 받는다
        nonlocal n_y, n_d, mark
        st.append("dart_y", y_rows)
        st.append("dividend", d_rows)
        if dart.CALLS > mark:
            st.replace("company_info", list(info.values()))
        meta.set("dart_full_empty", sorted(empty))
        meta.save()
        n_y, n_d = n_y + len(y_rows), n_d + len(d_rows)
        y_rows.clear()
        d_rows.clear()
        mark = dart.CALLS

    try:
        for u in uni:
            c, cc = u["code"], u["corp_code"]
            if dart_stop():
                print("dart_full: 오늘 몫을 다 써서 멈춤 — 내일 이어서")
                break
            if dart.CALLS - mark >= FLUSH_CALLS:
                flush()
            for y in anchors:
                if (c, str(y)) not in have_y and f"{c}:{y}:f" not in empty:
                    res = dart.full_annual(cc, y)
                    if not res:
                        empty.add(f"{c}:{y}:f")
                    for yy, d in res.items():
                        if (c, str(yy)) not in have_y:
                            y_rows.append({"code": c, "year": yy, **d})
                            have_y.add((c, str(yy)))
                if (c, str(y)) not in have_d and f"{c}:{y}:d" not in empty:
                    res = dart.dividends(cc, y)
                    if not res:
                        empty.add(f"{c}:{y}:d")
                    for yy, d in res.items():
                        if (c, str(yy)) not in have_d:
                            d_rows.append({"code": c, "year": yy, **d})
                            have_d.add((c, str(yy)))
            if not info.get(c, {}).get("ceo"):
                rec = info.setdefault(c, {"code": c})
                rec.update({k: v for k, v in dart.company(cc).items() if v})
                rec.update(dart.shares(cc, fy))
                rec["updated"] = now_str()
    except dart.RateLimited:
        print("dart_full: DART 하루 한도 도달 — 내일 이어서")
    finally:
        mark = -1                    # 마지막엔 company_info도 꼭 쓴다
        flush()
    print(f"dart_full: 재무 +{n_y} 배당 +{n_d} (DART 누적 {dart.CALLS}회)")


# ---------------------------------------------------------------- 6. dart_emp
def step_dart_emp(st, meta, codes):
    """직원·임원 현황(사업보고서) — 최근 두 해. dart_full 뒤 남은 호출 몫으로 시총 큰 종목부터."""
    if not has_dart():
        print("dart_emp: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]
    have = {(r["code"], str(r["year"])) for r in st.read("employee")}
    empty = set(meta.get("dart_emp_empty", []))
    fy = _latest_fy()
    rows = []
    n = 0
    mark = dart.CALLS

    def flush():
        nonlocal n, mark
        st.append("employee", rows)
        meta.set("dart_emp_empty", sorted(empty))
        meta.save()
        n += len(rows)
        rows.clear()
        mark = dart.CALLS

    try:
        for u in uni:
            if dart_stop():
                print("dart_emp: 오늘 몫을 다 써서 멈춤 — 내일 이어서")
                break
            if dart.CALLS - mark >= FLUSH_CALLS:
                flush()
            for y in (fy, fy - 1):
                k = f"{u['code']}:{y}"
                if (u["code"], str(y)) in have or k in empty:
                    continue
                d = dart.employees(u["corp_code"], y)
                if not d:
                    empty.add(k)
                    continue
                d.update(dart.executives(u["corp_code"], y))
                rows.append({"code": u["code"], "year": y, **d})
    except dart.RateLimited:
        print("dart_emp: DART 하루 한도 도달 — 내일 이어서")
    finally:
        flush()
    print(f"dart_emp: +{n}행 (DART 누적 {dart.CALLS}회)")


# ---------------------------------------------------------------- 7. 인사이트 (낮에도 몇 번 돈다: insight.yml)
def _merge(old, new, key, keep):
    d = {key(r): r for r in old}
    d.update({key(r): r for r in new})
    return [r for r in d.values() if keep(r)]


def step_disclosure(st, meta, codes):
    if not has_dart():
        print("disclosure: DART_API_KEY 없음 — 건너뜀")
        return
    old = st.read("disclosure")
    t = today()
    last = max((r["date"] for r in old), default="")
    since = datetime.strptime(str(last), "%Y%m%d").date() - timedelta(days=1) if last else t - timedelta(days=30)
    new = insight.disclosures(dart, since, t)
    cut = (t - timedelta(days=30)).strftime("%Y%m%d")
    rows = _merge(old, new, lambda r: str(r["rcept_no"]), lambda r: str(r["date"]) >= cut)
    rows.sort(key=lambda r: str(r["rcept_no"]), reverse=True)
    st.replace("disclosure", rows)
    print(f"disclosure: 새로 {len(new)}건, 보관 {len(rows)}건")


def step_research(st, meta, codes):
    old = st.read("research")
    pages = 3 if old else 12
    new = insight.research("company", pages) + insight.research("industry", pages)
    cut = (today() - timedelta(days=90)).isoformat()
    rows = _merge(old, new, lambda r: f"{r['kind']}{r['id']}", lambda r: str(r["date"]) >= cut)
    rows.sort(key=lambda r: (str(r["date"]), int(r["id"] or 0)), reverse=True)
    st.replace("research", rows)
    print(f"research: 보관 {len(rows)}건")


def step_news(st, meta, codes):
    new = insight.news(4)
    cut = (datetime.now(KST) - timedelta(days=3)).strftime("%Y-%m-%d")
    rows = _merge(st.read("news"), new, lambda r: f"{r['oid']}{r['aid']}", lambda r: str(r["dt"]) >= cut)
    rows.sort(key=lambda r: str(r["dt"]), reverse=True)
    st.replace("news", rows)
    print(f"news: 보관 {len(rows)}건")


def step_sector(st, meta, codes):
    srows, irows = insight.sectors()
    snap = {r["code"]: r for r in st.read("snapshot")}
    srows = insight.sector_returns(srows, irows, snap, st.read("price_m"))
    st.replace("sector", srows)
    st.replace("industry", irows)
    print(f"sector: 업종 {len(srows)}, 종목 {len(irows)}")


def step_market(st, meta, codes):
    old = {str(r["date"]): r for r in st.read("market")}
    start = "20150101" if not old else (today() - timedelta(days=40)).strftime("%Y%m%d")
    kospi, kosdaq = insight.index_daily("KOSPI", start), insight.index_daily("KOSDAQ", start)
    fx = insight.usdkrw_daily(45 if not old else 1)
    for d, v in kospi.items():
        r = old.setdefault(d, {"date": d})
        r["kospi"], r["kosdaq"] = v, kosdaq.get(d)
        if fx.get(d):
            r["usdkrw"] = fx[d]
    snap = st.read("snapshot")
    day = max((str(r.get("updated", ""))[:10] for r in snap), default="").replace("-", "")
    if day in old:                                    # 시장 폭은 그날 스냅샷으로만 만들 수 있다(쌓아 간다)
        old[day]["breadth"], old[day]["hl"] = insight.breadth_today(snap)
    bd, fv = insight.foreign_today()
    if bd in old and fv is not None:
        old[bd]["foreign"] = fv
    rows = [old[d] for d in sorted(old)]
    num = lambda v: None if v in (None, "") else float(v)
    for r in rows:
        for k in ("kospi", "kosdaq", "usdkrw", "breadth", "hl", "foreign"):
            r[k] = num(r.get(k))
    rows = insight.fear_greed(rows)
    st.replace("market", rows)
    st.replace("econ", insight.econ())
    last = rows[-1] if rows else {}
    print(f"market: {len(rows)}일, 최근 {last.get('date')} 시장심리 {last.get('fg')}")


# ---------------------------------------------------------------- main
STEPS = {
    "universe": step_universe, "snapshot": step_snapshot, "prices": step_prices,
    "dart_q": step_dart_q, "dart_full": step_dart_full, "dart_emp": step_dart_emp,
    "disclosure": step_disclosure, "research": step_research, "news": step_news,
    "sector": step_sector, "market": step_market,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", default="all")
    ap.add_argument("--codes", default="")
    a = ap.parse_args()
    codes = {c.strip() for c in a.codes.split(",") if c.strip()}
    steps = list(STEPS) + ["build"] if a.steps == "all" else a.steps.split(",")

    st = open_store()
    meta = Meta(st)
    for s in steps:
        t = time.time()
        print(f"== {s}")
        try:
            if s == "build":
                n = build_all(st, codes)
                print(f"build: {n}종목")
            else:
                STEPS[s](st, meta, codes)
        except Exception as e:              # 한 단계가 실패해도 다음 단계(특히 build)는 돈다
            print(f"!! {s} 실패: {e!r}")
        print(f"   {time.time() - t:.0f}초", flush=True)
        meta.save()                         # 단계마다 진행 상태를 남긴다 (잡이 도중에 끊겨도)
    meta.set("last_run", now_str())
    meta.save()


if __name__ == "__main__":
    main()
