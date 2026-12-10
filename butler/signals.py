"""
투자신호 — 숫자로 확인되는 사실만 규칙으로 뽑는다(전망·해석은 넣지 않는다).

입력: build.py의 종목 묶음(obj), 스크리너 행(sr). 출력: [{type, text, v}] — v는 정렬용 크기.
"""


def _t(tbl):
    return [dict(zip(tbl["k"], r)) for r in tbl.get("d", [])]


def _eok(v):
    a = abs(v)
    return f"{v / 10000:,.1f}조" if a >= 10000 else f"{v:,.0f}억"


def _lab(p):
    return f"{p[2:4]}년 {int(p[4:]) // 3}분기"


def signals(obj, sr):
    out = []
    Q = [q for q in _t(obj["Q"]) if q.get("op") is not None]
    if len(Q) >= 8:
        last, prev = Q[-1], Q[:-1]
        mx = max(q["op"] for q in prev)
        if last["op"] > 0 and last["op"] > mx:
            out.append({"type": "분기 최대 영업이익", "v": last["op"],
                        "text": f"{_lab(last['p'])} 영업이익 {_eok(last['op'])} — 직전 최대 {_eok(mx)}를 넘었습니다"})
        yo = next((q for q in prev if q["p"] == f"{int(last['p'][:4]) - 1}{last['p'][4:]}"), None)
        if yo and yo["op"] < 0 < last["op"]:
            out.append({"type": "흑자 전환", "v": last["op"],
                        "text": f"{_lab(last['p'])} 영업이익 {_eok(last['op'])} (전년 같은 분기 {_eok(yo['op'])})"})
        if yo and yo["op"] > 0 > last["op"]:
            out.append({"type": "적자 전환", "v": -last["op"],
                        "text": f"{_lab(last['p'])} 영업손실 {_eok(last['op'])} (전년 같은 분기 {_eok(yo['op'])})"})
    # 실적 서프라이즈: 같은 분기의 마지막 컨센서스(영업이익)와 실제 값
    if Q and obj.get("CH"):
        last = Q[-1]
        est = [c for c in obj["CH"] if str(c[1]) == last["p"] and c[2]]
        if est:
            e = est[-1][2]
            if e > 0:
                gap = (last["op"] / e - 1) * 100
                if abs(gap) >= 10:
                    out.append({"type": "실적 서프라이즈" if gap > 0 else "실적 쇼크", "v": abs(gap),
                                "text": f"{_lab(last['p'])} 영업이익 {_eok(last['op'])} — 컨센서스 {_eok(e)} 대비 {gap:+.0f}%"})
    rg, og = sr.get("rev_g"), sr.get("op_g")
    if rg is not None and rg >= 30 and (og or 0) >= 30:
        out.append({"type": "고성장", "v": rg, "text": f"최근 4개 분기 매출 {rg:+.0f}%, 영업이익 {og:+.0f}% (1년 전 대비)"})
    Y = [y for y in _t(obj["Y"]) if y.get("dps")]
    if len(Y) >= 3:
        n = 1
        for a, b in zip(Y[::-1], Y[-2::-1]):
            if a["y"] - b["y"] == 1 and a["dps"] > b["dps"]:
                n += 1
            else:
                break
        if n >= 3:
            out.append({"type": "배당 연속 증가", "v": n, "text": f"{n - 1}년 연속 주당배당금 증가 (최근 {Y[-1]['dps']:,.0f}원)"})
    hg = sr.get("hi52_gap")
    if hg is not None and hg >= -2 and (sr.get("mktcap") or 0) >= 1000:
        out.append({"type": "52주 신고가 근접", "v": hg, "text": f"52주 최고가 대비 {hg:+.1f}%"})
    roe, pbr = sr.get("roe"), sr.get("pbr")
    if roe is not None and pbr is not None and roe >= 15 and 0 < pbr <= 1:
        out.append({"type": "고ROE 저PBR", "v": roe, "text": f"ROE {roe:.1f}% · PBR {pbr:.2f}배"})
    nr = sr.get("netcash_r")
    if nr is not None and nr >= 50:
        out.append({"type": "순현금 > 시총 절반", "v": nr, "text": f"(현금 − 부채총계)가 시가총액의 {nr:.0f}%"})
    # 목표주가 상향: 컨센서스 이력에서 한 달 전보다 10% 이상
    tp = [(c[0], c[4]) for c in obj.get("CH", []) if c[4]]
    if len(tp) >= 2:
        d_last, t_last = tp[-1]
        older = [t for d, t in tp if d < d_last]
        if older and t_last >= older[-1] * 1.1:
            out.append({"type": "목표주가 상향", "v": (t_last / older[-1] - 1) * 100,
                        "text": f"컨센서스 목표주가 {older[-1]:,.0f}원 → {t_last:,.0f}원"})
    return out
