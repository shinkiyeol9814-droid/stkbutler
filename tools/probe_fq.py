"""
분기 전체 재무제표(dart_fq) 수집 시험 — 최근 두 해의 1~3분기를 받아 probe_biz/fin_q_{코드}.json으로 남긴다(시트에 쓰지 않는다).
주요계정(dart_q와 같은 값)의 누적 매출·영업이익과 맞는지, 어떤 항목이 비는지 찍는다.

    python tools/probe_fq.py 005930,218410      (DART_API_KEY 필요 — probe.yml mode=fq)
"""
import json
import os
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from stkler import dart  # noqa: E402

codes = [c.strip() for c in sys.argv[1].split(",") if c.strip()]
os.makedirs("probe_biz", exist_ok=True)
cm = dart.corp_codes()
out = {c: {} for c in codes}
for y in range(date.today().year - 2, date.today().year + 1):
    for q in (1, 2, 3):
        main = dart.multi_main([cm[c] for c in codes], y, q)
        for c in codes:
            m = main.get(cm[c])
            if not m:
                continue
            d = dart.full_quarter(cm[c], y, q, m["fs"])
            out[c][f"{y}.{q}"] = {k: round(v / 1e8, 1) for k, v in d.items()}
            bad = [f"{k} {d.get(k)} != {m.get(k + '_cum') or m.get(k)}" for k in ("revenue", "op", "np") if d.get(k) != (m.get(k + "_cum") or m.get(k))]
            print(f"{c} {y}.{q}: {len(d)}개 · 다름 {bad} · 없음 {sorted(set(dart.FULL_IDS.values()) - set(d))}")
for c, o in out.items():
    open(f"probe_biz/fin_q_{c}.json", "w", encoding="utf-8", newline="\n").write(json.dumps(o, ensure_ascii=False, separators=(",", ":")))
print(f"DART 호출 {dart.CALLS}회")
