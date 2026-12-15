"""원본 시트 다이어트 — sheet.yml이 부른다. 큰 탭을 종목당 한 줄로 묶고(store.PACKED), 안 쓰는 탭을 지운다.

list         : 탭별 칸 수. SCHEMA에 없는 탭은 '안 씀'으로 표시
pack  탭,탭  : 임시 탭에 묶어 쓰고 → 다시 읽어 옛 탭과 값 하나하나 대조 → 같을 때만 이름을 바꾸고 옛 탭을 지운다.
               지운 탭은 구글시트의 '버전 기록'에서 되살릴 수 있다.
drop  탭     : SCHEMA에 없고 내용이 빈 탭만 지운다
probe 초,초  : 그만큼 쉰 뒤 첫 응답까지 걸린 시간(읽기만). 누가 앱을 열어 두면 시트가 깨어 있어 짧게 나온다.
"""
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
