"""원본 시트 다이어트 — sheet.yml이 부른다. 큰 탭을 종목당 한 줄로 묶고(store.PACKED), 안 쓰는 탭을 지운다.

list         : 탭별 칸 수. SCHEMA에 없는 탭은 '안 씀'으로 표시
pack  탭,탭  : 임시 탭에 묶어 쓰고 → 다시 읽어 옛 탭과 값 하나하나 대조 → 같을 때만 이름을 바꾸고 옛 탭을 지운다.
               지운 탭은 구글시트의 '버전 기록'에서 되살릴 수 있다.
drop  탭     : SCHEMA에 없고 내용이 빈 탭만 지운다
check        : 데이터 점검 화면(docs/datacheck.js)과 같은 범위를 읽어 탭별로 들어온 종목 수만 찍는다(공개 로그라 종목·값은 안 찍음)
probe 초,초  : 그만큼 쉰 뒤 첫 응답까지 걸린 시간(읽기만). 누가 앱을 열어 두면 시트가 깨어 있어 짧게 나온다.
util         : biz 탭에서 원문 표(T)에 기간별 % 가동률 표가 있는데 그 기간 가동률(ut)이 빈 종목 수(읽기만, biz.VER 5 확인용)
"""
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from stkler.store import PACK_HDR, PACKED, SCHEMA, SheetStore, _cell, _col, pack, unpack  # noqa: E402

PAUSE = 1.1        # 분당 60회 한도
RAW = "UNFORMATTED_VALUE"


def read(w, step):
    """머리 줄부터 모든 줄(서식 없는 원래 값). 빈 줄은 뺀다."""
    out = []
    for i in range(1, w.row_count + 1, step):
        out += [list(r) for r in w.get(f"A{i}:{_col(w.col_count)}{min(i + step - 1, w.row_count)}", value_render_option=RAW)]
        time.sleep(PAUSE)
    return [r for r in out if any(v not in ("", None) for v in r)]


def canon(rows, cols):
    """종목 → 줄 목록(글자로). 종목 사이 순서는 묶으면서 바뀌므로 종목 안의 순서만 본다."""
    by = {}
    for r in rows:
        by.setdefault(str(r["code"]), []).append(tuple(str(_cell(r.get(c))) for c in cols))
    return by


def do_pack(st, tab):
    assert tab in PACKED, tab
    if tab not in st._ws:
        print(f"{tab}: 옛 탭 없음 — 이미 묶음")
        return
    if f"{tab}_c" in st._ws:
        sys.exit(f"{tab}: 옛 탭과 묶은 탭이 둘 다 있음 — 확인 필요, 아무것도 안 함")
    old = st._ws[tab]
    vals = read(old, 20000)
    hdr, cols = vals[0], SCHEMA[tab]
    if hdr != cols[:len(hdr)]:
        sys.exit(f"{tab}: 머리 줄이 SCHEMA와 다름 {hdr}")
    rows = [dict(zip(hdr, r)) for r in vals[1:]]
    bad = [r for r in rows if r.get("code") in ("", None)]
    if bad:
        sys.exit(f"{tab}: 코드 없는 줄 {len(bad)}개 — 중단")
    for r in rows:
        c = str(r["code"])
        r["code"] = c.zfill(6) if c.isdigit() else c
    data, tmp = pack(tab, rows), f"{tab}_tmp"
    for w in st.sh.worksheets():
        if w.title == tmp:
            st.sh.del_worksheet(w)          # 지난번에 끊긴 임시 탭
    new = st.sh.add_worksheet(title=tmp, rows=len(data) + 1, cols=2)
    st._write(new, PACK_HDR, data, st.PACK_CHUNK)
    got = read(new, 500)
    a, b = canon(rows, cols[1:]), canon(unpack(tab, got[1:]), cols[1:])
    n = sum(map(len, b.values()))
    if got[0] != PACK_HDR or a != b or n != len(rows):
        sys.exit(f"{tab}: 대조 실패(옛 {len(rows)}줄 · 새 {n}줄, 다른 종목 {[k for k in a if a[k] != b.get(k)][:5]}) — 옛 탭은 그대로 둠")
    cells = old.row_count * old.col_count
    new.update_title(f"{tab}_c")
    st.sh.del_worksheet(old)
    print(f"{tab}: {len(rows):,}줄·{len(a):,}종목 대조 일치 · {cells:,}칸 → {len(data) * 2 + 2:,}칸 · "
          f"가장 긴 칸 {max(len(d[1]) for d in data):,}자 · 옛 탭 삭제", flush=True)


def do_check(st):
    js = (Path(__file__).resolve().parent.parent / "docs" / "datacheck.js").read_text(encoding="utf-8")
    uni = {}
    for tab, cols in re.findall(r'range: "(\w+)!([A-Z]+:[A-Z]+)"', js) + [("market", "A:H"), ("meta", "A:B")]:
        rows = st._ws[tab].get(cols, value_render_option=RAW)
        time.sleep(PAUSE)
        hdr, rows = rows[0], [r for r in rows[1:] if r and r[0] not in ("", None)]
        z = lambda v: str(v).zfill(6)
        if tab == "universe":
            uni = {z(r[0]): (r[2], len(r) > 6 and bool(r[6])) for r in rows}
            for m in ("KOSPI", "KOSDAQ"):
                print(f"  {m}: {sum(v[0] == m for v in uni.values()):,}종목 · DART 고유번호 {sum(v == (m, True) for v in uni.values()):,}")
        codes = {z(r[0]) for r in rows}
        n = {m: sum(v[0] == m and c in codes for c, v in uni.items()) for m in ("KOSPI", "KOSDAQ")}
        nd = {m: sum(v == (m, True) and c in codes for c, v in uni.items()) for m in n}
        i = next((hdr.index(k) for k in ("updated", "date", "dt") if k in hdr), None)
        last = max((str(r[i]) for r in rows if len(r) > i), default="") if i is not None else ""
        print(f"  {tab:12}{cols:6}{len(rows):>8,}줄 · 전체 {n} · DART 대상 {nd} · 마지막 {last!r} · 머리 {hdr}", flush=True)
        if tab == "biz":          # 수집 단계와 읽은 보고서 수(src = 접수번호 쉼표 목록)
            full = [r for r in st._ws[tab].get("A:D", value_render_option=RAW)[1:] if r and r[0] not in ("", None)]
            lv, ns = {}, sorted(len([x for x in str(r[3] if len(r) > 3 else "").split(",") if x and x[0] != "v"]) for r in full)
            for r in full:
                lv[str(r[2])] = lv.get(str(r[2]), 0) + 1
            print(f"    단계별 종목 {lv} · 종목당 읽은 보고서 중앙값 {ns[len(ns) // 2]}, 최대 {ns[-1]} · 12건 이상 {sum(n >= 12 for n in ns):,}종목")
            prog = {"sq": {}, "oq": {}}
            for r in st.read_where("biz", [z(x[0]) for x in full if str(x[2]) == "2"][:300]):
                obj = json.loads(r["json"])
                for k, d in prog.items():
                    P = {str(p) for p, v in (obj.get(k) or {}).items() if v}                        # '2026.09' 누적
                    n = sum(p[5:] == "03" or f"{p[:5]}{int(p[5:]) - 3:02d}" in P for p in P)        # 화면에 나오는 분기(12월 결산 기준)
                    d[n] = d.get(n, 0) + 1
            for k, nm in (("sq", "매출"), ("oq", "영업이익")):
                print(f"    2단계 종목의 부문 {nm}이 나오는 분기 수 → 종목 수: {dict(sorted(prog[k].items()))}")
        if tab == "meta":
            print("   ", {str(r[0]): str(r[1])[:24] for r in rows if str(r[0]).endswith(("_empty", "last_run"))})
    qs = {}                          # 분기 재무: 종목마다 최근 12분기 중 몇 개가 있나
    for r in st.read("dart_q"):
        if str(r.get("revenue") or r.get("op") or r.get("assets") or ""):
            qs.setdefault(z(r["code"]), set()).add((int(float(r["year"])), int(float(r["q"]))))
    last12 = sorted({q for v in qs.values() for q in v})[-12:]
    n = sorted(len(v & set(last12)) for v in qs.values())
    print(f"  분기 재무 최근 12분기 {last12[0]}~{last12[-1]}: 12개 모두 {sum(x == 12 for x in n):,}종목 · 8개 이상 {sum(x >= 8 for x in n):,} · 전체 {len(n):,}")


def do_util(st):
    import json
    from stkler import biz
    w = st._ws["biz"]
    n = cand = fixable = 0
    codes = []
    for i in range(2, w.row_count + 1, 200):
        rows = w.get(f"A{i}:E{min(i + 199, w.row_count)}", value_render_option=RAW)
        time.sleep(PAUSE)
        for r in rows:
            if len(r) < 5 or not r[4]:
                continue
            n += 1
            try:
                o = json.loads(r[4])
            except ValueError:
                continue
            T = o.get("T") or {}
            p = T.get("p", "")
            if not p or (o.get("ut") or {}).get(p):
                continue
            hit = [t for t in T.get("t", []) if t.get("u") == "%" and re.search(r"원재료|생산", t.get("s", ""))
                   and not any("가동률" in c for row in t.get("r", [])[:3] for c in row)]
            if not hit:
                continue
            cand += 1
            if any(biz._util_by_period(t["r"], int(p[:4])) for t in hit):
                fixable += 1
                codes.append(str(r[0]).zfill(6))
    print(f"biz {n:,}종목 · 최신 보고서에 머리에 '가동률' 없는 % 표가 있고 ut가 빈 종목 {cand:,} · 그중 기간별 % 꼴로 읽히는 종목 {fixable:,}")
    print(f"  예: {codes[:30]}")


def main():
    mode, arg = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "")
    st = SheetStore()
    if mode == "probe":
        w = st._ws["company"]
        for gap in map(int, arg.split(",")):
            time.sleep(gap)
            res = []
            for i in (40, 41):
                t = time.time()
                w.get(f"A{i}:C{i}", value_render_option=RAW)
                res.append(f"{time.time() - t:.2f}s")
            print(f"{gap}초 쉰 뒤 첫 읽기 {res[0]} · 바로 다음 {res[1]}", flush=True)
        return
    if mode == "check":
        do_check(st)
        return
    if mode == "util":
        do_util(st)
        return
    if mode == "pack":
        for t in arg.split(","):
            do_pack(st, t.strip())
    elif mode == "drop":
        w = st._ws.get(arg)
        base = arg[:-2] if arg.endswith("_c") else arg
        if w is None or base in SCHEMA:
            sys.exit(f"{arg}: 없거나 쓰는 탭 — 지우지 않음")
        if any(any(r) for r in w.get_all_values()):
            sys.exit(f"{arg}: 내용이 있음 — 지우지 않음")
        st.sh.del_worksheet(w)
        print(f"{arg}: 빈 탭 삭제")
    elif mode != "list":
        sys.exit("list | pack | drop | probe")
    tot = 0
    for w in st.sh.worksheets():
        n = w.row_count * w.col_count
        tot += n
        base = w.title[:-2] if w.title.endswith("_c") else w.title
        print(f"  {w.title:16}{w.row_count:>8} x {w.col_count:<4}= {n:>10,}{'' if base in SCHEMA else '   ← 안 씀'}")
    print(f"  합계 {tot:,}칸")


if __name__ == "__main__":
    main()
