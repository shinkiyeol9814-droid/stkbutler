// 포트폴리오 — 보유 종목·수량·평균단가를 이 브라우저(localStorage stk:pf)에 두고, 스크리너 표의 오늘 시세로 평가한다.
// 서버에 저장하지 않는다(다른 기기와 공유되지 않음).
(() => {
  "use strict";

  window.STK_PAGES = window.STK_PAGES || {};
  window.STK_PAGES.portfolio = async (ctx) => {
    const { view, api, fmt, esc, LS } = ctx;
    let pf = LS.get("pf", []);
    view.innerHTML = `<div class="home"><h2>포트폴리오</h2><div class="loading">시세를 불러오는 중…</div></div>`;
    let scr = [];
    try { scr = (await api("screen")) || []; } catch (e) { if (ctx.onAuth(e)) return; }
    if (location.hash.split("/")[1] !== "portfolio") return;
    const by = Object.fromEntries(scr.map((r) => [r.code, r]));
    const uni = Object.fromEntries(ctx.universe().map((u) => [u[0], u]));
    const ud = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
    const save = () => LS.set("pf", pf);
    const num = (s) => { const v = +String(s ?? "").replace(/[^0-9.\-]/g, ""); return isFinite(v) && String(s ?? "").trim() !== "" ? v : null; };

    function draw() {
      ctx.charts.forEach((c) => c.dispose());
      ctx.charts.length = 0;
      const rowsP = pf.map((h) => {
        const r = by[h.code] || {}, price = r.price ?? null, buy = h.qty && h.avg ? h.qty * h.avg : null, val = h.qty && price ? h.qty * price : null;
        const chg = r.chg ?? null, day = val != null && chg != null ? val - val / (1 + chg / 100) : null;
        return { ...h, name: r.name || uni[h.code]?.[1] || h.code, sector: r.sector || "기타", price, chg, buy, val, pl: val != null && buy != null ? val - buy : null,
          ret: val != null && buy ? (val / buy - 1) * 100 : null, day };
      });
      const T = (k) => rowsP.reduce((a, r) => a + (r[k] || 0), 0);
      const tv = T("val"), tb = rowsP.reduce((a, r) => a + (r.val != null ? r.buy || 0 : 0), 0), tday = T("day");
      const won = (v) => (v == null ? "-" : `${fmt.n(Math.round(v))}원`);
      view.innerHTML = `<div class="home"><h2>포트폴리오 <span class="muted small">${pf.length}종목 · 이 브라우저에만 저장 · 시세는 스크리너 표(새벽 배치) 기준</span></h2>
        <div class="kpis">
          <div class="kpi"><div class="muted small">평가금액</div><b>${won(tv)}</b></div>
          <div class="kpi"><div class="muted small">매입금액</div><b>${won(tb)}</b></div>
          <div class="kpi"><div class="muted small">평가손익</div><b class="${ud(tv - tb)}">${won(tv - tb)} (${fmt.pct(tb ? (tv / tb - 1) * 100 : null, 2)})</b></div>
          <div class="kpi"><div class="muted small">마지막 거래일 손익</div><b class="${ud(tday)}">${won(tday)}</b></div>
        </div>
        <section class="card wide" style="padding:0"><h3 style="padding:14px 16px 0">보유 종목</h3>
        <div class="pf-add"><div class="cmp-search"><input id="pfQ" placeholder="종목 이름·코드" autocomplete="off"><ul class="cmp-sug" hidden></ul></div>
          <input id="pfQty" placeholder="수량" inputmode="decimal"><input id="pfAvg" placeholder="평균단가(원)" inputmode="decimal"><button id="pfAdd" class="btn">추가</button></div>
        <div class="tbl-wrap" style="max-height:none"><table class="data scr-t"><thead><tr><th class="l">종목</th><th>수량</th><th>평균단가</th><th>현재가</th><th>등락</th>
          <th>매입금액</th><th>평가금액</th><th>평가손익</th><th>수익률</th><th>비중</th><th></th></tr></thead><tbody>${rowsP.map((r, i) => `<tr data-i="${i}">
          <td class="l"><a href="#/${r.code}/summary"><b>${esc(r.name)}</b></a> <span class="muted small">${r.code}</span></td>
          <td><input class="wish" data-k="qty" value="${r.qty ?? ""}"></td><td><input class="wish" data-k="avg" value="${r.avg ?? ""}"></td>
          <td>${fmt.n(r.price)}</td><td class="${ud(r.chg)}">${fmt.pct(r.chg, 2)}</td><td>${won(r.buy)}</td><td>${won(r.val)}</td>
          <td class="${ud(r.pl)}">${won(r.pl)}</td><td class="${ud(r.ret)}">${fmt.pct(r.ret, 2)}</td><td>${fmt.pct(tv && r.val ? (r.val / tv) * 100 : null)}</td>
          <td><button class="link" data-rm="${i}" title="빼기">×</button></td></tr>`).join("") || `<tr><td colspan="11" class="muted">위에서 종목을 추가하세요.</td></tr>`}</tbody></table></div></section>
        <div class="grid" id="pfCharts"></div></div>`;
      ctx.addCopy(view.querySelector("section.card"));
      const g = view.querySelector("#pfCharts");
      const held = rowsP.filter((r) => r.val > 0);
      if (held.length) {
        ctx.pieCard(g, "종목 비중", "평가금액 · 원", held.map((r) => [r.name, r.val]).sort((a, b) => b[1] - a[1]), won);
        const sec = {};
        for (const r of held) sec[r.sector] = (sec[r.sector] || 0) + r.val;
        ctx.pieCard(g, "업종 비중", "평가금액 · 원 · 네이버 업종", Object.entries(sec).sort((a, b) => b[1] - a[1]), won);
        ctx.card(g, { title: "종목별 평가손익", sub: "원", data: held.map((r) => ({ label: r.name, pl: r.pl })), fmt: won, series: [{ name: "평가손익", key: "pl" }] });
      }
      bind();
    }

    function bind() {
      const q = view.querySelector("#pfQ"), ul = view.querySelector(".cmp-sug");
      let items = [], pick = null;
      q.oninput = () => {
        pick = null;
        const t = q.value.trim().toLowerCase();
        items = t ? ctx.universe().filter((u) => u[1].toLowerCase().includes(t) || u[0].includes(t)).slice(0, 8) : [];
        ul.hidden = !items.length;
        ul.innerHTML = items.map((u) => `<li data-c="${u[0]}"><b>${esc(u[1])}</b> <span class="muted small">${u[0]}</span></li>`).join("");
      };
      const choose = (c) => { pick = c; q.value = uni[c]?.[1] || c; ul.hidden = true; view.querySelector("#pfQty").focus(); };
      ul.onclick = (e) => { const li = e.target.closest("li"); if (li) choose(li.dataset.c); };
      q.onkeydown = (e) => { if (e.key === "Enter" && items[0]) choose(items[0][0]); };
      const add = () => {
        const c = pick || items[0]?.[0];
        if (!c) return;
        const qty = num(view.querySelector("#pfQty").value), avg = num(view.querySelector("#pfAvg").value);
        const old = pf.find((h) => h.code === c);
        if (old && qty && avg && old.qty && old.avg) { old.avg = (old.qty * old.avg + qty * avg) / (old.qty + qty); old.qty += qty; }   // 추가 매수 → 평단 다시 계산
        else if (old) Object.assign(old, { qty: qty ?? old.qty, avg: avg ?? old.avg });
        else pf.push({ code: c, qty, avg });
        save();
        draw();
      };
      view.querySelector("#pfAdd").onclick = add;
      view.querySelector("#pfAvg").onkeydown = (e) => { if (e.key === "Enter") add(); };
    }

    view.onchange = (e) => {
      const i = e.target.closest?.("input.wish");
      if (!i) return;
      const h = pf[+i.closest("tr").dataset.i];
      if (!h) return;
      h[i.dataset.k] = num(i.value);
      save();
      draw();
    };
    view.onclick = (e) => {
      const b = e.target.closest?.("[data-rm]");
      if (!b) return;
      pf.splice(+b.dataset.rm, 1);
      save();
      draw();
    };
    draw();
  };
})();
