"""
사업정보 시험 수집 — 사업보고서 원문에서 'II. 사업의 내용'의 부문별 매출·생산/가동률·수주 표를 뽑아 본다.

    python tools/probe_biz.py 005930,000660,...      (DART_API_KEY 필요 — Actions의 probe.yml로 돌린다)

결과: probe_biz/{코드}.txt (표를 사람이 읽을 수 있는 글로) + 로그 요약. 시트에는 아무것도 쓰지 않는다.
얼마나 잘 뽑히는지 보고 본 수집(배치 단계)의 설계를 정하려는 용도.
"""
import html
import io
import os
import re
import sys
import zipfile
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from butler import dart  # noqa: E402

KEYS = re.compile(r"매출|수주|생산|가동|부문|제품|판매|원재료")
OUT = "probe_biz"


def corp_map():
    return dart.corp_codes()


def latest_annual(cc):
    """가장 최근 사업보고서 접수번호."""
    y = date.today().year
    rows = dart._get("list.json", corp_code=cc, bgn_de=f"{y - 2}0101", end_de=date.today().strftime("%Y%m%d"),
                     pblntf_ty="A", page_count="100")
    rows = rows.get("list", []) if isinstance(rows, dict) else rows
    for r in rows:
        if r.get("report_nm", "").startswith("사업보고서"):
            return r["rcept_no"], r["report_nm"]
    return None, None


def document(rcept_no):
    raw = dart._get("document.xml", rcept_no=rcept_no)
    z = zipfile.ZipFile(io.BytesIO(raw))
    names = sorted(z.namelist(), key=lambda n: len(z.read(n)), reverse=True)
    b = z.read(names[0])                      # 본문이 가장 크다(첨부는 작다)
    for enc in ("utf-8", "cp949"):
        try:
            return b.decode(enc)
        except UnicodeDecodeError:
            pass
    return b.decode("utf-8", "ignore")


def text(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def tables(chunk):
    out = []
    for t in re.findall(r"<TABLE\b.*?</TABLE>", chunk, flags=re.S | re.I):
        rows = []
        for tr in re.findall(r"<TR\b.*?</TR>", t, flags=re.S | re.I):
            cells = [text(c) for c in re.findall(r"<T[DHEU]\b[^>]*>(.*?)</T[DHEU]>", tr, flags=re.S | re.I)]
            if any(cells):
                rows.append(cells)
        if rows:
            out.append(rows)
    return out


def business_sections(doc):
    """'사업의 내용' 장 안의 소절 [(제목, 본문)]."""
    m = re.search(r"<TITLE[^>]*>\s*I{1,2}\.\s*사업의\s*내용\s*</TITLE>", doc)
    if not m:
        return []
    end = re.search(r"<TITLE[^>]*>\s*III\.\s*", doc[m.end():])
    body = doc[m.end(): m.end() + end.start()] if end else doc[m.end():]
    parts = re.split(r"(<TITLE[^>]*>.*?</TITLE>)", body, flags=re.S)
    secs, title = [], "(머리)"
    for p in parts:
        if p.startswith("<TITLE"):
            title = text(p)
        else:
            secs.append((title, p))
    return secs


def main():
    codes = [c.strip() for c in (sys.argv[1] if len(sys.argv) > 1 else "005930").split(",") if c.strip()]
    os.makedirs(OUT, exist_ok=True)
    cm = corp_map()
    for code in codes:
        cc = cm.get(code)
        if not cc:
            print(f"{code}: 고유번호 없음")
            continue
        rno, nm = latest_annual(cc)
        if not rno:
            print(f"{code}: 사업보고서 없음")
            continue
        doc = document(rno)
        secs = business_sections(doc)
        lines = [f"# {code} {nm} {rno} (본문 {len(doc):,}자, 소절 {len(secs)}개)"]
        found = 0
        for title, body in secs:
            tb = tables(body)
            lines.append(f"\n## {title} — 표 {len(tb)}개")
            if not KEYS.search(title):
                continue
            for i, t in enumerate(tb[:8]):
                found += 1
                lines.append(f"\n[표 {i + 1}] {len(t)}행")
                lines += [" | ".join(r) for r in t[:25]]
        open(f"{OUT}/{code}.txt", "w", encoding="utf-8", newline="\n").write("\n".join(lines))
        print(f"{code}: {nm} · 소절 {[t for t, _ in secs]} · 관련 표 {found}개")
    print(f"DART 호출 {dart.CALLS}회")


if __name__ == "__main__":
    main()
