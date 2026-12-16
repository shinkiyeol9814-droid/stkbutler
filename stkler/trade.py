"""
수출실적 — 관세청 품목별 수출입실적(data.go.kr, 키 DATA_GO_KR_KEY).

품목(HS 10자리) ↔ 관련 상장종목 연결은 stkler/trade_items.py(사용자의 stockapp2 카탈로그를 옮긴 것).
이 값은 **그 회사의 실적이 아니라 국가 전체의 해당 품목 수출**이다 — 화면에도 그렇게 적는다.

API에서 알아낸 것 (stockapp2 ui_trade.py에서 옮김)
- 조회 기간은 1년 이내만(strtYymm~endYymm). 1년 안이면 월별 행을 한 번에 준다.
- 응답에 집계 행이 섞인다: hsCode가 "-"(10자리 아님), year가 "총계" → 안 거르면 합계가 2배.
- 초당 요청 한도가 있어 한꺼번에 쏘면 429 — 잠깐 쉬고 다시.
- year는 "2026.07" 꼴, 금액 expDlr(달러), 중량 expWgt(kg).
"""
import os
import time
import xml.etree.ElementTree as ET

import requests
from requests.adapters import HTTPAdapter

from stkler.trade_items import TRADE_ITEMS

URL = "https://apis.data.go.kr/1220000/Itemtrade/getItemtradeList"
_HTTP = requests.Session()
_HTTP.mount("https://", HTTPAdapter(pool_connections=4, pool_maxsize=8))
CALLS = 0
GAP = 0.25          # 호출 사이 쉬는 초
GIVE_UP = 5         # 연결 실패가 이만큼 연달아 나면 서버 장애로 보고 나머지는 부르지 않는다(2026-12-16: 234회가 30초씩 기다려 2시간)


def key():
    return os.environ.get("DATA_GO_KR_KEY", "").strip().lstrip("﻿")


def items():
    """[(테마, 품목명, [HS…], [종목명…])]"""
    return [(th, nm, hs, [s.strip() for s in who.split("/") if s.strip()])
            for th, d in TRADE_ITEMS.items() for nm, (hs, who) in d.items()]


def all_codes():
    return sorted({h for _, _, hs, _ in items() for h in hs})


def fetch(hs, a, b):
    """HS 하나의 [a, b](YYYYMM, 1년 이내) 월별 → {YYYYMM: [달러, kg]}"""
    global CALLS
    # 💡 초당 한도가 빡빡하다(2026-12-12 실측: 4개 동시 → 2,450회 중 280회가 재시도 끝에도 429).
    # 그래서 하나씩, 호출 사이 GAP초 쉬고, 429면 길게(stockapp2 실측: 20초 뒤 정상) 기다린다.
    for wait in (2, 5, 15, 30, None):
        time.sleep(GAP)
        CALLS += 1
        r = _HTTP.get(URL, params={"serviceKey": key(), "strtYymm": a, "endYymm": b,
                                   "hsSgn": hs, "numOfRows": 9999, "pageNo": 1}, timeout=30)
        if r.status_code != 429 or wait is None:
            break
        time.sleep(wait)
    if r.status_code != 200:            # ⚠️ requests의 HTTPError 문구엔 serviceKey가 든 URL이 찍힌다 — 공개 리포의 Actions 로그에 남으면 안 된다
        raise RuntimeError(f"HTTP {r.status_code}")
    root = ET.fromstring(r.text)
    code = (root.findtext(".//resultCode") or "").strip()
    if code and code not in ("00", "000"):
        raise RuntimeError(f"관세청 {code} {root.findtext('.//resultMsg')}")
    out = {}
    for it in root.findall(".//item"):
        ym = (it.findtext("year") or "").strip()
        h = (it.findtext("hsCode") or it.findtext("hsCd") or "").strip()
        if "." not in ym or len(h) != 10:
            continue
        num = lambda t: float((it.findtext(t) or "0").replace(",", "") or 0)
        row = out.setdefault(ym.replace(".", ""), [0.0, 0.0])
        row[0] += num("expDlr")
        row[1] += num("expWgt")
    return out


def windows(a, b):
    """YYYYMM a~b를 12개월 이하 창으로."""
    ms = []
    y, m = int(a[:4]), int(a[4:])
    while f"{y}{m:02d}" <= b:
        ms.append(f"{y}{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return [(ms[i], ms[min(i + 11, len(ms) - 1)]) for i in range(0, len(ms), 12)]


def collect(codes, a, b):
    """여러 HS × 기간 → [{hs, ym, usd, kg}] — 하나씩 부른다(초당 한도). 실패한 것은 건너뛰고 (rows, 실패 목록).
    연결이 GIVE_UP번 연달아 안 되면 나머지는 부르지 않고 실패 목록에만 넣는다(다음 날 다시 받는다)."""
    rows, fail, down = [], [], 0
    for h in codes:
        for x, y in windows(a, b):
            if down >= GIVE_UP:
                fail.append((h, x, "건너뜀(연결 안 됨)"))
                continue
            try:
                got = fetch(h, x, y)
                down = 0
            except Exception as e:
                down = down + 1 if isinstance(e, (requests.ConnectionError, requests.Timeout)) else 0
                fail.append((h, x, str(e)[:80].split("?")[0]))
                continue
            for ym, (usd, kg) in got.items():
                rows.append({"hs": h, "ym": ym, "usd": round(usd), "kg": round(kg)})
    return rows, fail
