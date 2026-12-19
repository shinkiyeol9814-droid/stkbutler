"""
금융감독원 DART OpenAPI — 10년치 재무·배당·주식수·기업개요.

키 발급: https://opendart.fss.or.kr (무료, 하루 20,000회). 환경변수 DART_API_KEY.

호출을 아끼는 요령
- 다중회사 주요계정(fnlttMultiAcnt)은 한 번에 100개사를 받는다 → 전 종목·분기 1개 = 약 27회.
- 사업보고서의 전체 재무제표·배당은 당기/전기/전전기 3개년을 함께 준다
  → 2025, 2022, 2019, 2016 네 해만 부르면 2014~2025가 채워진다.
"""
import io
import os
import re
import threading
import time
import zipfile
import xml.etree.ElementTree as ET

import requests

BASE = "https://opendart.fss.or.kr/api"
REPRT = {1: "11013", 2: "11012", 3: "11014", 4: "11011"}   # 1분기, 반기, 3분기, 사업보고서
_TL = threading.local()       # 여러 스레드가 동시에 부르므로 스레드마다 세션 하나
_LOCK = threading.Lock()


def _session():
    if not hasattr(_TL, "s"):
        _TL.s = requests.Session()
    return _TL.s


class RateLimited(Exception):
    pass


def key():
    k = os.environ.get("DART_API_KEY", "").lstrip("\ufeff").strip()
    if not k:
        raise RuntimeError("DART_API_KEY 환경변수가 없습니다")
    return k


CALLS = 0   # 이번 실행에서 부른 횟수 (하루 한도 관리용)


def _get(path, **params):
    global CALLS
    params["crtfc_key"] = key()
    for i in range(3):
        try:
            r = _session().get(f"{BASE}/{path}", params=params, timeout=60)
            with _LOCK:
                CALLS += 1
            if r.status_code == 200:
                break
        except Exception:
            pass
        time.sleep(1 + i)
    else:
        raise RuntimeError(f"DART {path} 실패")
    if path.endswith(".xml"):
        return r.content
    j = r.json()
    st = j.get("status")
    if st == "020":
        raise RateLimited(j.get("message"))
    if st == "013":          # 조회된 데이터 없음
        return []
    if st != "000":
        raise RuntimeError(f"DART {path} {st} {j.get('message')}")
    return j.get("list") or j


def amt(s):
    if s in (None, "", "-"):
        return None
    try:
        return float(str(s).replace(",", ""))
    except ValueError:
        return None


# ---------------------------------------------------------------- 고유번호
def corp_codes():
    """{stock_code: corp_code} — 상장사만."""
    z = zipfile.ZipFile(io.BytesIO(_get("corpCode.xml")))
    root = ET.fromstring(z.read(z.namelist()[0]))
    out = {}
    for el in root.iter("list"):
        sc = (el.findtext("stock_code") or "").strip()
        if sc:
            out[sc] = el.findtext("corp_code").strip()
    return out


# ---------------------------------------------------------------- 주요계정 (분기, 100개사 단위)
MAIN_ACCOUNTS = {
    "매출액": "revenue", "영업이익": "op", "당기순이익": "np",
    "자산총계": "assets", "부채총계": "liabilities", "자본총계": "equity",
    "유동자산": "cur_assets", "유동부채": "cur_liab", "이익잉여금": "retained",
}


def _acct(nm):
    """계정명 정규화 — 분기·반기 보고서는 '분기순이익(손실)'·'반기순이익(손실)'처럼 이름이 다르다.
    (2026-12-12: 이걸 못 읽어 분기 순이익이 통째로 비어 PER·ROE·순이익률이 안 나왔다)"""
    n = re.sub(r"\s|\(손실\)", "", nm or "")
    return re.sub(r"^(분기|반기)순이익", "당기순이익", n)


def multi_main(corp_list, year, q):
    """corp_list(최대 100)의 year년 q분기 보고서 주요계정.
    반환 {corp_code: {fs, revenue, op, np, ..., *_cum}} — 연결(CFS) 우선, 없으면 별도(OFS).
    손익은 보고서의 '당기(3개월)' 값, *_cum은 누적. 사업보고서(q=4)는 연간 값."""
    rows = _get("fnlttMultiAcnt.json", corp_code=",".join(corp_list), bsns_year=str(year), reprt_code=REPRT[q])
    by = {}
    for r in rows if isinstance(rows, list) else []:
        k = MAIN_ACCOUNTS.get(_acct(r.get("account_nm")))
        if not k:
            continue
        d = by.setdefault(r["corp_code"], {}).setdefault(r.get("fs_div"), {})
        d[k] = amt(r.get("thstrm_amount"))
        if r.get("sj_div") == "IS":
            d[k + "_cum"] = amt(r.get("thstrm_add_amount")) or d[k]
    out = {}
    for cc, fs in by.items():
        pick = "CFS" if "CFS" in fs else "OFS"
        out[cc] = {"fs": pick, **fs[pick]}
    return out


# ---------------------------------------------------------------- 전체 재무제표 (사업보고서, 3개년)
FULL_IDS = {
    "ifrs-full_Revenue": "revenue",
    "ifrs-full_CostOfSales": "cogs",
    "dart_TotalSellingGeneralAdministrativeExpenses": "sga",
    "dart_OperatingIncomeLoss": "op",
    "ifrs-full_ProfitLoss": "np",
    "ifrs-full_ProfitLossAttributableToOwnersOfParent": "np_ctrl",
    "ifrs-full_Assets": "assets",
    "ifrs-full_Liabilities": "liabilities",
    "ifrs-full_Equity": "equity",
    "ifrs-full_EquityAttributableToOwnersOfParent": "equity_ctrl",
    "ifrs-full_CashAndCashEquivalents": "cash",
    "ifrs-full_CashFlowsFromUsedInOperatingActivities": "cfo",
    "ifrs-full_CashFlowsFromUsedInInvestingActivities": "cfi",
    "ifrs-full_CashFlowsFromUsedInFinancingActivities": "cff",
    "ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities": "capex",   # 실측 ID (2026-12-12)
    "ifrs-full_PurchaseOfPropertyPlantAndEquipment": "capex",
    "ifrs-full_DividendsPaidClassifiedAsFinancingActivities": "div_paid",
    "dart_AcquisitionOfTreasuryShares": "buyback",                 # 현금흐름표 '자기주식의 취득'
    "ifrs-full_PaymentsToAcquireOrRedeemEntitysShares": "buyback",
    # 2026-12-12 추가 (fv=2) — 손익·재무상태·현금흐름 표와 안정성·효율성 지표용
    "ifrs-full_GrossProfit": "gp",
    "ifrs-full_FinanceIncome": "fin_inc",
    "ifrs-full_FinanceCosts": "fin_cost",
    "ifrs-full_ProfitLossBeforeTax": "pretax",
    "ifrs-full_IncomeTaxExpenseContinuingOperations": "tax",
    "ifrs-full_CurrentAssets": "cur_assets",
    "ifrs-full_ShorttermDepositsNotClassifiedAsCashEquivalents": "st_fin",
    "dart_ShortTermDepositsNotClassifiedAsCashEquivalents": "st_fin",
    "ifrs-full_OtherCurrentFinancialAssets": "st_fin",
    "ifrs-full_CurrentTradeReceivables": "recv",
    "dart_ShortTermTradeReceivable": "recv",
    "ifrs-full_TradeAndOtherCurrentReceivables": "recv",
    "ifrs-full_Inventories": "inv",
    "ifrs-full_NoncurrentAssets": "ncur_assets",
    "ifrs-full_PropertyPlantAndEquipment": "ppe",
    "ifrs-full_IntangibleAssetsOtherThanGoodwill": "intang",
    "ifrs-full_IntangibleAssetsAndGoodwill": "intang",
    "ifrs-full_CurrentLiabilities": "cur_liab",
    "ifrs-full_NoncurrentLiabilities": "ncur_liab",
    "ifrs-full_ShorttermBorrowings": "borrow_st",
    "ifrs-full_CurrentPortionOfLongtermBorrowings": "borrow_cl",
    "ifrs-full_CurrentBondsIssuedAndCurrentPortionOfNoncurrentBondsIssued": "borrow_cl",
    "ifrs-full_NoncurrentPortionOfNoncurrentBondsIssued": "bonds",
    "dart_BondsIssued": "bonds",
    "ifrs-full_NoncurrentPortionOfNoncurrentLoansReceived": "borrow_lt",
    "dart_LongTermBorrowingsGross": "borrow_lt",
    "ifrs-full_LongtermBorrowings": "borrow_lt",
    "ifrs-full_RetainedEarnings": "retained",
    "ifrs-full_AdjustmentsForDepreciationExpense": "dep",
    "ifrs-full_DepreciationExpense": "dep",
    "ifrs-full_AdjustmentsForAmortisationExpense": "amort",
    "ifrs-full_AmortisationExpense": "amort",
    "ifrs-full_PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities": "capex_int",
    "ifrs-full_PurchaseOfIntangibleAssets": "capex_int",
    # 2026-12-14 추가 (fv=3) — 기타손익·지분법, 자산 배치, 순운전자본·현금회전일수
    "ifrs-full_ShareOfProfitLossOfAssociatesAndJointVenturesAccountedForUsingEquityMethod": "equity_inc",
    "dart_OtherGains": "oth_inc",
    "ifrs-full_OtherIncome": "oth_inc",
    "dart_OtherLosses": "oth_cost",
    "ifrs-full_OtherExpenseByFunction": "oth_cost",
    "ifrs-full_InvestmentProperty": "inv_prop",
    "ifrs-full_InvestmentsInAssociatesAccountedForUsingEquityMethod": "assoc",
    "ifrs-full_InvestmentAccountedForUsingEquityMethod": "assoc",
    "ifrs-full_InvestmentsInSubsidiariesJointVenturesAndAssociates": "assoc",
    "ifrs-full_Goodwill": "goodwill",
    "ifrs-full_TradeAndOtherCurrentPayablesToTradeSuppliers": "payable",     # 실측: 대부분 회사의 '매입채무'
    "ifrs-full_TradeAndOtherCurrentPayables": "payable",
    "dart_ShortTermTradePayables": "payable",
    "ifrs-full_CurrentTradePayables": "payable",
}
# 표준계정코드를 안 쓰는 줄('-표준계정코드 미사용-')은 이름으로 (재무상태표만)
FULL_NAMES = {"단기차입금": "borrow_st", "유동성장기차입금": "borrow_cl", "유동성장기부채": "borrow_cl", "유동성사채": "borrow_cl",
              "장기차입금": "borrow_lt", "사채": "bonds", "단기금융상품": "st_fin", "단기금융자산": "st_fin",
              "매입채무": "payable", "매입채무및기타채무": "payable", "매입채무및기타유동채무": "payable",
              "투자부동산": "inv_prop", "관계기업투자": "assoc", "관계기업및공동기업투자": "assoc", "유형자산": "ppe"}
FULL_NAMES_IS = {"판매비와관리비": "sga", "판매비및관리비": "sga", "판매관리비": "sga"}
FULL_VER = 3      # FULL_IDS·FULL_NAMES를 늘리면 올린다 — dart_y의 fv가 낮은 줄은 다시 받는다(밤마다 종목당 기준 연도 하나씩)


def _full_key(r):
    """전체 재무제표 한 줄 → 우리 항목 이름(FULL_IDS, 재무상태표는 이름으로도)."""
    k = FULL_IDS.get(r.get("account_id"))
    if not k:                                     # 표준코드가 없거나, 있어도 모르는 코드(2026.06부터 유형자산 코드를 바꾼 회사들)
        k = (FULL_NAMES if r.get("sj_div") == "BS" else FULL_NAMES_IS if r.get("sj_div") in ("IS", "CIS") else {}).get(
            re.sub(r"\s", "", r.get("account_nm") or ""))
    return k


def full_quarter(corp_code, year, q, fs="CFS"):
    """1~3분기 보고서의 전체 재무제표 → {항목: 원}. 손익·현금흐름은 그 해 '누적', 재무상태표는 분기말 값.
    손익계산서는 thstrm_amount가 3개월, thstrm_add_amount가 누적이다. 현금흐름표는 thstrm_amount가 누적(add는 비어 있다)."""
    rows = _get("fnlttSinglAcntAll.json", corp_code=corp_code, bsns_year=str(year), reprt_code=REPRT[q], fs_div=fs)
    if not rows and fs == "CFS":
        return full_quarter(corp_code, year, q, "OFS")
    out = {}
    for r in rows if isinstance(rows, list) else []:
        k = _full_key(r)
        if not k or k in out:
            continue
        v = amt(r.get("thstrm_amount"))
        if r.get("sj_div") in ("IS", "CIS"):
            cum = amt(r.get("thstrm_add_amount"))
            v = cum if cum is not None else v if q == 1 else None      # 누적이 없으면 3개월 값을 누적으로 착각하지 않게 비운다
        if v is not None:
            out[k] = v
    return out


def full_annual(corp_code, year, fs="CFS"):
    """{year: {...}, year-1: {...}, year-2: {...}} — 사업보고서 전체 재무제표에서 FULL_IDS 항목."""
    rows = _get("fnlttSinglAcntAll.json", corp_code=corp_code, bsns_year=str(year),
                reprt_code="11011", fs_div=fs)
    if not rows and fs == "CFS":
        return full_annual(corp_code, year, "OFS")
    out = {year: {"fs": fs, "fv": FULL_VER}, year - 1: {"fs": fs, "fv": FULL_VER}, year - 2: {"fs": fs, "fv": FULL_VER}}
    for r in rows if isinstance(rows, list) else []:
        k = _full_key(r)
        if not k:
            continue
        for y, col in ((year, "thstrm_amount"), (year - 1, "frmtrm_amount"), (year - 2, "bfefrmtrm_amount")):
            v = amt(r.get(col))
            if v is not None and k not in out[y]:      # 같은 id가 여러 번 나오면 첫 번째(합계 행)
                out[y][k] = v
    return {y: d for y, d in out.items() if len(d) > 2}


# ---------------------------------------------------------------- 배당 (사업보고서, 3개년)
def dividends(corp_code, year):
    """{year: {dps, payout, yield, total}} — 보통주 기준."""
    rows = _get("alotMatter.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    out = {}
    for r in rows if isinstance(rows, list) else []:
        se = (r.get("se") or "").replace(" ", "")
        kind = (r.get("stock_knd") or "")
        k = None
        if se.startswith("주당현금배당금") and "우선" not in kind:
            k = "dps"
        elif se.startswith("(연결)현금배당성향") or (se.startswith("현금배당성향") and "payout" not in out.get(year, {})):
            k = "payout"
        elif se.startswith("현금배당수익률") and "우선" not in kind:
            k = "yield"
        elif se.startswith("현금배당금총액"):
            k = "total"            # 백만원
        if not k:
            continue
        for y, col in ((year, "thstrm"), (year - 1, "frmtrm"), (year - 2, "lwfr")):
            v = amt(r.get(col))
            if v is not None:
                out.setdefault(y, {}).setdefault(k, v)
    return out


# ---------------------------------------------------------------- 기업개요 / 주식수
def company(corp_code):
    j = _get("company.json", corp_code=corp_code)
    return {
        "corp_name": j.get("corp_name"), "ceo": j.get("ceo_nm"), "est_dt": j.get("est_dt"),
        "homepage": j.get("hm_url"), "address": j.get("adres"), "induty_code": j.get("induty_code"),
        "acc_mt": j.get("acc_mt"),
    }


def shares(corp_code, year):
    """보통주 발행주식수·자기주식수 (사업보고서 기준)."""
    rows = _get("stockTotqySttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    for r in rows if isinstance(rows, list) else []:
        if (r.get("se") or "").startswith("보통주"):
            return {"issued": amt(r.get("istc_totqy")), "treasury": amt(r.get("tesstk_co")),
                    "float": amt(r.get("distb_stock_co"))}
    return {}


def holders(corp_code, year):
    """최대주주 및 특수관계인 (사업보고서, 보통주) → (합계 지분율 %, [[이름, 관계, 주식수, 지분율 %]]) — 없으면 (None, [])."""
    rows = _get("hyslrSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    out, total = [], None
    for r in rows if isinstance(rows, list) else []:
        knd = re.sub(r"\s+", "", r.get("stock_knd") or "")
        if knd and "보통" not in knd and "의결권있는" not in knd:
            continue
        nm = re.sub(r"\s+", " ", r.get("nm") or "").strip()
        sh, rt = amt(r.get("trmend_posesn_stock_co")), amt(r.get("trmend_posesn_stock_qota_rt"))
        if nm.replace(" ", "") in ("계", "합계", "총계", "소계"):
            total = rt if total is None else total
            continue
        if nm and nm != "-" and (sh or rt):
            out.append([nm[:30], re.sub(r"\s+", "", r.get("relate") or "")[:12], sh, rt])
    if total is None and out:
        total = round(sum(x[3] or 0 for x in out), 2)
    out.sort(key=lambda x: -(x[3] or 0))
    return total, out[:20]


# ---------------------------------------------------------------- 직원·임원 (사업보고서)
def employees(corp_code, year):
    """직원 현황 합계 — {emp, emp_f, salary_total(원), salary_avg(원)} 또는 {}."""
    rows = _get("empSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code=REPRT[4])
    if not rows:
        return {}
    emp = emp_f = tot = 0.0
    for r in rows:
        n = amt(r.get("sm")) or 0
        emp += n
        if "여" in (r.get("sexdstn") or ""):
            emp_f += n
        tot += amt(r.get("fyer_salary_totamt")) or 0
    if not emp:
        return {}
    return {"emp": emp, "emp_f": emp_f, "salary_total": tot or None, "salary_avg": (tot / emp) if tot else None}


def executives(corp_code, year):
    """등기·미등기 임원 수."""
    rows = _get("exctvSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code=REPRT[4])
    return {"execs": float(len(rows))} if rows else {}


# ---------------------------------------------------------------- 주주·임원·자사주 (2026-12-14, 비교표 '중' 항목)
def _pct(s):
    return amt(str(s).replace("%", "")) if s not in (None, "") else None


def exec_pay(corp_code, year):
    """이사·감사 전체 보수지급금액(사업보고서) → {exec_n 명, exec_total 원, exec_avg 원} 또는 {}."""
    rows = _get("hmvAuditAllSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    for r in rows if isinstance(rows, list) else []:
        n, tot, avg = amt(r.get("nmpr")), amt(r.get("mendng_totamt")), amt(r.get("jan_avrg_mendng_am"))
        if n or tot:
            return {"exec_n": n, "exec_total": tot, "exec_avg": avg if avg is not None else (tot / n if tot and n else None)}
    return {}


def treasury_moves(corp_code, year):
    """자기주식 취득 및 처분 현황(사업보고서, 보통주) → {ts_begin, ts_acq, ts_disp, ts_burn, ts_end} 주 또는 {}.
    취득방법별 행과 '총계' 행이 함께 온다 — 총계가 있으면 그것, 없으면 '계'가 아닌 행의 합."""
    rows = _get("tesstkAcqsDspsSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    keys = (("ts_begin", "bsis_qy"), ("ts_acq", "change_qy_acqs"), ("ts_disp", "change_qy_dsps"),
            ("ts_burn", "change_qy_incnr"), ("ts_end", "trmend_qy"))
    tot, acc = None, {}
    for r in rows if isinstance(rows, list) else []:
        knd = re.sub(r"\s+", "", r.get("stock_knd") or "")
        if knd and "보통" not in knd:
            continue
        m = re.sub(r"\s+", "", "".join(r.get(k) or "" for k in ("acqs_mth1", "acqs_mth2", "acqs_mth3")))
        vals = {k: amt(r.get(c)) for k, c in keys}
        if "총계" in m:
            tot = vals
            break
        if "계" in m:
            continue
        for k, v in vals.items():
            if v is not None:
                acc[k] = acc.get(k, 0) + v
    out = tot or acc
    return {k: v for k, v in out.items() if v is not None} if out and any(out.values()) else {}


def minority(corp_code, year):
    """소액주주 현황(사업보고서) → {mr_holders 명, mr_holders_rate %, mr_shares_rate %} 또는 {}."""
    rows = _get("mrhlSttus.json", corp_code=corp_code, bsns_year=str(year), reprt_code="11011")
    for r in rows if isinstance(rows, list) else []:
        if "소액" in (r.get("se") or ""):
            d = {"mr_holders": amt(r.get("shrholdr_co")), "mr_holders_rate": _pct(r.get("shrholdr_rate")),
                 "mr_shares_rate": _pct(r.get("hold_stock_rate"))}
            return d if any(v is not None for v in d.values()) else {}
    return {}


def major_holders(corp_code):
    """주식등의 대량보유상황보고(5%) 전체 이력 → [[접수일, 보고자, 주식수, 지분율%, 증감 %p, 보고사유]] 오래된 순."""
    rows = _get("majorstock.json", corp_code=corp_code)
    out = []
    for r in rows if isinstance(rows, list) else []:
        out.append([(r.get("rcept_dt") or "").replace("-", ""), re.sub(r"\s+", " ", r.get("repror") or "").strip()[:30], amt(r.get("stkqy")),
                    _pct(r.get("stkrt")), _pct(r.get("stkrt_irds")), re.sub(r"\s+", " ", r.get("report_resn") or "").strip()[:40]])
    return sorted(out, key=lambda x: x[0])


def insiders(corp_code):
    """임원·주요주주 특정증권등 소유상황보고 전체 이력 → [[접수일, 보고자, 직위, 증감 주수, 보유 주수, 보유비율%]] 오래된 순.
    거래 단가는 이 API에 없다(화면은 그 달 월말 종가로 금액을 어림한다)."""
    rows = _get("elestock.json", corp_code=corp_code)
    out = []
    for r in rows if isinstance(rows, list) else []:
        pos = r.get("isu_exctv_ofcps") or ""
        if (r.get("isu_main_shrholdr") or "").strip() not in ("", "-"):
            pos = (pos + " " if pos not in ("", "-") else "") + (r.get("isu_main_shrholdr") or "").strip()
        out.append([(r.get("rcept_dt") or "").replace("-", ""), re.sub(r"\s+", " ", r.get("repror") or "").strip()[:20],
                    re.sub(r"\s+", " ", pos).strip()[:20], amt(r.get("sp_stock_lmp_irds_cnt")),
                    amt(r.get("sp_stock_lmp_cnt")), _pct(r.get("sp_stock_lmp_rate"))])
    return sorted(out, key=lambda x: x[0])


def treasury_decisions(corp_code, bgn, end):
    """자기주식 취득·처분·신탁계약 결정(주요사항보고서) → [[접수일, 종류, 주식수, 금액(원), 시작일, 종료일, 목적, 접수번호]]."""
    out = []
    for path, kind, qty, prc, b, e, pp in (
            ("tsstkAqDecsn.json", "취득", "aqpln_stk_ostk", "aqpln_prc_ostk", "aqexpd_bgd", "aqexpd_edd", "aq_pp"),
            ("tsstkDpDecsn.json", "처분", "dppln_stk_ostk", "dppln_prc_ostk", "dpprpd_bgd", "dpprpd_edd", "dp_pp"),
            ("tsstkAqTrctrCnsDecsn.json", "신탁계약", None, "ctr_prc", "ctr_pd_bgd", "ctr_pd_edd", "ctr_pp")):
        rows = _get(path, corp_code=corp_code, bgn_de=bgn, end_de=end)
        for r in rows if isinstance(rows, list) else []:
            rno = r.get("rcept_no") or ""
            out.append([rno[:8], kind, amt(r.get(qty)) if qty else None, amt(r.get(prc)),
                        _ymd(r.get(b)), _ymd(r.get(e)), re.sub(r"\s+", " ", r.get(pp) or "").strip()[:40], rno])
    return sorted(out, key=lambda x: x[0])


def _ymd(s):
    """'2026년 03월 02일' · '2026.03.02' · '2026-03-02' → '20260302' ('-'·빈칸은 '')."""
    d = re.findall(r"\d+", str(s or ""))
    if len(d) >= 3 and len(d[0]) == 4:
        return f"{d[0]}{int(d[1]):02d}{int(d[2]):02d}"
    if d and len(d[0]) == 8:
        return d[0]
    return ""
