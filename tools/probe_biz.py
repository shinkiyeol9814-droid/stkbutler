"""
사업정보 수집 시험 — stkler/biz.py로 종목 몇 개를 받아 probe_biz/biz_{코드}.json으로 남긴다(시트에 쓰지 않는다).

    python tools/probe_biz.py 005930,000660,...      (DART_API_KEY 필요 — Actions의 probe.yml로 돌린다)

결과 JSON은 화면이 읽는 biz 탭 json 열과 같은 모양이라 docs/local/에 두면 ?local로 화면을 확인할 수 있다.
"""
import functools
import json
import re
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from stkler import biz, dart  # noqa: E402

OUT = "probe_biz"


def main():
    codes = [c.strip() for c in (sys.argv[1] if len(sys.argv) > 1 else "005930").split(",") if c.strip()]
    os.makedirs(OUT, exist_ok=True)
    cm = dart.corp_codes()
    if os.environ.get("DEEP"):                            # 해석할 때와 남길 때 같은 원문을 두 번 받지 않게
        biz.document = functools.lru_cache(maxsize=8)(biz.document)
    def run(code):
        try:
            one(code, cm)
        except Exception as e:
            print(f"{code}: 실패 {e!r}")
    with ThreadPoolExecutor(max_workers=6) as ex:
        list(ex.map(run, codes))
    print(f"DART 호출 {dart.CALLS}회")


def one(code, cm):
    if True:
        t = time.time()
        cc = cm.get(code)
        if not cc:
            print(f"{code}: 고유번호 없음")
            return
        deep = os.environ.get("DEEP")                # 2단계와 같은 범위 + 주석 원문을 남긴다(로컬에서 해석을 고칠 때)
        reps = biz.want_reports(biz.report_list(cc), *((13, 3) if deep else (5, 1)))     # 배치 1단계와 같은 범위
        obj = {"v": 1, "code": code}
        latest = max((r["period"] for r in reps), default="")
        for rep in sorted(reps, key=lambda r: r["period"]):
            got = biz.parse_report(rep, with_tables=rep["period"] == latest)
            if deep:
                import gzip
                with gzip.open(f"{OUT}/doc_{code}_{rep['period']}.xml.gz", "wt", encoding="utf-8") as f:
                    f.write(biz.document(rep["rcept_no"]) or "")
            if got is not None:
                biz.merge(obj, rep, got)
        ann = max((r["period"] for r in reps if r["annual"]), default="")
        if ann:                       # 늘린 전체 재무제표 항목이 잡히는지 (FULL_IDS)
            fa = dart.full_annual(cc, int(ann[:4])).get(int(ann[:4]), {})
            miss = sorted(set(dart.FULL_IDS.values()) - set(fa))
            print(f"{code}: 전체 재무제표 {ann[:4]} {len(fa) - 2}개 항목 · 없음 {miss}")
            if os.environ.get("DUMP_ACCT"):     # 계정 ID 찾기용
                kw = re.compile(os.environ["DUMP_ACCT"])
                for r in dart._get("fnlttSinglAcntAll.json", corp_code=cc, bsns_year=ann[:4], reprt_code="11011", fs_div="CFS") or []:
                    if kw.search(r.get("account_nm", "")):
                        print(f"  ACCT {code} {r.get('sj_div')} {r.get('account_id')} | {r.get('account_nm')} | {r.get('thstrm_amount')}")
        if ann:
            obj["subs"] = {"y": ann[:4], "r": biz.subsidiaries(cc, int(ann[:4]))}
        s = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        open(f"{OUT}/biz_{code}.json", "w", encoding="utf-8", newline="\n").write(s)
        oq = obj.get("oq") or {}
        print(f"{code}: 부문 영업이익 {len(oq)}/{len(reps)}건 {[(p, v) for p, v in sorted(oq.items())][-1:]}")
        miss = [r for r in reps if r["period"] not in oq]
        if os.environ.get("DUMP_SEG") and miss:          # 못 찾은 보고서의 영업부문 근처 표를 찍는다
            rep = max(miss, key=lambda r: r["period"])
            txt = biz.document(rep["rcept_no"]) or ""
            m = re.search(r"<TITLE[^>]*>[^<]*재무제표\s*주석", txt)
            print(f"  SEG {code} {rep['period']} 주석 {'있음' if m else '없음'}")
            shown = set()
            for k in biz._SEGNOTE.finditer(txt, m.start() if m else 0):
                for tm in biz._TABLE.finditer(txt, k.end(), k.end() + 20000):
                    if tm.start() in shown or len(shown) >= 4:
                        continue
                    g = biz.grid(tm.group(0))
                    flat = " ".join(" ".join(r) for r in g[:12])
                    if not re.search(r"영업이익|영업손익|부문이익|부문손익", flat):
                        continue
                    shown.add(tm.start())
                    print(f"  SEG {code} 단위 {biz.unit_mult(txt, tm.start())} 앞글 {biz._txt(txt[max(0, tm.start() - 200):tm.start()])[-80:]!r}")
                    for r in g[:14]:
                        print(f"  SEG {code} | " + " | ".join(c[:18] for c in r[:9]))
                if len(shown) >= 4:
                    break
        ut = obj.get("ut") or {}
        if ut:
            print(f"{code}: 가동률 최근 {max(ut)} {ut[max(ut)]}")
        seg = obj.get("seg") or {}
        sq = obj.get("sq") or {}
        print(f"{code}: 보고서 {len(reps)}건 · 부문 {[n for n, _ in (seg[max(seg)] if seg else [])][:5]} 누적 {sorted(sq)}"
              f" · 지역 {[(n, v) for n, v in (obj.get('gq') or {}).get(max(obj.get('gq') or {'': 0}), [])][:4]}"
              f" · R&D {obj.get('rq')} {obj.get('rdy')} · 자회사 {(obj.get('subs') or {}).get('r', [])[:2]}"
              f" · 수주잔고 {len(obj.get('bl', {}))}기 · 가동률 {len(obj.get('ut', {}))}기 · 표 {len((obj.get('T') or {}).get('t', []))}개"
              f" · {len(s):,}자 · {time.time() - t:.0f}초")


if __name__ == "__main__":
    main()
