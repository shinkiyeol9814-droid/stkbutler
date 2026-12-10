// 스크리너 — screen 탭(종목당 한 행, butler/screen.py)을 한 번 읽어 브라우저에서 거른다.
// 필터 = { k: 지표 키, min, max }. 같은 지표는 하나만. 조건은 모두 AND.
(() => {
  "use strict";

  // 단위: eok(억원) won(원) pct(%) x(배) n(숫자) cnt(명·회) man(만원)
  // presets: [표시, min, max] — null은 제한 없음
  const P = {
    cap: [["1,000억 이상", 1000, null], ["1조 이상", 10000, null], ["10조 이상", 100000, null], ["1,000억 미만", null, 1000]],
    eokBig: [["0 이상(흑자)", 0, null], ["1,000억 이상", 1000, null], ["1조 이상", 10000, null], ["0 미만(적자)", null, 0]],
    margin: [["0% 이상", 0, null], ["10% 이상", 10, null], ["20% 이상", 20, null], ["30% 이상", 30, null]],
    roe: [["10% 이상", 10, null], ["15% 이상", 15, null], ["20% 이상", 20, null], ["0% 미만", null, 0]],
    growth: [["0% 이상", 0, null], ["20% 이상", 20, null], ["50% 이상", 50, null], ["100% 이상", 100, null], ["감소", null, 0]],
    per: [["5배 이하", 0, 5], ["10배 이하", 0, 10], ["15배 이하", 0, 15], ["30배 이상", 30, null]],
    pbr: [["0.5배 이하", 0, 0.5], ["1배 이하", 0, 1], ["2배 이하", 0, 2], ["3배 이상", 3, null]],
    mult: [["1배 이하", 0, 1], ["3배 이하", 0, 3], ["10배 이하", 0, 10]],
    debt: [["50% 이하", null, 50], ["100% 이하", null, 100], ["200% 이상", 200, null]],
    ratio: [["1% 이상", 1, null], ["5% 이상", 5, null], ["10% 이상", 10, null]],
    yield: [["2% 이상", 2, null], ["3% 이상", 3, null], ["5% 이상", 5, null]],
    ret: [["+10% 이상", 10, null], ["+30% 이상", 30, null], ["-10% 이하", null, -10], ["-30% 이하", null, -30]],
    price: [["1만원 이하", null, 10000], ["5만원 이하", null, 50000], ["10만원 이상", 100000, null]],
    upside: [["10% 이상", 10, null], ["30% 이상", 30, null], ["50% 이상", 50, null]],
    emp: [["100명 이상", 100, null], ["1,000명 이상", 1000, null], ["1만명 이상", 10000, null]],
    salary: [["5천만원 이상", 5000, null], ["8천만원 이상", 8000, null], ["1억 이상", 10000, null]],
    years: [["3년 이상", 3, null], ["5년 이상", 5, null], ["10년 이상", 10, null]],
    yes: [["있음", 1, null], ["없음", null, 0]],
  };

  const M = [
    // 기본정보
    ["sector", "기본정보", "분류", "업종(네이버)", "cat", []],
    ["mktcap", "기본정보", "규모", "시가총액", "eok", P.cap],
    // 사업정보 (DART 직원 현황)
    ["emp", "사업정보", "직원수", "전체 직원수", "cnt", P.emp],
    ["emp_f_r", "사업정보", "직원수", "여자직원 비율", "pct", P.ratio],
    ["emp_g", "사업정보", "직원수", "직원수 증가율", "pct", P.growth],
    ["salary_avg", "사업정보", "직원급여", "평균급여", "man", P.salary],
    ["rev_per_emp", "사업정보", "직원생산성", "1인당 매출액", "eok", [["5억 이상", 5, null], ["10억 이상", 10, null]]],
    ["op_per_emp", "사업정보", "직원생산성", "1인당 영업이익", "eok", [["0.5억 이상", 0.5, null], ["1억 이상", 1, null]]],
    ["execs", "사업정보", "임원정보", "전체 임원수", "cnt", [["10명 이상", 10, null], ["30명 이상", 30, null]]],
    // 재무정보 (TTM 또는 최근 분기말, 현금흐름은 최근 사업연도)
    ["rev", "재무정보", "손익계산서", "매출액(TTM)", "eok", [["1,000억 이상", 1000, null], ["1조 이상", 10000, null], ["10조 이상", 100000, null]]],
    ["gp", "재무정보", "손익계산서", "매출총이익(연간)", "eok", P.eokBig],
    ["op", "재무정보", "손익계산서", "영업이익(TTM)", "eok", P.eokBig],
    ["np", "재무정보", "손익계산서", "순이익(TTM)", "eok", P.eokBig],
    ["assets", "재무정보", "재무상태표", "자산총계", "eok", P.cap],
    ["equity", "재무정보", "재무상태표", "자본총계", "eok", P.cap],
    ["liab", "재무정보", "재무상태표", "부채총계", "eok", P.cap],
    ["netcash", "재무정보", "재무상태표", "현금 − 부채총계", "eok", [["0 이상(순현금)", 0, null]]],
    ["netcash_r", "재무정보", "재무상태표", "시총 대비 (현금 − 부채)", "pct", [["0% 이상", 0, null], ["30% 이상", 30, null], ["100% 이상", 100, null]]],
    ["cfo", "재무정보", "현금흐름표", "영업현금흐름", "eok", P.eokBig],
    ["capex", "재무정보", "현금흐름표", "자본지출(CAPEX)", "eok", [["100억 이상", 100, null], ["1,000억 이상", 1000, null]]],
    ["fcf", "재무정보", "현금흐름표", "잉여현금흐름(FCF)", "eok", P.eokBig],
    ["capex_r", "재무정보", "현금흐름표", "매출액 대비 CAPEX", "pct", [["5% 이하", null, 5], ["10% 이상", 10, null], ["20% 이상", 20, null]]],
    // 펀더멘탈
    ["roe", "펀더멘탈", "수익성", "ROE", "pct", P.roe],
    ["roa", "펀더멘탈", "수익성", "ROA", "pct", [["5% 이상", 5, null], ["10% 이상", 10, null]]],
    ["gpa", "펀더멘탈", "수익성", "GP/A", "pct", [["20% 이상", 20, null], ["30% 이상", 30, null]]],
    ["gpm", "펀더멘탈", "수익성", "매출총이익률", "pct", P.margin],
    ["opm", "펀더멘탈", "수익성", "영업이익률", "pct", P.margin],
    ["npm", "펀더멘탈", "수익성", "순이익률", "pct", P.margin],
    ["cogs_r", "펀더멘탈", "수익성", "매출원가율", "pct", [["50% 이하", null, 50], ["70% 이하", null, 70]]],
    ["sga_r", "펀더멘탈", "수익성", "판매관리비율", "pct", [["10% 이하", null, 10], ["20% 이하", null, 20]]],
    ["rev_g", "펀더멘탈", "성장성", "매출액 성장률(TTM YoY)", "pct", P.growth],
    ["gp_g", "펀더멘탈", "성장성", "매출총이익 성장률", "pct", P.growth],
    ["op_g", "펀더멘탈", "성장성", "영업이익 성장률", "pct", P.growth],
    ["np_g", "펀더멘탈", "성장성", "순이익 성장률", "pct", P.growth],
    ["eq_g", "펀더멘탈", "성장성", "자본 성장률", "pct", P.growth],
    ["debt_r", "펀더멘탈", "안정성", "부채비율", "pct", P.debt],
    ["cur_r", "펀더멘탈", "안정성", "유동비율", "pct", [["100% 이상", 100, null], ["150% 이상", 150, null], ["200% 이상", 200, null]]],
    // 밸류에이션
    ["per", "밸류에이션", "밸류지표", "PER", "x", P.per],
    ["pbr", "밸류에이션", "밸류지표", "PBR", "x", P.pbr],
    ["psr", "밸류에이션", "밸류지표", "PSR", "x", P.mult],
    ["por", "밸류에이션", "밸류지표", "POR", "x", P.per],
    ["pfcfr", "밸류에이션", "밸류지표", "PFCFR", "x", P.per],
    ["peg", "밸류에이션", "밸류지표", "PEG", "x", [["0.5 이하", 0, 0.5], ["1 이하", 0, 1]]],
    ["fper", "밸류에이션", "밸류지표", "추정 PER", "x", P.per],
    // 주주환원
    ["dps", "주주환원", "배당현황", "주당배당금", "won", [["500원 이상", 500, null], ["1,000원 이상", 1000, null]]],
    ["dyield", "주주환원", "배당현황", "시가 배당수익률", "pct", P.yield],
    ["payout", "주주환원", "배당현황", "배당성향", "pct", [["20% 이상", 20, null], ["40% 이상", 40, null], ["100% 이상", 100, null]]],
    ["dps_g", "주주환원", "배당현황", "주당배당금 증가율", "pct", P.growth],
    ["div_years", "주주환원", "배당현황", "연속 배당 연수", "cnt", P.years],
    ["treasury_r", "주주환원", "자사주현황", "자사주 보유 비율", "pct", [["1% 이상", 1, null], ["5% 이상", 5, null], ["10% 이상", 10, null]]],
    ["buyback", "주주환원", "자사주현황", "최근 연도 자사주 취득", "yn", P.yes],
    // 주식정보
    ["price", "주식정보", "주가", "주가", "won", P.price],
    ["chg", "주식정보", "주가", "주가변동률(1일)", "pct", [["+5% 이상", 5, null], ["+10% 이상", 10, null], ["-5% 이하", null, -5]]],
    ["ret_1m", "주식정보", "주가", "주가변동률(1개월)", "pct", P.ret],
    ["ret_3m", "주식정보", "주가", "주가변동률(3개월)", "pct", P.ret],
    ["ret_6m", "주식정보", "주가", "주가변동률(6개월)", "pct", P.ret],
    ["ret_1y", "주식정보", "주가", "주가변동률(1년)", "pct", P.ret],
    ["ret_3y", "주식정보", "주가", "주가변동률(3년)", "pct", P.ret],
    ["hi52_gap", "주식정보", "주가", "52주 신고가 대비", "pct", [["-5% 이내", -5, null], ["-30% 이하", null, -30]]],
    ["lo52_gap", "주식정보", "주가", "52주 신저가 대비", "pct", [["+5% 이내", null, 5], ["+50% 이상", 50, null]]],
    ["foreign_rate", "주식정보", "주주정보", "외국인 지분율", "pct", [["10% 이상", 10, null], ["30% 이상", 30, null]]],
    ["float_r", "주식정보", "주주정보", "유통주식 비율", "pct", [["50% 이상", 50, null], ["30% 이하", null, 30]]],
    // 컨센서스
    ["target", "컨센서스", "목표주가", "목표주가", "won", []],
    ["upside", "컨센서스", "목표주가", "목표주가 수익률", "pct", P.upside],
    ["recomm", "컨센서스", "목표주가", "투자의견(5=강력매수)", "n", [["4 이상(매수)", 4, null]]],
    ["feps_g", "컨센서스", "예상실적", "예상 EPS 증가율", "pct", P.growth],
  ].map(([k, cat, grp, name, unit, presets]) => ({ k, cat, grp, name, unit, presets }));
  const BY = Object.fromEntries(M.map((m) => [m.k, m]));
  const CATS = ["기본정보", "사업정보", "재무정보", "펀더멘탈", "밸류에이션", "주주환원", "주식정보", "컨센서스"];

  // 독자적으로 고른 기본 필터 묶음
  const TEMPLATES = {
    "저평가 우량": [{ k: "mktcap", min: 1000 }, { k: "roe", min: 15 }, { k: "per", min: 0, max: 10 }, { k: "pbr", min: 0, max: 1.5 }],
    "꾸준한 고배당": [{ k: "dyield", min: 4 }, { k: "div_years", min: 5 }, { k: "payout", max: 70 }],
    "실적 성장": [{ k: "rev_g", min: 20 }, { k: "op_g", min: 30 }, { k: "opm", min: 10 }],
    "순현금 저PBR": [{ k: "netcash_r", min: 30 }, { k: "pbr", min: 0, max: 1 }],
    "신고가 근처": [{ k: "hi52_gap", min: -5 }, { k: "mktcap", min: 3000 }],
    "목표가 괴리": [{ k: "upside", min: 50 }, { k: "recomm", min: 4 }],
  };

  window.STK_PAGES = window.STK_PAGES || {};
  window.STK_PAGES.screener = async function (ctx) {
    const { view, api, fmt, esc, LS } = ctx;
    const F = (m, v) => {
      if (v == null || v === "" || isNaN(v)) return "-";
      switch (m.unit) {
        case "eok": return fmt.eok(v);
        case "won": return fmt.n(v);
        case "pct": return fmt.n(v, 1) + "%";
        case "x": return fmt.n(v, 2);
        case "man": return fmt.n(v) + "만";
        case "cnt": return fmt.n(v);
        case "yn": return v ? "예" : "-";
        default: return fmt.n(v, 2);
      }
    };
    const cond = (f) => {
      const m = BY[f.k];
      if (f.in) return f.in.length <= 2 ? f.in.join(", ") : `${f.in[0]} 외 ${f.in.length - 1}개`;
      const u = (v) => F(m, v);
      if (f.min != null && f.max != null) return `${u(f.min)} ~ ${u(f.max)}`;
      if (f.min != null) return `${u(f.min)} 이상`;
      if (f.max != null) return `${u(f.max)} 이하`;
      return "전체";
    };

    const st = {
      filters: LS.get("scr:cur", [{ k: "mktcap", min: 1000 }]),
      market: LS.get("scr:mkt", ""),
      cols: LS.get("scr:cols", ["per", "pbr", "roe", "dyield"]),
      sort: LS.get("scr:sort", { k: "mktcap", d: -1 }),
      shown: 100,
    };
    const save = () => { LS.set("scr:cur", st.filters); LS.set("scr:mkt", st.market); LS.set("scr:cols", st.cols); LS.set("scr:sort", st.sort); };

    view.innerHTML = `<div class="loading">스크리너 데이터를 불러오는 중…</div>`;
    let rows;
    try { rows = await api("screen"); } catch (e) { if (ctx.onAuth(e)) return; view.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; return; }
    if (!rows?.length) { view.innerHTML = `<div class="empty">스크리너 데이터가 아직 없습니다. 새벽 배치가 한 번 돌면 채워집니다.</div>`; return; }

    view.innerHTML = `<div class="scr">
      <div class="scr-head">
        <h2>스크리너</h2>
        <select id="scr-tpl" class="sel"><option value="">필터 묶음 불러오기…</option></select>
        <button class="btn" id="scr-save">현재 필터 저장</button>
        <button class="btn ghost" id="scr-reset">초기화</button>
      </div>
      <div class="scr-filters">
        <div class="seg" id="scr-mkt"><button data-m="">전체</button><button data-m="KOSPI">코스피</button><button data-m="KOSDAQ">코스닥</button></div>
        <div id="scr-chips" class="fchips"></div>
        <button class="btn add" id="scr-add">+ 필터 추가</button>
      </div>
      <div class="scr-bar"><b id="scr-n"></b><span class="muted small" id="scr-note"></span><span class="sp"></span>
        <button class="btn ghost" id="scr-cols">표시 항목</button>
        <button class="btn ghost" id="scr-csv">CSV</button></div>
      <div class="scr-table"><table class="data scr-t"><thead id="scr-th"></thead><tbody id="scr-tb"></tbody></table></div>
      <div class="scr-more"><button class="btn ghost" id="scr-more" hidden>더 보기</button></div>
      <div id="scr-panel" class="panel" hidden></div>
    </div>`;
    const $ = (s) => view.querySelector(s);

    function tplOptions() {
      const mine = LS.get("scr:saved", {});
      $("#scr-tpl").innerHTML = `<option value="">필터 묶음 불러오기…</option>
        <optgroup label="기본 묶음">${Object.keys(TEMPLATES).map((n) => `<option value="t:${esc(n)}">${esc(n)}</option>`).join("")}</optgroup>
        ${Object.keys(mine).length ? `<optgroup label="내 필터">${Object.keys(mine).map((n) => `<option value="m:${esc(n)}">${esc(n)}</option>`).join("")}</optgroup>` : ""}`;
    }

    function apply() {
      const fs = st.filters.filter((f) => BY[f.k]);
      let out = rows.filter((r) => (!st.market || r.market === st.market) && fs.every((f) => {
        const v = r[f.k];
        if (v == null || v === "") return false;
        if (f.in) return f.in.includes(v);
        return (f.min == null || v >= f.min) && (f.max == null || v <= f.max);
      }));
      const { k, d } = st.sort;
      out.sort((a, b) => {
        const x = a[k], y = b[k];
        if (x == null || x === "") return 1;
        if (y == null || y === "") return -1;
        return typeof x === "string" ? d * x.localeCompare(y) : d * (x - y);
      });
      return out;
    }

    function render() {
      view.querySelectorAll("#scr-mkt button").forEach((b) => b.classList.toggle("on", b.dataset.m === st.market));
      $("#scr-chips").innerHTML = st.filters.filter((f) => BY[f.k]).map((f, i) =>
        `<span class="fchip" data-edit="${f.k}"><span class="muted">${esc(BY[f.k].name)}</span> <b>${esc(cond(f))}</b>
          <button class="x" data-del="${i}" title="빼기">×</button></span>`).join("");
      const out = apply();
      $("#scr-n").textContent = `${fmt.n(out.length)}개 기업`;
      $("#scr-note").textContent = st.filters.length ? " · 값이 없는 종목은 조건에서 빠집니다" : "";
      const cols = [...new Set([...st.filters.map((f) => f.k).filter((k) => k !== "mktcap"), ...st.cols])].filter((k) => BY[k]);
      const cell = (k, r) => (BY[k].unit === "cat" ? esc(r[k] || "-") : F(BY[k], r[k]));
      const th = (k, label, cls = "") => `<th data-sort="${k}" class="${cls} ${st.sort.k === k ? "on" : ""}">${esc(label)}${st.sort.k === k ? (st.sort.d < 0 ? " ▼" : " ▲") : ""}</th>`;
      $("#scr-th").innerHTML = `<tr><th class="idx">#</th>${th("name", "기업명", "l")}${th("price", "현재가")}${th("chg", "등락")}${th("mktcap", "시가총액")}
        ${cols.map((k) => th(k, BY[k].name)).join("")}</tr>`;
      $("#scr-tb").innerHTML = out.slice(0, st.shown).map((r, i) => `<tr data-code="${esc(r.code)}">
        <td class="idx">${i + 1}</td>
        <td class="l"><b>${esc(r.name)}</b> <span class="muted small">${esc(r.code)} · ${r.market === "KOSDAQ" ? "코스닥" : "코스피"}</span></td>
        <td>${fmt.n(r.price)}</td>
        <td class="${r.chg > 0 ? "up" : r.chg < 0 ? "down" : ""}">${r.chg == null ? "-" : (r.chg > 0 ? "+" : "") + fmt.n(r.chg, 2) + "%"}</td>
        <td>${fmt.eok(r.mktcap)}</td>
        ${cols.map((k) => `<td>${cell(k, r)}</td>`).join("")}</tr>`).join("") ||
        `<tr><td colspan="${5 + cols.length}" class="empty-row">조건에 맞는 기업이 없습니다.</td></tr>`;
      $("#scr-more").hidden = out.length <= st.shown;
      save();
      return out;
    }

    // ---- 필터 추가·편집 패널
    function openPanel(focusKey) {
      const p = $("#scr-panel");
      let cat = focusKey ? BY[focusKey].cat : "기본정보", q = "", sel = focusKey || null;
      const draw = () => {
        const list = M.filter((m) => (q ? (m.name + m.grp).includes(q) : m.cat === cat));
        const groups = [...new Set(list.map((m) => m.grp))];
        const m = sel && BY[sel];
        const cur = st.filters.find((f) => f.k === sel) || {};
        p.innerHTML = `<div class="panel-box">
          <div class="panel-h"><b>필터 추가</b><button class="x" data-close>×</button></div>
          <input class="psearch" id="p-q" placeholder="필터 이름으로 찾기" value="${esc(q)}">
          <div class="panel-body">
            <div class="pcats">${CATS.map((c) => `<button data-cat="${c}" class="${!q && c === cat ? "on" : ""}">${c}</button>`).join("")}</div>
            <div class="plist">${groups.map((g) => `<div class="pgrp">${esc(g)}</div>${list.filter((x) => x.grp === g).map((x) =>
              `<button data-pick="${x.k}" class="${x.k === sel ? "on" : ""}">${esc(x.name)}${st.filters.some((f) => f.k === x.k) ? ' <span class="dot"></span>' : ""}</button>`).join("")}`).join("")}</div>
            <div class="pcond">${m && m.unit === "cat" ? `
              <div class="pc-title">${esc(m.name)}</div>
              <div class="catpick">${[...new Set(rows.map((r) => r[m.k]).filter(Boolean))].sort().map((v) =>
                `<label><input type="checkbox" value="${esc(v)}" ${(cur.in || []).includes(v) ? "checked" : ""}> ${esc(v)}</label>`).join("")}</div>
              <div class="pc-act"><button class="btn" data-apply>적용</button>
                ${st.filters.some((f) => f.k === sel) ? `<button class="btn ghost" data-remove>필터 빼기</button>` : ""}</div>` : m ? `
              <div class="pc-title">${esc(m.name)}</div>
              <div class="presets">${m.presets.map(([l, a, b], i) => `<button data-pre="${i}" class="${cur.min === (a ?? undefined) && cur.max === (b ?? undefined) ? "on" : ""}">${esc(l)}</button>`).join("")}</div>
              <div class="range"><input id="p-min" type="number" step="any" placeholder="최소" value="${cur.min ?? ""}"> ~
                <input id="p-max" type="number" step="any" placeholder="최대" value="${cur.max ?? ""}">
                <span class="muted small">${{ eok: "억원", won: "원", pct: "%", x: "배", man: "만원", cnt: "", yn: "1=예", n: "" }[m.unit]}</span></div>
              <div class="pc-act"><button class="btn" data-apply>적용</button>
                ${st.filters.some((f) => f.k === sel) ? `<button class="btn ghost" data-remove>필터 빼기</button>` : ""}</div>
              <p class="muted small">${hint(m)}</p>` : `<p class="muted">왼쪽에서 지표를 고르세요.</p>`}</div>
          </div></div>`;
        const qi = p.querySelector("#p-q");
        qi.oninput = () => { q = qi.value.trim(); draw(); const n = p.querySelector("#p-q"); n.focus(); n.setSelectionRange(q.length, q.length); };
      };
      const hint = (m) => ({
        재무정보: "손익은 최근 4개 분기 합(TTM), 재무상태는 최근 분기말, 현금흐름은 최근 사업연도 기준입니다.",
        펀더멘탈: "성장률은 TTM을 1년 전 TTM과 비교합니다.",
        사업정보: "DART 사업보고서 직원·임원 현황(최근 사업연도) 기준입니다.",
        주식정보: "기간 수익률은 월말 종가와 현재가를 비교합니다.",
      }[m.cat] || "");
      p.onclick = (e) => {
        const t = e.target.closest("button"); if (!t) { if (e.target === p) p.hidden = true; return; }
        if (t.dataset.close != null) { p.hidden = true; return; }
        if (t.dataset.cat) { cat = t.dataset.cat; q = ""; draw(); return; }
        if (t.dataset.pick) { sel = t.dataset.pick; draw(); return; }
        if (t.dataset.pre != null) {
          const [, a, b] = BY[sel].presets[+t.dataset.pre];
          p.querySelector("#p-min").value = a ?? ""; p.querySelector("#p-max").value = b ?? "";
          p.querySelectorAll("[data-pre]").forEach((x) => x.classList.toggle("on", x === t));
          return;
        }
        if (t.dataset.apply != null && BY[sel].unit === "cat") {
          const vals = [...p.querySelectorAll(".catpick input:checked")].map((i) => i.value);
          st.filters = st.filters.filter((x) => x.k !== sel);
          if (vals.length) st.filters.unshift({ k: sel, in: vals });
          st.shown = 100; render(); p.hidden = true; return;
        }
        if (t.dataset.apply != null) {
          const num = (s) => (s.value === "" ? undefined : Number(s.value));
          const f = { k: sel, min: num(p.querySelector("#p-min")), max: num(p.querySelector("#p-max")) };
          if (f.min == null && f.max == null) return;
          const i = st.filters.findIndex((x) => x.k === sel);
          if (i >= 0) st.filters[i] = f; else st.filters.push(f);
          st.shown = 100; render(); p.hidden = true; return;
        }
        if (t.dataset.remove != null) { st.filters = st.filters.filter((x) => x.k !== sel); render(); p.hidden = true; }
      };
      draw();
      p.hidden = false;
    }

    function openCols() {
      const p = $("#scr-panel");
      p.innerHTML = `<div class="panel-box narrow"><div class="panel-h"><b>표시 항목</b><button class="x" data-close>×</button></div>
        <div class="colpick">${CATS.map((c) => `<div class="pgrp">${c}</div>${M.filter((m) => m.cat === c && m.k !== "mktcap").map((m) =>
          `<label><input type="checkbox" value="${m.k}" ${st.cols.includes(m.k) ? "checked" : ""}> ${esc(m.name)}</label>`).join("")}`).join("")}</div></div>`;
      p.onclick = (e) => { if (e.target === p || e.target.dataset.close != null) p.hidden = true; };
      p.onchange = () => { st.cols = [...p.querySelectorAll("input:checked")].map((i) => i.value); render(); };
      p.hidden = false;
    }

    view.querySelector(".scr").addEventListener("click", (e) => {
      const t = e.target;
      const del = t.closest("[data-del]");
      if (del) { st.filters.splice(+del.dataset.del, 1); render(); return; }
      const ed = t.closest("[data-edit]"); if (ed) return openPanel(ed.dataset.edit);
      const mk = t.closest("#scr-mkt button"); if (mk) { st.market = mk.dataset.m; render(); return; }
      const so = t.closest("th[data-sort]");
      if (so) { const k = so.dataset.sort; st.sort = { k, d: st.sort.k === k ? -st.sort.d : (k === "name" ? 1 : -1) }; render(); return; }
      const tr = t.closest("tr[data-code]"); if (tr) { location.hash = `#/${tr.dataset.code}/summary`; return; }
      if (t.id === "scr-add") return openPanel();
      if (t.id === "scr-cols") return openCols();
      if (t.id === "scr-more") { st.shown += 100; render(); return; }
      if (t.id === "scr-reset") { st.filters = []; st.market = ""; render(); return; }
      if (t.id === "scr-save") {
        const name = prompt("필터 이름", ""); if (!name) return;
        const mine = LS.get("scr:saved", {}); mine[name] = { f: st.filters, m: st.market }; LS.set("scr:saved", mine); tplOptions(); return;
      }
      if (t.id === "scr-csv") {
        const out = apply(), ks = ["code", "name", "market", "price", "chg", "mktcap", ...new Set([...st.filters.map((f) => f.k), ...st.cols])];
        const csv = [ks.map((k) => (BY[k]?.name || k)).join(","), ...out.map((r) => ks.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
        const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
        a.download = "screener.csv"; a.click(); URL.revokeObjectURL(a.href);
      }
    });
    $("#scr-tpl").onchange = (e) => {
      const v = e.target.value; if (!v) return;
      if (v.startsWith("t:")) { st.filters = TEMPLATES[v.slice(2)].map((f) => ({ ...f })); }
      else { const s = LS.get("scr:saved", {})[v.slice(2)]; if (s) { st.filters = s.f; st.market = s.m || ""; } }
      e.target.value = ""; st.shown = 100; render();
    };
    tplOptions();
    render();
  };
})();
