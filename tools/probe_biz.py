"""
사업정보 수집 시험 — butler/biz.py로 종목 몇 개를 받아 probe_biz/biz_{코드}.json으로 남긴다(시트에 쓰지 않는다).

    python tools/probe_biz.py 005930,000660,...      (DART_API_KEY 필요 — Actions의 probe.yml로 돌린다)

결과 JSON은 화면이 읽는 biz 탭 json 열과 같은 모양이라 docs/local/에 두면 ?local로 화면을 확인할 수 있다.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from butler import biz, dart  # noqa: E402

OUT = "probe_biz"


def main():
    codes = [c.strip() for c in (sys.argv[1] if len(sys.argv) > 1 else "005930").split(",") if c.strip()]
    os.makedirs(OUT, exist_ok=True)
    cm = dart.corp_codes()
    for code in codes:
        t = time.time()
        cc = cm.get(code)
        if not cc:
            print(f"{code}: 고유번호 없음")
            continue
        reps = biz.want_reports(biz.report_list(cc))
        obj = {"v": 1, "code": code}
        latest = max((r["period"] for r in reps), default="")
        for rep in sorted(reps, key=lambda r: r["period"]):
            got = biz.parse_report(rep, with_tables=rep["period"] == latest)
            if got is not None:
                biz.merge(obj, rep, got)
        s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        open(f"{OUT}/biz_{code}.json", "w", encoding="utf-8", newline="\n").write(s)
        seg = obj.get("seg") or {}
        print(f"{code}: 보고서 {len(reps)}건 · 부문매출 {sorted(seg)} {[n for n, _ in (seg[max(seg)] if seg else [])][:6]}"
              f" · 수주잔고 {len(obj.get('bl', {}))}기 · 가동률 {len(obj.get('ut', {}))}기 · 표 {len((obj.get('T') or {}).get('t', []))}개"
              f" · {len(s):,}자 · {time.time() - t:.0f}초")
    print(f"DART 호출 {dart.CALLS}회")


if __name__ == "__main__":
    main()
