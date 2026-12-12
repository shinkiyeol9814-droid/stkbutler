"""
사업정보 — 정기보고서(사업·반기·분기) 원문의 'II. 사업의 내용'에서 표를 뽑는다.

  - 부문별 매출(연간): 사업보고서 '매출 및 수주상황'(없으면 '주요 제품')의 첫 실적 표 — 제N기 열을 연도로 바꿔 억원으로
  - 수주잔고·가동률(보고서마다): 사용자의 Stockapp `dart_fin.py`(parse_backlog·parse_utilization) 로직을 옮겼다
  - 최근 보고서의 관련 표 원본(주요 제품 · 원재료 및 생산설비 · 매출 및 수주상황) — 화면에 표로 그대로 보인다

원문은 보고서 1건이 압축 400KB / 펼치면 6~10MB라 저장하지 않는다. 뽑은 결과만 biz 탭(종목당 한 줄 JSON)에 둔다.
원문은 한 번 나오면 바뀌지 않는다(정정은 새 접수번호) → 읽은 접수번호는 다시 받지 않는다.
"""
import html
import io
import re
import zipfile

from butler import dart

# ---------------------------------------------------------------- 원문
_TAG = re.compile(r"<[^>]+>")
_TABLE = re.compile(r"<TABLE\b.*?</TABLE>", re.S | re.I)
_TR = re.compile(r"<TR\b[^>]*>(.*?)</TR>", re.S | re.I)
_CELL = re.compile(r"<(TH|TD|TE|TU)\b([^>]*)>(.*?)</\1>", re.S | re.I)
_TITLE = re.compile(r"<TITLE[^>]*>(.*?)</TITLE>", re.S | re.I)


def document(rcept_no):
    """원문 XML 전체(본문 + 첨부를 이어 붙임 — 첫 파일이 본문이라는 보장이 없다)."""
    raw = dart._get("document.xml", rcept_no=rcept_no)
    if raw[:2] != b"PK":
        return None
    z = zipfile.ZipFile(io.BytesIO(raw))
    parts = []
    for n in sorted(z.namelist(), key=lambda n: -z.getinfo(n).file_size):
        b = z.read(n)
        try:
            parts.append(b.decode("utf-8"))
        except UnicodeDecodeError:
            parts.append(b.decode("euc-kr", errors="replace"))
    return "\n".join(parts)


def _txt(x):
    return re.sub(r"\s+", " ", html.unescape(_TAG.sub(" ", x))).strip()


def _attr(attrs, name):
    m = re.search(name + r'\s*=\s*"?(\d+)"?', attrs, re.I)
    return int(m.group(1)) if m else 1


def grid(block):
    """COLSPAN/ROWSPAN을 펼친 2차원 표."""
    out, carry = [], {}
    for rhtml in _TR.findall(block):
        row = {}
        for col in list(carry):
            t, rem = carry[col]
            row[col] = t
            if rem <= 1:
                del carry[col]
            else:
                carry[col] = [t, rem - 1]
        c = 0
        for _tag, attrs, inner in _CELL.findall(rhtml):
            while c in row:
                c += 1
            t = _txt(inner)
            cs, rs = _attr(attrs, "COLSPAN"), _attr(attrs, "ROWSPAN")
            for k in range(cs):
                row[c + k] = t
                if rs > 1:
                    carry[c + k] = [t, rs - 1]
            c += cs
        width = max(row) + 1 if row else 0
        out.append([row.get(i, "") for i in range(width)])
    return out


def num(x):
    """'1,234' '(1,234)' '△1,234' '-' → float | None"""
    x = (x or "").replace(",", "").replace(" ", "").strip()
    neg = x.startswith("(") and x.endswith(")")
    if neg:
        x = x[1:-1]
    if x.startswith("△") or x.startswith("▽"):
        neg, x = True, x[1:]
    if re.fullmatch(r"-?\d+(\.\d+)?", x):
        v = float(x)
        return -v if neg else v
    return None


_UNIT_RE = re.compile(r"단위\s*[:：]\s*([^\)<,\s]+)")
_UNIT_MULT = {"조원": 1e12, "십억원": 1e9, "억원": 1e8, "백만원": 1e6, "천원": 1e3, "원": 1.0}


def unit_mult(txt, pos):
    """표 바로 앞의 '(단위 : 백만원)' → (원 배수, 단위 글자)."""
    last = None
    for m in _UNIT_RE.finditer(txt[max(0, pos - 3000):pos]):
        last = m.group(1).strip()
    if not last:
        return None, None
    for k, v in _UNIT_MULT.items():
        if last.endswith(k):
            return v, last
    return None, last


# ---------------------------------------------------------------- 수주잔고 (Stockapp dart_fin.parse_backlog)
_BACKLOG_KW = re.compile(r"수주잔고|수주잔액|계약잔액")
_OPENING_KW = re.compile(r"기초|전기말|기시")       # 기초 잔액을 잡으면 추이가 일직선이 된다(HD현대중공업)
_TOTAL_KW = re.compile(r"^(합계|계|소계|총계)$")


def _pick_column(g):
    for i, row in enumerate(g):
        cols = [c for c, v in enumerate(row)
                if _BACKLOG_KW.search(v.replace(" ", "")) and not _OPENING_KW.search(v.replace(" ", ""))]
        if not cols:
            continue
        group = [cols[-1]]                         # 기초/기말이 나란히 있으면 기말이 뒤
        for c in reversed(cols[:-1]):
            if c == group[0] - 1 and row[c] == row[group[0]]:
                group.insert(0, c)
            else:
                break
        if i + 1 < len(g):                         # '수량/금액'으로 한 번 더 쪼개지는 양식
            money = [c for c in group if c < len(g[i + 1]) and "금액" in g[i + 1][c].replace(" ", "")]
            if money:
                return money[0], i + 2
        return group[-1], i + 1
    return None, None


def backlog(txt):
    """{total(억원), unit, items:[[이름, 억원]]} | None — 앞에 나온 표(사업의 내용, 전사 기준)를 쓴다."""
    for tm in _TABLE.finditer(txt):
        block = tm.group(0)
        if not _BACKLOG_KW.search(_txt(block)[:4000]):
            continue
        g = grid(block)
        col, start = _pick_column(g)
        if col is None:
            continue
        mult, unit = unit_mult(txt, tm.start())
        if mult is None:
            continue                               # 단위를 모르면 숫자에 의미가 없다
        total, acc, n, items = None, 0.0, 0, []
        for row in g[start:]:
            if col >= len(row):
                continue
            v = num(row[col])
            if v is None:
                continue
            first = (row[0] if row else "").replace(" ", "")
            if _TOTAL_KW.match(first):
                total = v
                break
            acc += v
            n += 1
            if row[0].strip():
                items.append([row[0].strip()[:40], round(v * mult / 1e8, 1)])
        if total is None and n:
            total = acc
        if total is None:
            continue
        if n and acc > 0 and not (acc * 0.5 <= total <= acc * 2.0):   # 합계 오타(삼성중공업 '323.129')
            total = acc
        return {"total": round(total * mult / 1e8, 1), "unit": unit, "items": items[:15]}
    return None


# ---------------------------------------------------------------- 가동률 (Stockapp dart_fin.parse_utilization)
_UTIL_KW = re.compile(r"가동률")
_UTIL_SENT = re.compile(r"평균\s*가동률\s*[=:]?\s*([\d.]+)\s*%")
_UTIL_OWNER = re.compile(r"([^\s|.,·]{2,30}?)\s*의\s*가동률은")


def _pct(x):
    x = (x or "").replace(",", "").replace(" ", "").strip()
    if not x.endswith("%"):
        return None
    try:
        return float(x[:-1])
    except ValueError:
        return None


def utilization(txt):
    """{rows:[[부문, %]], total} | None"""
    rows, total = [], None
    for tm in _TABLE.finditer(txt):
        block = tm.group(0)
        if not _UTIL_KW.search(_txt(block)[:3000]):
            continue
        g = grid(block)
        if len(g) < 2:
            continue
        hdr = col = None
        for i, row in enumerate(g):
            hits = [c for c, v in enumerate(row) if _UTIL_KW.search(v.replace(" ", ""))]
            if hits:
                hdr, col = i, hits[-1]
        if hdr is None:
            continue
        for row in g[hdr + 1:]:                    # 표가 여럿이면 모두 합친다(삼성전자: DX는 대수, DS는 시간)
            if col >= len(row):
                continue
            v = _pct(row[col])
            if v is None:
                continue
            parts = []
            for c in range(min(col, len(row))):
                cell = (row[c] or "").strip()
                if not cell or re.search(r"\d", cell):
                    break
                if not parts or parts[-1] != cell:
                    parts.append(cell)
            label = " · ".join(parts[:3]) or "-"
            if _TOTAL_KW.match(label.replace(" ", "")):
                total = v if total is None else total
                continue
            if not any(x[0] == label for x in rows):
                rows.append([label[:40], v])
    if rows or total is not None:
        return {"rows": rows[:15], "total": total}
    plain = re.sub(r"\s+", " ", _TAG.sub(" ", txt))     # 서술형(한화오션 '평균가동률 = 100.0%')
    out = []
    for m in _UTIL_SENT.finditer(plain):
        try:
            v = float(m.group(1))
        except ValueError:
            continue
        if not 0 < v <= 200:
            continue
        owners = _UTIL_OWNER.findall(plain[max(0, m.start() - 600):m.start()])
        label = re.sub(r"^[A-Za-z/]{1,4}(?=[가-힣])", "", owners[-1].strip()) if owners else "전사"
        if not any(x[0] == label for x in out):
            out.append([label[:40], v])
    return {"rows": out[:15], "total": None} if out else None


# ---------------------------------------------------------------- 사업의 내용 소절
SEC_KEEP = re.compile(r"주요\s*제품|원재료|생산|매출|수주")


def sections(txt):
    """'사업의 내용' 장의 소절 [(제목, 본문, 본문 시작 위치)]."""
    m = re.search(r"<TITLE[^>]*>\s*I{1,2}\.\s*사업의\s*내용\s*</TITLE>", txt)
    if not m:
        return []
    end = re.search(r"<TITLE[^>]*>\s*III\.", txt[m.end():])
    stop = m.end() + end.start() if end else len(txt)
    out, title, pos = [], None, m.end()
    for t in _TITLE.finditer(txt, m.end(), stop):
        if title is not None:
            out.append((title, txt[pos:t.start()], pos))
        title, pos = _txt(t.group(1)), t.end()
    if title is not None:
        out.append((title, txt[pos:stop], pos))
    return out


def _short(title):
    return re.sub(r"^\d+\.\s*|\([^)]*\)", "", title).strip()


def tables(txt, max_rows=30, max_chars=30000):
    """관련 소절의 표 원본 [{s:소절, u:단위, r:[[셀...]], n:주석}] — 1행짜리 '(단위 : …)'·'※ …' 표는 앞뒤 표에 붙인다."""
    out, size = [], 0
    for title, body, base in sections(txt):
        if not SEC_KEEP.search(title):
            continue
        unit = None
        for tm in _TABLE.finditer(body):
            g = [[c[:60] for c in r] for r in grid(tm.group(0)) if any(c.strip() for c in r)]
            if not g:
                continue
            flat = " ".join(" ".join(r) for r in g)
            if len(g) == 1 and _UNIT_RE.search(flat) and len(flat) < 80:
                unit = _UNIT_RE.search(flat).group(1)
                continue
            if len(g) <= 2 and flat.lstrip().startswith("※"):
                if out:
                    out[-1]["n"] = (out[-1].get("n", "") + " " + flat[:300]).strip()
                continue
            if len(g) < 2:
                continue
            # 병합 셀을 펼치면 같은 값이 옆 칸에 반복된다 → 한 줄 안의 연속 중복을 접는다
            g = [[c for i, c in enumerate(r) if i == 0 or c != r[i - 1]] for r in g][:max_rows]
            t = {"s": _short(title), "u": unit, "r": g}
            size += len(str(t))
            if size > max_chars:
                return out
            out.append(t)
            unit = None
    return out


# ---------------------------------------------------------------- 부문별 매출 (연간)
_PERIOD = re.compile(r"^(제\s*\d+\s*기|\d{4}\s*년?|당\s*기|전\s*기|전\s*전\s*기)")


def _col_year(label, i, fy):
    m = re.search(r"(20\d{2}|19\d{2})", label)
    if m:
        return int(m.group(1))
    return fy - i


def _name(x):
    """'해 양플 랜 트' '합 계' 처럼 글자 사이에 낀 공백을 뺀다('DX 부문'은 그대로)."""
    return re.sub(r"(?<=[가-힣])\s+(?=[가-힣])", "", x.strip())


def segments(txt, fy):
    """사업보고서 → {name: {year: 억원}} 의 순서 있는 목록 [[이름, {연도: 값}]], 합계 행은 '합계'로."""
    secs = sections(txt)
    order = [s for s in secs if re.search(r"매출", s[0])] + [s for s in secs if re.search(r"주요\s*제품", s[0])]
    for title, body, base in order:
        for tm in _TABLE.finditer(body):
            g = grid(tm.group(0))
            if len(g) < 3:
                continue
            hi = next((i for i, r in enumerate(g[:4]) if sum(1 for c in r if _PERIOD.match(c.replace(" ", ""))) >= 2), None)
            if hi is None:
                continue
            hdr = g[hi]
            pcols = [c for c, v in enumerate(hdr) if _PERIOD.match(v.replace(" ", ""))]
            # 같은 기간이 '수량/금액'으로 쪼개진 표는 건너뛴다(금액 열을 고르기 어렵다)
            if len({hdr[c] for c in pcols}) != len(pcols):
                continue
            mult, _ = unit_mult(body, tm.start())
            if mult is None:
                continue
            years = {c: _col_year(hdr[c], i, fy) for i, c in enumerate(pcols)}
            cand = []
            for r in g[hi + 1:]:
                vals = {years[c]: round(num(r[c]) * mult / 1e8, 1) for c in pcols if c < len(r) and num(r[c]) is not None}
                lead = [_name(x) for x in r[:pcols[0]] if x.strip() and num(x) is None]
                if vals and lead:
                    cand.append((lead, vals))
            count = {}
            for lead, _ in cand:
                count[lead[0]] = count.get(lead[0], 0) + 1
            rows = []
            for lead, vals in cand:
                name = lead[0]
                if _TOTAL_KW.match(name.replace(" ", "")) or name.replace(" ", "") in ("합계", "총합계", "매출합계"):
                    rows.append(["합계", vals])
                elif count[name] > 1 and len(lead) > 1:     # 같은 부문이 여러 줄(품목별) → '부문 · 품목'
                    rows.append([f"{name} · {lead[-1][:24]}"[:48], vals])
                else:
                    rows.append([name[:40], vals])
            subt = [r for r in rows if r[0].endswith(" · 합계") or r[0].endswith(" · 소계")]
            if len(subt) >= 2:                       # 부문마다 수출·내수·합계 줄이 있는 표 → 부문 합계만
                tot = [r for r in rows if r[0] == "합계"]
                rows = [[r[0].rsplit(" · ", 1)[0], r[1]] for r in subt] + tot[-1:]
            tot = [r for r in rows if r[0] == "합계"]
            if len(tot) > 1:                          # 합계가 수출·내수·합계로 여러 줄이면 마지막 줄만
                rows = [r for r in rows if r[0] != "합계"] + tot[-1:]
            if len(rows) >= 2:
                return rows[:20]
    return None


# ---------------------------------------------------------------- 보고서 목록 · 종목 하나 수집
_PNM = re.compile(r"(사업|반기|분기)보고서\s*\((\d{4})\.(\d{2})\)")


def report_list(corp_code, bgn="20150101", end=None):
    """정기보고서 [{rcept_no, period:'YYYY.MM', annual, nm, dt}] 최신순 — 정정이 있으면 늦게 낸 것만."""
    from datetime import date
    rows = dart._get("list.json", corp_code=corp_code, bgn_de=bgn, end_de=end or date.today().strftime("%Y%m%d"),
                     pblntf_ty="A", page_count="100")
    latest = {}
    for x in sorted(rows if isinstance(rows, list) else [], key=lambda z: z.get("rcept_dt", "")):
        r = parse_name(x.get("report_nm", ""))
        if r:
            latest[r["period"]] = {**r, "rcept_no": x["rcept_no"], "dt": x.get("rcept_dt", "")}
    return sorted(latest.values(), key=lambda z: z["period"], reverse=True)


def parse_name(nm):
    m = _PNM.search(nm or "")
    if not m:
        return None
    return {"period": f"{m.group(2)}.{m.group(3)}", "annual": m.group(1) == "사업", "nm": re.sub(r"\s+", " ", nm).strip()}


def parse_report(rep, with_tables):
    """보고서 하나 → {bl, ut, seg?, T?}. 원문이 없으면 None."""
    txt = document(rep["rcept_no"])
    if not txt:
        return None
    out = {"bl": backlog(txt), "ut": utilization(txt)}
    if rep["annual"]:
        out["seg"] = segments(txt, int(rep["period"][:4]))
    if with_tables:
        out["T"] = tables(txt)
    return out


def merge(obj, rep, got, keep=12):
    """종목 묶음(obj)에 보고서 하나의 결과를 넣는다. 같은 기간은 새 접수번호가 이긴다."""
    p = rep["period"]
    obj.setdefault("src", {})[rep["rcept_no"]] = p
    for k in ("bl", "ut"):
        d = obj.setdefault(k, {})
        if got.get(k):
            d[p] = got[k]
        else:
            d.pop(p, None)
        for old in sorted(d)[:-keep]:
            d.pop(old)
    if rep["annual"] and got.get("seg"):
        s = obj.setdefault("seg", {})
        s[p[:4]] = got["seg"]
        for old in sorted(s)[:-5]:
            s.pop(old)
    if got.get("T") is not None and p >= (obj.get("T") or {}).get("p", ""):
        obj["T"] = {"p": p, "nm": rep["nm"], "rno": rep["rcept_no"], "t": got["T"]}
    return obj


def want_reports(reps, recent=8, anchors=3):
    """받을 보고서: 최근 recent건(분기 추이) + 그보다 오래된 사업보고서는 3년 간격 anchors건(한 건에 3개년이 있다)."""
    pick = reps[:recent]
    annual = [r for r in reps if r["annual"]]
    if annual:
        if annual[0] not in pick:                   # 최신 사업보고서는 늘 받는다(부문 매출 3개년)
            pick.append(annual[0])
        fy = int(annual[0]["period"][:4])
        for k in range(1, anchors + 1):
            a = next((r for r in annual if int(r["period"][:4]) == fy - 3 * k), None)
            if a and a not in pick:
                pick.append(a)
    return pick
