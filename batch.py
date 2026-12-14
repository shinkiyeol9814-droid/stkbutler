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
  dart_emp  : 직원·임원 현황(최근 네 해) — 남은 호출 몫으로
  disclosure, research, news, sector, market : 인사이트(공시·리포트·뉴스·업종·시장지표)
  export    : 관세청 품목별 수출(HS ↔ 관련 종목, butler/trade_items.py) — 처음 2017년부터, 이후 최근 13개월
  build     : 화면용 JSON 묶음(company 탭) + 스크리너 지표(screen) + 투자신호(signal)

과거 데이터는 바뀌지 않는다고 보고 '없는 것만' 받는다. 그래서 첫 백필 뒤로는 빠르다.
"""
import argparse
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from butler import biz, dart, insight, naver, trade
from butler.build import build_all
from butler.store import Meta, open_store

KST = timezone(timedelta(hours=9))
FIRST_YEAR = 2015
DART_BUDGET = int(os.environ.get("DART_BUDGET", "15000"))   # 하루 20,000회 중 이 배치가 쓸 몫
# 배치 시작부터 이 시간(분)이 지나면 DART 단계는 멈추고 다음 단계로 넘어간다.
# GitHub 잡 제한(5시간)에 걸려 통째로 취소되면 받은 것도 못 남기고 인사이트·build도 못 돈다.
DART_MINUTES = float(os.environ.get("DART_MINUTES", "210"))
FLUSH_CALLS = 500       # DART를 이만큼 부를 때마다 받은 행과 진행 상태를 저장한다
BUILD_MINUTES = float(os.environ.get("BUILD_MINUTES", "20"))  # dart_full 도중 이 간격으로 받은 종목만 화면에 반영
_BUILD_CACHE = {}       # 중간 반영 때 그동안 안 바뀌는 탭은 한 번만 읽는다
# dart_q가 DART 시간을 다 써 버리면 10년 연간 재무(dart_full)를 못 받는다 — 첫 백필 때 dart_q만 2시간 넘게 걸렸다.
# 그래서 dart_q는 이 시간(분)까지만 쓰고 넘긴다(최신 분기부터 받으므로 남는 건 오래된 분기, 다음 날 이어서).
DART_Q_MINUTES = float(os.environ.get("DART_Q_MINUTES", "60"))
# DART 응답이 느리다(첫 백필 실측: 다중회사 주요계정 한 번에 평균 25초) — 한 번에 하나씩 기다리면 시간이 다 간다.
# 그래서 이만큼 동시에 부른다. 하루 호출 한도(20,000)는 그대로이고, 너무 늘리면 DART가 IP를 막을 수 있다.
DART_WORKERS = int(os.environ.get("DART_WORKERS", "8"))
BIZ_MINUTES = float(os.environ.get("BIZ_MINUTES", "90"))     # 사업정보(원문) 백필에 쓰는 시간 상한
BIZ_WORKERS = int(os.environ.get("BIZ_WORKERS", "12"))       # 원문은 한 건 수 초~30초 — 동시에 여러 종목
BIZ_CALLS = int(os.environ.get("BIZ_CALLS", "8000"))         # 하루 DART 몫 중 사업정보 몫 — 2026-12-13 4,000→8,000 (종목당 약 7.6회, 하룻밤 약 1,050사)
T0 = time.time()


def par(fn, items):
    """items를 DART_WORKERS개 스레드로 동시에 처리. 결과 순서 유지, 예외는 결과 자리에 예외 객체로 돌려준다."""
    def safe(x):
        try:
            return fn(x)
        except Exception as e:
            return e
    with ThreadPoolExecutor(max_workers=DART_WORKERS) as ex:
        return list(ex.map(safe, items))


def raise_limit(results):
    """동시 호출 결과 중 하루 한도(020)가 있으면 다시 던진다. 다른 예외는 로그만."""
    for r in results:
        if isinstance(r, dart.RateLimited):
            raise r
        if isinstance(r, Exception):
            log(f"! DART 실패: {r!r}")


def log(msg):
    """진행 로그 — 배치 시작부터 지난 시간과 DART 누적 호출 수를 붙인다."""
    m = (time.time() - T0) / 60
    print(f"  [{int(m // 60)}:{int(m % 60):02d} · DART {dart.CALLS:,}회] {msg}", flush=True)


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

    # 추정치 3개년(올해~+2년) — 컨센서스가 있는(목표주가가 잡히는) 종목만
    covered = [u["code"] for u, s in zip(uni, snaps) if s and s.get("target_price")]
    cons = dict(zip(covered, naver.pmap(naver.consensus, covered, workers=8)))
    print(f"snapshot: 추정치 3개년 {sum(1 for v in cons.values() if v)}/{len(covered)}종목")

    snap_rows, fin_rows, desc = [], [], {}
    for u, s, f in zip(uni, snaps, fins):
        if s:
            desc[u["code"]] = s.pop("description", "")
            u["industry_code"] = s.pop("industry_code", "") or u.get("industry_code", "")
            snap_rows.append({**s, "market": u["market"], "price": u.get("price"), "chg": u.get("chg"),
                              "mktcap": u.get("mktcap"), "updated": now_str()})
        if f:
            wise = cons.get(u["code"]) or []
            for freq, rows in (("Y", f[0]), ("Q", f[1])):
                for r in rows:
                    if freq == "Y" and r.get("est") and wise:      # 연간 추정은 3개년 쪽으로 바꾼다
                        continue
                    fin_rows.append({"code": u["code"], "freq": freq, **r})
            for r in wise:
                fin_rows.append({"code": u["code"], "freq": "Y", **r})
    merge_replace(st, "snapshot", snap_rows, codes)
    merge_replace(st, "naver_fin", fin_rows, codes)
    if not codes:
        st.replace("universe", uni)

    # 컨센서스 추정치 이력 — 주마다 첫 배치에서 올해·내년 추정을 한 줄씩 쌓는다(일별은 시트 한도를 넘는다).
    # 2년 지난 건 지운다(종목 ~1,000 × 2개년 × 52주 × 8열 ≈ 연 80만 셀).
    iy, iw, _ = today().isocalendar()
    wk = f"{iy}-W{iw:02d}"
    if meta.get("cons_hist_week") != wk and not codes:
        snap_by = {s["code"]: s for s in snap_rows}
        hist = [{"date": today().isoformat(), "code": r["code"], "period": r["period"], "revenue": r.get("revenue"),
                 "op": r.get("op"), "np": r.get("np"), "eps": r.get("eps"),
                 "target_price": snap_by.get(r["code"], {}).get("target_price")}
                for r in fin_rows if r["freq"] == "Y" and r.get("est") and int(str(r["period"])[:4]) <= today().year + 1]
        st.append("consensus_hist", hist)
        meta.set("cons_hist_week", wk)
        cut = (today() - timedelta(days=2 * 365)).isoformat()
        old = st.read("consensus_hist")
        keep = [r for r in old if str(r.get("date")) >= cut]
        if len(keep) < len(old):
            st.replace("consensus_hist", keep)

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
    if _dart_q(st, meta, codes):
        # 다시 받은 줄이 있으면 (종목, 연도, 분기)마다 마지막 줄만 남긴다 — 시트 셀 한도 때문에 중복을 쌓지 않는다
        rows = {}
        for r in st.read("dart_q"):
            rows[(str(r["code"]).zfill(6), str(r["year"]), str(r["q"]))] = r
        st.replace("dart_q", list(rows.values()))
        print(f"dart_q: 중복 정리 → {len(rows)}행")


def _dart_q(st, meta, codes):
    """반환: 이미 있던 줄을 다시 받았는지(중복 정리가 필요한지)."""
    if not has_dart():
        print("dart_q: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]
    all_rows = st.read("dart_q")
    if not meta.get("dart_q_np_fix"):
        # 2026-12-12: 분기·반기 순이익 계정명을 못 읽어 np가 빈 행이 쌓였다 → 끝난 분기 표시를 지우고 한 번 다시 받는다
        meta.set("dart_q_done", [])
        meta.set("dart_q_np_fix", True)
    # 순이익이 빈 행은 아직 안 받은 것으로 친다(다시 받으면 같은 (종목, 연도, 분기) 줄을 새 값으로 바꾼다)
    have = {(r["code"], r["year"], r["q"]) for r in all_rows if r.get("np") not in (None, "")}
    old_keys = {(r["code"], str(r["year"]), str(r["q"])) for r in all_rows}
    refetched = False
    done = set(meta.get("dart_q_done", []))
    by_cc = {u["corp_code"]: u["code"] for u in uni}
    t = today()
    added = 0
    t_q = time.time()
    todo = [(y, q) for y in range(t.year, FIRST_YEAR - 1, -1) for q in (4, 3, 2, 1)   # 최신 분기부터
            if f"{y}Q{q}" not in done and t >= _deadline(y, q) - timedelta(days=30)]   # 아직 낼 때가 안 된 분기 제외
    log(f"dart_q: 받을 분기 {len(todo)}개 ({', '.join(f'{y}Q{q}' for y, q in todo[:4])}{' …' if len(todo) > 4 else ''})")
    for n_q, (year, q) in enumerate(todo, 1):
        key = f"{year}Q{q}"
        dl = _deadline(year, q)
        missing = [u["corp_code"] for u in uni if (u["code"], str(year), str(q)) not in have]
        rows = []
        cut = False
        chunks = [missing[i:i + 100] for i in range(0, len(missing), 100)]
        try:
            for i in range(0, len(chunks), DART_WORKERS):
                if dart_stop() or time.time() - t_q > DART_Q_MINUTES * 60:
                    cut = True
                    break
                results = par(lambda ch: dart.multi_main(ch, year, q), chunks[i:i + DART_WORKERS])
                for res in results:
                    if isinstance(res, dict):
                        for cc, d in res.items():
                            rows.append({"code": by_cc[cc], "year": year, "q": q, **d})
                            refetched |= (by_cc[cc], str(year), str(q)) in old_keys
                raise_limit(results)
        except dart.RateLimited:
            print("dart_q: 호출 한도 도달")
            cut = True
        finally:
            st.append("dart_q", rows)
            added += len(rows)
        log(f"dart_q {key} ({n_q}/{len(todo)}): 빠진 {len(missing)}사 중 +{len(rows)}행{' — 중단' if cut else ''}")
        # 기한 + 60일이 지난 분기는 늦게 낸 회사까지 받았다고 보고 다음부터 건너뛴다 (끝까지 받았을 때만)
        if not cut and t > dl + timedelta(days=60) and not codes:
            done.add(key)
        meta.set("dart_q_done", sorted(done))
        meta.save()
        if cut:
            why = "DART 몫을 다 써서" if dart_stop() else f"dart_q 시간 상한({DART_Q_MINUTES:.0f}분)이 지나"
            print(f"dart_q: {why} {key}에서 멈춤 — 다음 실행이 이어 받는다")
            print(f"dart_q: +{added}행 (DART {dart.CALLS}회)")
            return refetched
    print(f"dart_q: +{added}행 (DART {dart.CALLS}회)")
    return refetched


# ---------------------------------------------------------------- 5. dart_full
def _latest_fy():
    t = today()
    return t.year - 1 if t >= date(t.year, 4, 15) else t.year - 2


def step_dart_full(st, meta, codes):
    if not has_dart():
        print("dart_full: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]   # 시총 큰 순
    old_y = st.read("dart_y")
    # 항목을 늘린 뒤(fv) 옛 줄은 없는 것으로 본다 → 다시 받아 붙이고, 끝에 (종목, 연도)마다 마지막 줄만 남긴다
    have_y = {(r["code"], r["year"]) for r in old_y if int(float(r.get("fv") or 0)) >= dart.FULL_VER}
    stale = len({(r["code"], r["year"]) for r in old_y}) - len(have_y)
    if stale:
        log(f"dart_full: 항목이 늘어 다시 받을 연도 {stale}개(종목×연도)")
    have_d = {(r["code"], r["year"]) for r in st.read("dividend")}
    info = {r["code"]: r for r in st.read("company_info")}
    empty = set(meta.get("dart_full_empty", []))
    fy = _latest_fy()
    anchors = [y for y in range(fy, FIRST_YEAR, -3)]
    y_rows, d_rows = [], []
    n_y = n_d = 0
    mark = dart.CALLS
    touched, last_build = set(), time.time()

    def partial_build():             # 그사이 받은 종목만 company·screen에 반영 (배치가 끝나기 전에 앱에 뜨게)
        nonlocal last_build
        last_build = time.time()
        if not touched:
            return
        try:
            n = build_all(st, set(touched), cache=_BUILD_CACHE, fresh={"dart_y", "dividend", "company_info"})
            log(f"중간 반영: {n}종목 → 앱에 보임")
        except Exception as e:
            log(f"중간 반영 실패: {e!r}")
        touched.clear()

    pos = 0
    log(f"dart_full: 대상 {len(uni)}사, 기준 연도 {anchors}")

    def flush():                     # 받은 만큼 시트에 남긴다 — 중간에 끊겨도 다음 실행이 이어 받는다
        nonlocal n_y, n_d, mark
        if y_rows or d_rows:
            log(f"dart_full: {pos}/{len(uni)}사까지 (지금 {uni[pos - 1]['name'] if pos else '-'}) · 이번 재무 +{len(y_rows)} 배당 +{len(d_rows)}")
        touched.update(r["code"] for r in y_rows + d_rows)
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

    def one(u):                      # 한 회사 몫 — 스레드에서 돈다. 공유 상태는 읽기만 하고 결과를 돌려준다
        c, cc = u["code"], u["corp_code"]
        ys, ds, emp_keys, rec = {}, {}, [], None
        for y in anchors:
            if (c, str(y)) not in have_y and f"{c}:{y}:f" not in empty:
                res = dart.full_annual(cc, y)
                if not res:
                    emp_keys.append(f"{c}:{y}:f")
                ys.update(res)
            if (c, str(y)) not in have_d and f"{c}:{y}:d" not in empty:
                res = dart.dividends(cc, y)
                if not res:
                    emp_keys.append(f"{c}:{y}:d")
                ds.update(res)
        if not info.get(c, {}).get("ceo"):
            rec = {k: v for k, v in dart.company(cc).items() if v}
            rec.update(dart.shares(cc, fy))
        return c, ys, ds, emp_keys, rec

    try:
        for i in range(0, len(uni), DART_WORKERS):
            pos = i
            if dart_stop():
                print(f"dart_full: 오늘 몫을 다 써서 {pos}/{len(uni)}사({uni[pos]['name']})에서 멈춤 — 내일 이어서")
                break
            if dart.CALLS - mark >= FLUSH_CALLS:
                flush()
                if not codes and time.time() - last_build >= BUILD_MINUTES * 60:
                    partial_build()
            results = par(one, uni[i:i + DART_WORKERS])
            for r in results:
                if not isinstance(r, tuple):
                    continue
                c, ys, ds, emp_keys, rec = r
                for yy, d in ys.items():
                    if (c, str(yy)) not in have_y:
                        y_rows.append({"code": c, "year": yy, **d})
                        have_y.add((c, str(yy)))
                for yy, d in ds.items():
                    if (c, str(yy)) not in have_d:
                        d_rows.append({"code": c, "year": yy, **d})
                        have_d.add((c, str(yy)))
                empty.update(emp_keys)
                if rec is not None:
                    info.setdefault(c, {"code": c}).update({**rec, "updated": now_str()})
            pos = min(i + DART_WORKERS, len(uni))
            raise_limit(results)
    except dart.RateLimited:
        print("dart_full: DART 하루 한도 도달 — 내일 이어서")
    finally:
        mark = -1                    # 마지막엔 company_info도 꼭 쓴다
        flush()
        if stale and n_y:            # 다시 받은 연도가 있으면 옛 줄을 지운다(같은 종목·연도는 마지막 줄)
            try:
                last = {}
                for r in st.read("dart_y"):
                    last[(r["code"], r["year"])] = r
                st.replace("dart_y", list(last.values()))
                log(f"dart_full: 옛 줄 정리 → {len(last)}줄")
            except Exception as e:
                log(f"dart_full: 옛 줄 정리 실패 {e!r}")
        if not codes:
            partial_build()
    print(f"dart_full: 재무 +{n_y} 배당 +{n_d} (DART 누적 {dart.CALLS}회)")


# ---------------------------------------------------------------- 6. dart_emp
def step_dart_emp(st, meta, codes):
    """직원·임원 현황(사업보고서) — 최근 네 해. dart_full 뒤 남은 호출 몫으로 시총 큰 종목부터."""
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

    pos = 0

    def flush():
        nonlocal n, mark
        if rows:
            log(f"dart_emp: {pos}/{len(uni)}사까지 · 이번 +{len(rows)}행")
        st.append("employee", rows)
        meta.set("dart_emp_empty", sorted(empty))
        meta.save()
        n += len(rows)
        rows.clear()
        mark = dart.CALLS

    try:
        def one(u):
            out, emp_keys = [], []
            for y in (fy, fy - 1, fy - 2, fy - 3):
                k = f"{u['code']}:{y}"
                if (u["code"], str(y)) in have or k in empty:
                    continue
                d = dart.employees(u["corp_code"], y)
                if not d:
                    emp_keys.append(k)
                    continue
                d.update(dart.executives(u["corp_code"], y))
                out.append({"code": u["code"], "year": y, **d})
            return out, emp_keys

        for i in range(0, len(uni), DART_WORKERS):
            pos = i
            if dart_stop():
                print(f"dart_emp: 오늘 몫을 다 써서 {pos}/{len(uni)}사에서 멈춤 — 내일 이어서")
                break
            if dart.CALLS - mark >= FLUSH_CALLS:
                flush()
            results = par(one, uni[i:i + DART_WORKERS])
            for r in results:
                if isinstance(r, tuple):
                    rows.extend(r[0])
                    empty.update(r[1])
            pos = min(i + DART_WORKERS, len(uni))
            raise_limit(results)
    except dart.RateLimited:
        print("dart_emp: DART 하루 한도 도달 — 내일 이어서")
    finally:
        flush()
    print(f"dart_emp: +{n}행 (DART 누적 {dart.CALLS}회)")


# ---------------------------------------------------------------- 7. 인사이트 (낮에도 몇 번 돈다: insight.yml)
# ---------------------------------------------------------------- 6-1. dart_holder
HOLDER_YEARS = 6        # 주식수·최대주주 지분율 추이를 받을 해 수(최신 해부터 전 종목 → 한 해씩 뒤로)


def step_dart_holder(st, meta, codes):
    """연도별 발행·자기·유통주식수와 최대주주(+특수관계인) 지분율 → shares_y, 최신 해의 주주 목록 → holder.
    종목·연도당 2회(stockTotqySttus·hyslrSttus). 최신 해를 전 종목에 먼저 받고, 남은 몫으로 지난 해."""
    if not has_dart():
        print("dart_holder: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]
    have = {(str(r["code"]).zfill(6), str(r["year"])) for r in st.read("shares_y")}
    hold = {}                                             # code → (연도, [행])
    for r in st.read("holder"):
        c = str(r["code"]).zfill(6)
        y = int(float(r["year"]))
        if c not in hold or hold[c][0] < y:
            hold[c] = (y, [])
        if hold[c][0] == y:
            hold[c][1].append(r)
    empty = set(meta.get("dart_holder_empty", []))
    fy = _latest_fy()
    jobs = [(u, y) for y in range(fy, fy - HOLDER_YEARS, -1) for u in uni
            if (u["code"], str(y)) not in have and f"{u['code']}:{y}" not in empty]
    log(f"dart_holder: 받을 (종목, 연도) {len(jobs)}개")
    rows, n, mark, pos, dirty = [], 0, dart.CALLS, 0, False

    def flush():
        nonlocal n, mark, dirty
        if rows:
            log(f"dart_holder: {pos}/{len(jobs)}까지 · 이번 +{len(rows)}행")
        st.append("shares_y", rows)
        if dirty:
            st.replace("holder", [r for _, rs in hold.values() for r in rs])
            dirty = False
        meta.set("dart_holder_empty", sorted(empty))
        meta.save()
        n += len(rows)
        rows.clear()
        mark = dart.CALLS

    def one(job):
        u, y = job
        sh = dart.shares(u["corp_code"], y)
        total, lst = dart.holders(u["corp_code"], y)
        return u["code"], y, sh, total, lst

    try:
        for i in range(0, len(jobs), DART_WORKERS):
            pos = i
            if dart_stop():
                print(f"dart_holder: 오늘 몫을 다 써서 {pos}/{len(jobs)}에서 멈춤 — 내일 이어서")
                break
            if dart.CALLS - mark >= FLUSH_CALLS:
                flush()
            results = par(one, jobs[i:i + DART_WORKERS])
            for r in results:
                if not isinstance(r, tuple):
                    continue
                c, y, sh, total, lst = r
                if not sh and total is None:
                    empty.add(f"{c}:{y}")
                    continue
                rows.append({"code": c, "year": y, **sh, "major_ratio": total})
                if lst and (c not in hold or hold[c][0] <= y):
                    hold[c] = (y, [{"code": c, "year": y, "name": a, "relate": b, "shares": s, "ratio": t} for a, b, s, t in lst])
                    dirty = True
            pos = min(i + DART_WORKERS, len(jobs))
            raise_limit(results)
    except dart.RateLimited:
        print("dart_holder: DART 하루 한도 도달 — 내일 이어서")
    finally:
        flush()
    print(f"dart_holder: +{n}행 (DART 누적 {dart.CALLS}회)")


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


def step_biz(st, meta, codes):
    """사업정보 — 정기보고서 원문의 부문별 매출·수주잔고·가동률·관련 표 (butler/biz.py).
    원문 한 건이 DART에서 30초 안팎 걸린다(2026-12-12 실측) → 두 단계로 나눠 시총 큰 순으로 채운다.
      1단계: 보고서 목록 + 최신 보고서 + 최신·3년 전 사업보고서 (부문 매출 6년, 원문 표, 수주잔고·가동률 1~2점)
      2단계: 1단계가 전 종목에 끝난 뒤 최근 8건 + 6·9년 전 사업보고서 (분기 추이, 부문 매출 12년)
    이미 받은 종목의 새 정기보고서는 공시 탭에서 찾아 그것만 받는다(목록 호출 없음)."""
    if not has_dart():
        print("biz: DART_API_KEY 없음 — 건너뜀")
        return
    uni = [u for u in load_universe(st, codes) if u.get("corp_code")]
    job_cc = {u["code"]: u["corp_code"] for u in uni}
    index = {str(r["code"]).zfill(6): (str(r.get("src") or ""), int(r.get("lvl") or 0)) for r in st.read_cols("biz", 4)}
    t0, c0 = time.time(), dart.CALLS

    new = {}                                               # 이미 받은 종목의 새 정기보고서 (공시 탭)
    for r in st.read("disclosure"):
        c = str(r.get("code") or "").zfill(6)
        rep = biz.parse_name(r.get("title"))
        if rep and c in index and c in job_cc and str(r["rcept_no"]) not in index[c][0].split(","):
            new.setdefault(c, []).append({**rep, "rcept_no": str(r["rcept_no"])})
    fresh = [u["code"] for u in uni if u["code"] not in index]
    deeper = [u["code"] for u in uni if u["code"] in index and index[u["code"]][1] < 2] if not fresh else []
    log(f"biz: 새 보고서 {sum(map(len, new.values()))}건({len(new)}사) · 1단계 남은 {len(fresh)}사 · 2단계 남은 {len(deeper)}사")

    def one(job):
        code, reps, prev, lvl = job
        obj = prev or {"v": 1, "code": code}
        if reps is None:                                   # 단계 수집: 목록부터
            allr = biz.report_list(job_cc[code])
            reps = biz.want_reports(allr, recent=5, anchors=1) if lvl == 1 else biz.want_reports(allr, recent=12, anchors=3)
            reps = [r for r in reps if r["rcept_no"] not in (obj.get("src") or {}) or obj.get("ver", 0) < biz.VER]
        if obj.get("ver", 0) < biz.VER and obj.get("src"):     # 해석이 바뀐 뒤 처음 — 원문을 다시 읽는다
            obj = {"v": 1, "code": code}
        obj["lvl"] = max(obj.get("lvl", 0), lvl)
        latest = max([r["period"] for r in reps] + [(obj.get("T") or {}).get("p", "")])
        for rep in sorted(reps, key=lambda r: r["period"]):
            got = biz.parse_report(rep, with_tables=rep["period"] == latest)
            if got is not None:
                biz.merge(obj, rep, got)
        ann = max((r["period"] for r in reps if r["annual"]), default="")
        if ann and ann[:4] > str((obj.get("subs") or {}).get("y", "")):   # 자회사(타법인 출자현황) — 새 사업보고서마다
            obj["subs"] = {"y": ann[:4], "r": biz.subsidiaries(job_cc[code], int(ann[:4]))}
        obj.setdefault("src", {})
        return code, obj

    need_prev = set(new) | set(deeper)
    prev = {}
    for i in range(0, len(need_prev), 200):                # 큰 JSON은 필요한 종목만 읽는다
        for r in st.read_where("biz", list(need_prev)[i:i + 200]):
            try:
                prev[str(r["code"]).zfill(6)] = json.loads(r["json"])
            except (TypeError, ValueError, KeyError):
                pass
    jobs = ([(c, reps, prev.get(c), index[c][1]) for c, reps in new.items()]
            + [(c, None, None, 1) for c in fresh] + [(c, None, prev.get(c), 2) for c in deeper])
    done, step = 0, BIZ_WORKERS * 2
    for i in range(0, len(jobs), step):
        if dart_stop() or time.time() - t0 > BIZ_MINUTES * 60 or dart.CALLS - c0 > BIZ_CALLS:
            log(f"biz: 시간·DART 몫이 다 돼 {done}/{len(jobs)}에서 멈춤 — 다음 실행이 이어 받는다")
            break
        with ThreadPoolExecutor(max_workers=BIZ_WORKERS) as ex:
            results = list(ex.map(lambda j: _safe(one, j), jobs[i:i + step]))
        rows = []
        for res in results:
            if isinstance(res, tuple):
                code, obj = res
                rows.append({"code": code, "updated": now_str(), "lvl": obj.get("lvl", 0),
                             "src": ",".join(sorted(obj.get("src", {}))), "json": _biz_json(obj)})
            elif not isinstance(res, dart.RateLimited):
                print(f"  ! biz {res!r}"[:200])
        st.upsert("biz", rows)
        done += len(rows)
        if any(isinstance(r, dart.RateLimited) for r in results):
            print("biz: 호출 한도 도달")
            break
        log(f"biz: {done}/{len(jobs)}사 저장")
    print(f"biz: {done}사 (DART 누적 {dart.CALLS}회)")


def _safe(fn, x):
    try:
        return fn(x)
    except Exception as e:
        return e


def _biz_json(obj):
    """셀 한도(5만 자) 안으로 — 넘치면 표 원본부터 뒤에서 줄인다."""
    s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    t = (obj.get("T") or {}).get("t") or []
    while len(s) > 49000 and t:
        t.pop()
        s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    return s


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


def step_export(st, meta, codes):
    if not trade.key():
        print("export: DATA_GO_KR_KEY 없음 — 건너뜀")
        return
    old = {(str(r["hs"]), str(r["ym"])): r for r in st.read("export")}
    have = {h for h, _ in old}
    end = today().strftime("%Y%m")
    recent = (today().replace(day=1) - timedelta(days=380)).strftime("%Y%m")   # 확정치가 고쳐질 수 있어 최근 13개월은 다시
    allc = trade.all_codes()
    retry = set(meta.get("export_retry") or [])                                 # 지난번 처음부터 받다 실패한 코드
    new_c = [h for h in allc if h not in have or h in retry]                    # 카탈로그에 새로 넣은 코드는 처음부터
    rows, fail = trade.collect(new_c, "201701", end) if new_c else ([], [])
    r2, f2 = trade.collect([h for h in allc if h not in new_c], recent, end)
    meta.set("export_retry", sorted({h for h, *_ in fail}))
    for r in rows + r2:
        old[(r["hs"], r["ym"])] = r
    keep = set(allc)
    out = [old[k] for k in sorted(old) if k[0] in keep]
    st.replace("export", out)
    print(f"export: HS {len(allc)}개(새로 {len(new_c)}), {len(out)}줄, 호출 {trade.CALLS}회" +
          (f", 실패 {len(fail + f2)}: {(fail + f2)[:3]}" if fail or f2 else ""))


# ---------------------------------------------------------------- main
STEPS = {
    "universe": step_universe, "snapshot": step_snapshot, "prices": step_prices,
    "dart_q": step_dart_q, "biz": step_biz, "dart_full": step_dart_full, "dart_emp": step_dart_emp,
    "dart_holder": step_dart_holder,
    "disclosure": step_disclosure, "research": step_research, "news": step_news,
    "sector": step_sector, "market": step_market, "export": step_export,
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
        save_meta(meta)                     # 단계마다 진행 상태를 남긴다 (잡이 도중에 끊겨도)
    meta.set("last_run", now_str())
    save_meta(meta)


def save_meta(meta):
    """진행 상태 저장이 실패해도 다음 단계는 돈다 (2026-12-12: 셀 한도 초과로 배치가 build 전에 죽었다)."""
    try:
        meta.save()
    except Exception as e:
        print(f"!! meta 저장 실패: {e!r}")


if __name__ == "__main__":
    main()
