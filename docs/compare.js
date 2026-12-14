// 기업비교 — 여러 종목(최대 5개)의 company JSON을 읽어 같은 차트에 겹쳐 본다. 고른 종목은 localStorage(stk:cmp).
// 주소 #/compare 또는 #/compare/005930,000660
(() => {
  "use strict";
  const MAX = 5;

  window.STK_PAGES = window.STK_PAGES || {};
  window.STK_PAGES.compare = async (ctx) => {
    const { view, api, fmt, esc, LS } = ctx;
    let codes = (ctx.sub ? ctx.sub.split(",") : LS.get("cmp", [])).filter((c) => /^[0-9A-Z]{6}$/.test(c)).slice(0, MAX);
    const span = LS.get("span", 10);         // 종목 화면과 같은 기간·차트/표 설정(전역 단추 처리기가 바꾸고 화면을 다시 그린다)
    const cache = new Map();

    const shell = () => {
      view.innerHTML = `<div class="home"><h2>기업비교 <span class="muted small">최대 ${MAX}개 · 고른 종목은 이 브라우저에 저장</span></h2>
        <div class="cmp-bar">
          <div class="cmp-chips"></div>
          <div class="cmp-search"><input id="cmpQ" placeholder="비교할 종목 이름·코드" autocomplete="off"><ul class="cmp-sug" hidden></ul></div>
          <span class="sp"></span>
          <div class="seg" data-seg="span">${[[10, "10년"], [5, "5년"], [3, "3년"]].map(([v, t]) => `<button data-v="${v}" class="${v === span ? "on" : ""}">${t}</button>`).join("")}</div>
          <div class="seg" data-seg="view">${[["chart", "차트"], ["table", "표"]].map(([v, t]) => `<button data-v="${v}" class="${v === ctx.viewMode() ? "on" : ""}">${t}</button>`).join("")}</div>
        </div><div id="cmpBody"></div></div>`;
    };

    const save = () => { LS.set("cmp", codes); history.replaceState(null, "", `#/compare${codes.length ? "/" + codes.join(",") : ""}`); };

    async function draw() {
      const uni = Object.fromEntries(ctx.universe().map((u) => [u[0], u]));
      view.querySelector(".cmp-chips").innerHTML = codes.map((c, i) =>
        `<span class="chip" style="border-color:${ctx.css(`--s${i + 1}`)}"><i style="background:${ctx.css(`--s${i + 1}`)}"></i>${esc(uni[c]?.[1] || c)}<button data-rm="${c}" title="빼기">×</button></span>`).join("")
        || `<span class="muted small">종목을 추가하세요.</span>`;
      const body = view.querySelector("#cmpBody");
      ctx.charts.forEach((c) => c.dispose());
      ctx.charts.length = 0;
      if (!codes.length) { body.innerHTML = ""; return; }
      body.innerHTML = `<div class="loading">불러오는 중…</div>`;
      const cos = [];
      for (const c of codes) {
        if (!cache.has(c)) {
          try { cache.set(c, await api("company", { code: c })); } catch (e) { if (ctx.onAuth(e)) return; cache.set(c, null); }
        }
        cos.push(cache.get(c));
      }
      if (!view.isConnected || location.hash.split("/")[1] !== "compare") return;
      body.innerHTML = "";
      const list = codes.map((c, i) => ({ c, co: cos[i], name: cos[i]?.name || uni[c]?.[1] || c })).filter((x) => x.co);
      const miss = codes.filter((c, i) => !cos[i]);
      if (miss.length) body.insertAdjacentHTML("beforeend", `<p class="muted small">아직 수집되지 않은 종목: ${miss.map(esc).join(", ")}</p>`);
      const sers = (type) => list.map((x, i) => ({ name: x.name, key: "c" + i, type, color: ctx.css(`--s${i + 1}`) }));

      // 월별 — 주가 수익률(첫 값 100) · PER · PBR · 시가총액
      const mv = list.map((x) => Object.fromEntries(ctx.monthlyValuation(x.co).map((m) => [m.ym, m])));
      const months = [...new Set(mv.flatMap((m) => Object.keys(m)))].sort().slice(-span * 12);
      const first = mv.map((m) => months.map((ym) => m[ym]?.close).find((v) => v > 0));
      const mrow = (f) => months.map((ym) => Object.fromEntries([["label", `${ym.slice(2, 4)}.${ym.slice(4)}`], ...mv.map((m, i) => ["c" + i, f(m[ym], i)])]));
      const g1 = ctx.section(body, "주가 · 밸류에이션 (월말)");
      ctx.card(g1, { title: "주가 수익률", sub: `보이는 기간 첫 월말 = 100 · 배당 제외`, data: mrow((r, i) => (r?.close && first[i] ? (r.close / first[i]) * 100 : null)),
        fmt: (v) => fmt.n(v), series: sers("line") });
      ctx.card(g1, { title: "시가총액", sub: "억원 · 월말 종가 × 현재 주식수", data: mrow((r) => r?.cap ?? null), series: sers("line") });
      ctx.card(g1, { title: "PER", sub: "배 · 최근 4분기 지배순이익 기준(적자는 비움)", data: mrow((r) => (r?.per > 0 && r.per < 300 ? r.per : null)), fmt: fmt.x, series: sers("line") });
      ctx.card(g1, { title: "PBR", sub: "배 · 분기말 자본 기준", data: mrow((r) => (r?.pbr > 0 ? r.pbr : null)), fmt: fmt.x, series: sers("line") });

      // 연간 — 매출·영업이익·이익률·ROE·성장률
      const ys = list.map((x) => Object.fromEntries(ctx.yearly(x.co, 50).map((r) => [r.y, r])));
      const years = [...new Set(ys.flatMap((y) => Object.keys(y)))].map(Number).sort().slice(-span);
      const yrow = (f) => years.map((y) => Object.fromEntries([["label", String(y)], ...ys.map((m, i) => ["c" + i, f(m[y], m[y - 1])])]));
      const pc = (a, b) => (a == null || b == null || !b ? null : (a / b) * 100);
      const g2 = ctx.section(body, "실적 (연간)");
      ctx.card(g2, { title: "매출액", sub: "연간 · 억원", data: yrow((r) => r?.revenue ?? null), series: sers("bar") });
      ctx.card(g2, { title: "영업이익", sub: "연간 · 억원", data: yrow((r) => r?.op ?? null), series: sers("bar") });
      ctx.card(g2, { title: "영업이익률", sub: "연간 · %", data: yrow((r) => pc(r?.op, r?.revenue)), fmt: fmt.pct, series: sers("line") });
      ctx.card(g2, { title: "매출 성장률", sub: "연간 · 전년 대비 %", data: yrow((r, p) => (r?.revenue != null && p?.revenue > 0 ? (r.revenue / p.revenue - 1) * 100 : null)), fmt: fmt.pct, series: sers("line") });
      ctx.card(g2, { title: "ROE", sub: "연간 · 지배순이익 / 기말 지배자본", data: yrow((r) => pc(r?.np_ctrl ?? r?.np, r?.equity_ctrl ?? r?.equity)), fmt: fmt.pct, series: sers("line") });
      ctx.card(g2, { title: "부채비율", sub: "연말 · 부채 / 자본", data: yrow((r) => pc(r?.liabilities, r?.equity)), fmt: fmt.pct, series: sers("line") });

      // 지금 지표 표 (스크리너 표)
      let scr = [];
      try { scr = (await api("screen")) || []; } catch (e) { if (ctx.onAuth(e)) return; }
      if (!body.isConnected) return;
      const by = Object.fromEntries(scr.map((r) => [r.code, r]));
      const COLS = [["price", "현재가", (v) => fmt.n(v)], ["mktcap", "시가총액", fmt.eok], ["per", "PER", (v) => fmt.n(v, 1)], ["fper", "fPER", (v) => fmt.n(v, 1)],
        ["pbr", "PBR", (v) => fmt.n(v, 2)], ["roe", "ROE", fmt.pct], ["opm", "영업이익률", fmt.pct], ["rev_g", "매출 성장", fmt.pct], ["op_g", "영업이익 성장", fmt.pct],
        ["debt_r", "부채비율", fmt.pct], ["dyield", "배당수익률", fmt.pct], ["ret_1y", "1년 수익률", fmt.pct]];
      const g3 = ctx.section(body, "지금 지표");
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>지표 비교</h3><div class="sub">스크리너 표 기준(최근 4분기 · 오늘 시세)</div><div class="tbl-wrap"><table class="data"><thead><tr><th class="l">지표</th>
        ${list.map((x) => `<th><a href="#/${x.c}/summary">${esc(x.name)}</a></th>`).join("")}</tr></thead><tbody>${COLS.map(([k, n, f]) =>
          `<tr><td class="l">${n}</td>${list.map((x) => `<td>${by[x.c]?.[k] == null ? "-" : f(by[x.c][k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      g3.appendChild(el);
      ctx.addCopy(el);
    }

    shell();
    save();
    await draw();

    // 검색 — 종목 추가
    const q = view.querySelector("#cmpQ"), ul = view.querySelector(".cmp-sug");
    let items = [];
    q.oninput = () => {
      const t = q.value.trim().toLowerCase();
      items = t ? ctx.universe().filter((u) => (u[1].toLowerCase().includes(t) || u[0].includes(t)) && !codes.includes(u[0])).slice(0, 8) : [];
      ul.hidden = !items.length;
      ul.innerHTML = items.map((u) => `<li data-c="${u[0]}"><b>${esc(u[1])}</b> <span class="muted small">${u[0]}</span></li>`).join("");
    };
    const add = (c) => { if (c && !codes.includes(c) && codes.length < MAX) { codes.push(c); save(); draw(); } q.value = ""; ul.hidden = true; };
    q.onkeydown = (e) => { if (e.key === "Enter" && items[0]) add(items[0][0]); if (e.key === "Escape") { q.value = ""; ul.hidden = true; } };
    ul.onclick = (e) => { const li = e.target.closest("li"); if (li) add(li.dataset.c); };
    view.querySelector(".cmp-bar").onclick = (e) => {
      const rm = e.target.closest("[data-rm]");
      if (rm) { codes = codes.filter((c) => c !== rm.dataset.rm); save(); draw(); }
    };
  };
})();
