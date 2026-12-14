// 인사이트 — 피드·공시·리포트·뉴스·투자신호·업종·시장. 데이터는 배치가 시트에 쌓은 탭(stkler/insight.py).
(() => {
  "use strict";
  const TABS = [["feed", "피드"], ["disclosure", "공시·IR"], ["research", "리포트"], ["news", "뉴스"], ["signal", "투자신호"],
    ["sector", "업종"], ["market", "시장"]];
  const DCATS = ["전체", "실적", "주주가치", "계약·투자", "지분·이슈", "자본구조", "투자위험", "IR", "기타"];
  const IMPORTANT = new Set(["실적", "주주가치", "계약·투자", "자본구조", "투자위험"]);
  const dartUrl = (no) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}`;
  const ymd = (s) => (s && String(s).length === 8 ? `${String(s).slice(0, 4)}.${String(s).slice(4, 6)}.${String(s).slice(6)}` : s || "");

  window.STK_PAGES = window.STK_PAGES || {};
  window.STK_PAGES.insight = async function (ctx) {
    const { view, api, fmt, esc, LS, css } = ctx;
    const tab = TABS.some(([k]) => k === ctx.sub) ? ctx.sub : "feed";
    view.innerHTML = `<div class="ins">
      <div class="ins-head"><h2>인사이트</h2>
        <nav class="tabs ins-tabs">${TABS.map(([k, l]) => `<a class="tab ${k === tab ? "on" : ""}" href="#/insight/${k}">${l}</a>`).join("")}</nav></div>
      <div id="ins-body"><div class="loading">불러오는 중…</div></div></div>`;
    const body = view.querySelector("#ins-body");
    const load = async (t) => { try { return (await api("insight", { tab: t })) || []; } catch (e) { if (ctx.onAuth(e)) throw e; return []; } };
    const empty = (msg) => `<div class="empty">${msg || "아직 데이터가 없습니다. 배치가 한 번 돌면 채워집니다."}</div>`;
    const co = (code, name) => (code ? `<a class="co" href="#/${esc(code)}/summary">${esc(name)}</a>` : esc(name || ""));
    const C = () => ({ text: css("--text"), text2: css("--text2"), muted: css("--muted"), line: css("--line"), up: css("--up"),
      down: css("--down"), s1: css("--s1"), s2: css("--s2"), surface2: css("--surface2"), accent: css("--accent") });
    const chart = (el, opt) => { const c = ctx.echarts.init(el, null, { renderer: "svg" }); c.setOption(opt); ctx.charts.push(c); return c; };
    const sign = (v, d = 2) => (v == null ? "-" : `${v > 0 ? "+" : ""}${fmt.n(v, d)}%`);
    const ud = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");

    // ---------------------------------------------------------------- 피드: 오늘의 주요 공시 + 신호 + 리포트
    async function feed() {
      const [dis, sig, res] = await Promise.all([load("disclosure"), load("signal"), load("research")]);
      const d0 = dis[0]?.date;
      const items = [
        ...dis.filter((d) => d.date === d0 && IMPORTANT.has(d.cat)).map((d) => ({ k: "공시", cat: d.cat, t: d.rcept_no, html:
          `${co(d.code, d.name)} <a href="${dartUrl(d.rcept_no)}" target="_blank" rel="noopener">${esc(d.title)}</a>` })),
        ...res.filter((r) => r.kind === "기업").slice(0, 30).map((r) => ({ k: "리포트", cat: r.broker, t: r.date, html:
          `${co(r.code, r.name)} <a href="https://m.stock.naver.com/research/company/${esc(r.id)}" target="_blank" rel="noopener">${esc(r.title)}</a>` })),
        ...sig.slice().sort((a, b) => (b.v || 0) - (a.v || 0)).slice(0, 30).map((s) => ({ k: "신호", cat: s.type, html: `${co(s.code, s.name)} ${esc(s.text)}` })),
      ];
      if (!items.length) return empty();
      const sec = (k, title) => {
        const xs = items.filter((x) => x.k === k);
        return xs.length ? `<section class="card ins-card"><h3>${title} <span class="muted small">${xs.length}건</span></h3>
          <ul class="feed">${xs.map((x) => `<li><span class="badge ${k === "공시" && x.cat === "투자위험" ? "warn" : ""}">${esc(x.cat)}</span>${x.html}</li>`).join("")}</ul></section>` : "";
      };
      return `<p class="muted small ins-note">${d0 ? `${ymd(d0)} 주요 공시(실적·주주가치·계약·자본·위험), ` : ""}최근 기업 리포트, 오늘의 투자신호입니다.</p>
        <div class="ins-grid">${sec("공시", "주요 공시")}${sec("신호", "투자신호")}${sec("리포트", "새 리포트")}</div>`;
    }

    // ---------------------------------------------------------------- 공시
    async function disclosure() {
      const rows = await load("disclosure");
      if (!rows.length) return empty("공시 데이터가 아직 없습니다. 배치(DART)가 돌면 최근 30일치가 채워집니다.");
      const st = { cat: LS.get("ins:dcat", "전체"), q: "", watch: false };
      const watch = new Set(LS.get("watch", []));
      body.innerHTML = `<div class="ins-ctrl"><div class="chips2" id="dc">${DCATS.map((c) => `<button data-c="${c}">${c}</button>`).join("")}</div>
        <label class="chk"><input type="checkbox" id="dw"> 관심기업만</label>
        <input id="dq" class="psearch inline" placeholder="기업명·보고서명"></div><div id="dl"></div>`;
      const draw = () => {
        body.querySelectorAll("#dc button").forEach((b) => b.classList.toggle("on", b.dataset.c === st.cat));
        const q = st.q.toLowerCase();
        const xs = rows.filter((r) => (st.cat === "전체" || r.cat === st.cat) && (!st.watch || watch.has(r.code)) &&
          (!q || `${r.name} ${r.title}`.toLowerCase().includes(q)));
        body.querySelector("#dl").innerHTML = `<div class="muted small">${fmt.n(xs.length)}건 · 최근 30일</div>
          <div class="scr-table"><table class="data scr-t"><thead><tr><th class="l">일자</th><th class="l">기업</th><th class="l">분류</th><th class="l">보고서명</th><th class="l">제출인</th></tr></thead>
          <tbody>${xs.slice(0, 300).map((r) => `<tr><td class="l">${ymd(r.date)}</td><td class="l">${co(r.code, r.name)}</td>
            <td class="l"><span class="badge ${r.cat === "투자위험" ? "warn" : ""}">${esc(r.cat)}</span></td>
            <td class="l"><a href="${dartUrl(r.rcept_no)}" target="_blank" rel="noopener">${esc(r.title)}</a></td><td class="l muted">${esc(r.filer)}</td></tr>`).join("")}</tbody></table></div>`;
      };
      body.querySelector("#dc").onclick = (e) => { const b = e.target.closest("button"); if (b) { st.cat = b.dataset.c; LS.set("ins:dcat", st.cat); draw(); } };
      body.querySelector("#dq").oninput = (e) => { st.q = e.target.value.trim(); draw(); };
      body.querySelector("#dw").onchange = (e) => { st.watch = e.target.checked; draw(); };
      draw();
      return null;
    }

    // ---------------------------------------------------------------- 리포트
    async function research() {
      const rows = await load("research");
      if (!rows.length) return empty();
      let kind = LS.get("ins:rkind", "기업"), q = "";
      body.innerHTML = `<div class="ins-ctrl"><div class="seg" id="rk"><button data-k="기업">기업리포트</button><button data-k="산업">산업리포트</button></div>
        <input id="rq" class="psearch inline" placeholder="기업·제목·증권사"></div><div id="rl"></div>`;
      const draw = () => {
        body.querySelectorAll("#rk button").forEach((b) => b.classList.toggle("on", b.dataset.k === kind));
        const xs = rows.filter((r) => r.kind === kind && (!q || `${r.name} ${r.title} ${r.broker} ${r.category}`.includes(q)));
        body.querySelector("#rl").innerHTML = `<div class="muted small">${fmt.n(xs.length)}건 · 최근 90일 · 제목을 누르면 네이버 리포트(PDF)로 갑니다</div>
          <div class="scr-table"><table class="data scr-t"><thead><tr><th class="l">작성일</th><th class="l">${kind === "기업" ? "기업" : "분야"}</th><th class="l">제목</th><th class="l">증권사</th><th>조회</th></tr></thead>
          <tbody>${xs.slice(0, 300).map((r) => `<tr><td class="l">${esc(r.date)}</td><td class="l">${kind === "기업" ? co(r.code, r.name) : esc(r.category)}</td>
            <td class="l"><a href="https://m.stock.naver.com/research/${kind === "기업" ? "company" : "industry"}/${esc(r.id)}" target="_blank" rel="noopener">${esc(r.title)}</a></td>
            <td class="l">${esc(r.broker)}</td><td>${fmt.n(r.reads)}</td></tr>`).join("")}</tbody></table></div>`;
      };
      body.querySelector("#rk").onclick = (e) => { const b = e.target.closest("button"); if (b) { kind = b.dataset.k; LS.set("ins:rkind", kind); draw(); } };
      body.querySelector("#rq").oninput = (e) => { q = e.target.value.trim(); draw(); };
      draw();
      return null;
    }

    // ---------------------------------------------------------------- 뉴스
    async function news() {
      const rows = await load("news");
      if (!rows.length) return empty();
      return `<div class="news">${rows.map((n) => `<a class="news-i" href="https://n.news.naver.com/mnews/article/${esc(n.oid)}/${esc(n.aid)}" target="_blank" rel="noopener">
        <b>${esc(n.title)}</b><p>${esc(n.body)}</p><span class="muted small">${esc(n.office)} · ${esc(n.dt)}</span></a>`).join("")}</div>`;
    }

    // ---------------------------------------------------------------- 투자신호
    async function signal() {
      const rows = await load("signal");
      if (!rows.length) return empty();
      const types = [...new Set(rows.map((r) => r.type))];
      let t = LS.get("ins:sig", "전체");
      if (t !== "전체" && !types.includes(t)) t = "전체";
      body.innerHTML = `<p class="muted small ins-note">재무·시세 데이터에서 규칙으로 뽑은 사실입니다(${esc(rows[0].date)} 기준). 매수·매도 권유가 아닙니다.</p>
        <div class="ins-ctrl"><div class="chips2" id="sc">${["전체", ...types].map((x) => `<button data-t="${esc(x)}">${esc(x)} <span class="muted">${x === "전체" ? rows.length : rows.filter((r) => r.type === x).length}</span></button>`).join("")}</div></div>
        <div id="sl" class="sig-grid"></div>`;
      const draw = () => {
        body.querySelectorAll("#sc button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
        const xs = rows.filter((r) => t === "전체" || r.type === t).sort((a, b) => (b.v || 0) - (a.v || 0));
        body.querySelector("#sl").innerHTML = xs.slice(0, 300).map((r) => `<a class="sig" href="#/${esc(r.code)}/summary">
          <span class="badge">${esc(r.type)}</span><b>${esc(r.name)}</b><span class="muted small">${esc(r.text)}</span></a>`).join("");
      };
      body.querySelector("#sc").onclick = (e) => { const b = e.target.closest("button"); if (b) { t = b.dataset.t; LS.set("ins:sig", t); draw(); } };
      draw();
      return null;
    }

    // ---------------------------------------------------------------- 업종
    async function sector() {
      const [rows, ind, scr] = await Promise.all([load("sector"), load("industry"), api("screen").catch(() => [])]);
      if (!rows.length) return empty();
      const P = [["chg", "1일"], ["r1m", "1개월"], ["r3m", "3개월"], ["r6m", "6개월"], ["ytd", "연초 이후"], ["r1y", "1년"]];
      let per = LS.get("ins:sper", "chg"), pick = null, how = LS.get("ins:show", "bar");
      body.innerHTML = `<div class="ins-ctrl"><div class="seg" id="sp">${P.map(([k, l]) => `<button data-k="${k}">${l}</button>`).join("")}</div>
        <div class="seg" id="sv"><button data-k="bar">막대</button><button data-k="tree">트리맵</button></div>
        <span class="muted small">네이버 업종 분류 · 1일은 네이버 업종 등락률, 기간 수익률은 소속 종목의 월말 종가 대비 시총 가중</span></div>
        <div class="ins-grid2"><section class="card"><h3 id="st">업종 수익률</h3><div id="sch" style="height:${Math.max(420, rows.length * 18)}px"></div></section>
        <section class="card"><h3 id="mt">업종을 누르면 소속 기업</h3><div id="ml" class="tbl-wrap" style="max-height:none"></div></section></div>`;
      const byCode = Object.fromEntries((scr || []).map((r) => [r.code, r]));
      const members = (no) => ind.filter((r) => String(r.sector_no) === String(no)).map((r) => byCode[r.code]).filter(Boolean)
        .sort((a, b) => (b.mktcap || 0) - (a.mktcap || 0));
      let ch = null;
      const draw = () => {
        body.querySelectorAll("#sp button").forEach((b) => b.classList.toggle("on", b.dataset.k === per));
        const label = P.find(([k]) => k === per)[1];
        body.querySelector("#st").textContent = `업종 수익률 · ${label}`;
        body.querySelectorAll("#sv button").forEach((b) => b.classList.toggle("on", b.dataset.k === how));
        const xs = rows.filter((r) => r[per] != null).sort((a, b) => a[per] - b[per]);
        const c = C();
        const mx = Math.max(1, ...xs.map((r) => Math.abs(r[per])));
        const shade = (v) => {                       // 등락 크기만큼 진하게 — 0 근처는 배경에 가깝다
          const t = Math.min(1, Math.abs(v) / mx) * 0.85 + 0.15;
          const hex = (h) => { h = String(h).trim().replace("#", ""); if (h.length === 3) h = [...h].map((x) => x + x).join(""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0); };
          const A = hex(v >= 0 ? c.up : c.down), B = hex(c.surface2);
          return `rgb(${A.map((x, i) => Math.round(x * t + B[i] * (1 - t))).join(",")})`;
        };
        const tree = {
          animation: false,
          tooltip: { backgroundColor: c.surface2, borderColor: c.line, textStyle: { color: c.text, fontSize: 12 },
            formatter: (p) => { const r = xs[p.data.i]; return `<b>${esc(r.name)}</b><br>${label} ${sign(r[per])}<br>시총 ${fmt.eok(r.mktcap)} · ${fmt.n(r.count)}종목`; } },
          series: [{ type: "treemap", roam: false, nodeClick: false, breadcrumb: { show: false }, width: "100%", height: "100%", top: 0, left: 0,
            itemStyle: { borderColor: c.line, borderWidth: 1, gapWidth: 1 },
            label: { color: c.text, fontSize: 11, formatter: (p) => `${p.name}\n${sign(xs[p.data.i][per], 1)}` },
            data: xs.map((r, i) => ({ name: r.name, value: r.mktcap || 0, i, itemStyle: { color: shade(r[per]) } })) }],
        };
        if (how === "tree") {
          const el = body.querySelector("#sch");
          el.style.height = "640px";
          if (ch) { ch.dispose(); ch = null; }
          ch = chart(el, tree);
          ch.on("click", (p) => { pick = xs[p.data.i]; list(); });
          return;
        }
        body.querySelector("#sch").style.height = `${Math.max(420, rows.length * 18)}px`;
        if (ch && ch.__tree !== false) { ch.dispose(); ch = null; }
        const opt = {
          animation: false, grid: { left: 8, right: 40, top: 8, bottom: 8, containLabel: true },
          tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: c.surface2, borderColor: c.line, textStyle: { color: c.text, fontSize: 12 },
            formatter: (p) => { const r = xs[p[0].dataIndex]; return `<b>${esc(r.name)}</b><br>${label} ${sign(r[per])}<br>시총 ${fmt.eok(r.mktcap)} · ${fmt.n(r.count)}종목`; } },
          xAxis: { type: "value", splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, formatter: (v) => v + "%" } },
          yAxis: { type: "category", data: xs.map((r) => r.name), axisLabel: { color: c.text2, fontSize: 11 }, axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false } },
          series: [{ type: "bar", barMaxWidth: 12, data: xs.map((r) => ({ value: r[per], itemStyle: { color: r[per] >= 0 ? c.up : c.down, borderRadius: r[per] >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3] } })),
            label: { show: true, position: "right", color: c.text2, fontSize: 10, formatter: (p) => sign(p.value, 1) } }],
        };
        if (ch) ch.setOption(opt, true); else { ch = chart(body.querySelector("#sch"), opt); ch.__tree = false; ch.on("click", (p) => { pick = xs[p.dataIndex]; list(); }); }
      };
      const list = () => {
        if (!pick) return;
        const ms = members(pick.no);
        body.querySelector("#mt").textContent = `${pick.name} · ${ms.length}개 기업`;
        body.querySelector("#ml").innerHTML = `<table class="data scr-t"><thead><tr><th class="l">기업</th><th>등락</th><th>시가총액</th><th>PER</th><th>ROE</th></tr></thead><tbody>
          ${ms.map((r) => `<tr><td class="l">${co(r.code, r.name)}</td><td class="${ud(r.chg)}">${sign(r.chg)}</td><td>${fmt.eok(r.mktcap)}</td>
            <td>${r.per == null ? "-" : fmt.n(r.per, 1)}</td><td>${r.roe == null ? "-" : fmt.n(r.roe, 1) + "%"}</td></tr>`).join("")}</tbody></table>`;
      };
      body.querySelector("#sp").onclick = (e) => { const b = e.target.closest("button"); if (b) { per = b.dataset.k; LS.set("ins:sper", per); draw(); } };
      body.querySelector("#sv").onclick = (e) => { const b = e.target.closest("button"); if (b) { how = b.dataset.k; LS.set("ins:show", how); draw(); } };
      draw();
      return null;
    }

    // ---------------------------------------------------------------- 시장: 시장심리 + 지수 + 경제지표
    async function market() {
      const [rows, eco] = await Promise.all([load("market"), load("econ")]);
      // 지표 이름 → 네이버 시장지표 상세(새 탭). 묶음 이름으로 네이버 분류를 정한다. 기준금리는 상세 화면이 없다.
      const CAT = { "환율": "exchange", "국채 금리": "bond", "국내 금리": "domesticInterest",
        "에너지": "energy", "금속": "metals", "해운 운임": "transport" };
      const econLink = (e) => (e.code && CAT[e.group]
        ? `<a class="ext" href="https://m.stock.naver.com/marketindex/${CAT[e.group]}/${encodeURIComponent(e.code)}" target="_blank" rel="noopener">${esc(e.name)}</a>`
        : esc(e.name));
      if (!rows.length) return empty();
      const fgRows = rows.filter((r) => r.fg != null);
      const last = fgRows[fgRows.length - 1] || {};
      const lab = (v) => (v == null ? "-" : v < 25 ? "극단적 공포" : v < 45 ? "공포" : v <= 55 ? "중립" : v < 75 ? "탐욕" : "극단적 탐욕");
      const ago = (n) => fgRows[fgRows.length - 1 - n]?.fg;
      const yr = fgRows.slice(-250).map((r) => r.fg);
      const avg = yr.length ? yr.reduce((a, b) => a + b, 0) / yr.length : null;
      const COMP = [["s_mom", "모멘텀", "코스피 ÷ 125일 평균"], ["s_str", "가격 강도", "코스피의 52주 범위 내 위치"], ["s_vol", "변동성(역)", "20일 변동성 — 낮을수록 탐욕"],
        ["s_fx", "원/달러(역)", "20일 환율 변화 — 원화 강세일수록 탐욕"], ["s_br", "상승 종목 비율", "10일 평균"], ["s_hl", "신고가 vs 신저가", "52주 고가 근처 − 저가 근처 종목 비율"],
        ["s_fr", "외국인 순매수", "코스피 10일 합"]];
      const SP = [["3개월", 63], ["6개월", 126], ["1년", 250], ["3년", 750], ["10년", 2500]];
      let span = LS.get("ins:fgspan", 250);
      body.innerHTML = `<div class="ins-grid2">
        <section class="card"><h3>시장심리 지수 <span class="muted small">독자 계산 · 0 공포 ~ 100 탐욕 · ${ymd(last.date)}</span></h3>
          <div class="fg-now"><div class="fg-val">${last.fg == null ? "-" : fmt.n(last.fg, 1)}</div><div class="fg-lab">${lab(last.fg)}</div>
            <div class="fg-bar"><span style="left:${last.fg || 0}%"></span></div></div>
          <div class="stats">${[["1주 전", ago(5)], ["1달 전", ago(21)], ["1년 평균", avg]].map(([k, v]) =>
            `<div class="stat"><div class="k">${k}</div><div class="v">${v == null ? "-" : fmt.n(v, 1)}</div><div class="muted small">${lab(v)}</div></div>`).join("")}</div>
          <table class="data comp"><thead><tr><th class="l">구성 지표</th><th class="l">설명</th><th>점수</th></tr></thead><tbody>
            ${COMP.map(([k, n, d]) => `<tr><td class="l">${n}</td><td class="l muted">${d}</td><td>${last[k] == null ? "<span class='muted'>쌓는 중</span>" : fmt.n(last[k], 1)}</td></tr>`).join("")}</tbody></table>
          <p class="muted small">각 지표의 최근 1년 백분위를 평균합니다. 시장 폭·외국인 지표는 운영을 시작한 날부터 쌓입니다.</p></section>
        <section class="card"><h3>추이</h3><div class="seg" id="fs">${SP.map(([l, n]) => `<button data-n="${n}">${l}</button>`).join("")}</div>
          <div class="sub">시장심리 지수</div><div id="fgc" style="height:220px"></div>
          <div class="sub">코스피</div><div id="kc" style="height:180px"></div></section></div>
        <h3 class="sec-title" style="margin:20px 0 10px">경제지표</h3>
        <div class="econ">${[...new Set(eco.map((e) => e.group))].map((g) => `<section class="card"><h3>${esc(g)}</h3><table class="data"><tbody>
          ${eco.filter((e) => e.group === g).map((e) => `<tr><td class="l">${econLink(e)}</td><td>${fmt.n(e.price, 2)}</td><td class="${ud(e.chg)}">${sign(e.chg)}</td></tr>`).join("")}</tbody></table></section>`).join("")}</div>`;
      let c1 = null, c2 = null;
      const draw = () => {
        body.querySelectorAll("#fs button").forEach((b) => b.classList.toggle("on", +b.dataset.n === span));
        const xs = rows.slice(-span), c = C();
        const base = (data, name, color, extra = {}) => ({
          animation: false, grid: { left: 8, right: 12, top: 10, bottom: 8, containLabel: true },
          tooltip: { trigger: "axis", backgroundColor: c.surface2, borderColor: c.line, textStyle: { color: c.text, fontSize: 12 } },
          xAxis: { type: "category", data: xs.map((r) => ymd(r.date)), axisLabel: { color: c.muted, fontSize: 10, hideOverlap: true }, axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false } },
          yAxis: { type: "value", scale: true, splitNumber: 4, splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 10 }, ...extra.y },
          series: [{ type: "line", name, data, symbol: "none", connectNulls: true, lineStyle: { width: 2, color }, itemStyle: { color }, ...extra.s }],
        });
        const o1 = base(xs.map((r) => r.fg), "시장심리", c.accent, { y: { min: 0, max: 100, scale: false },
          s: { markLine: { silent: true, symbol: "none", lineStyle: { color: c.muted, type: "dashed" }, label: { color: c.muted, fontSize: 10 }, data: [{ yAxis: 25 }, { yAxis: 50 }, { yAxis: 75 }] } } });
        const o2 = base(xs.map((r) => r.kospi), "코스피", c.s1);
        if (c1) { c1.setOption(o1, true); c2.setOption(o2, true); } else { c1 = chart(body.querySelector("#fgc"), o1); c2 = chart(body.querySelector("#kc"), o2); }
      };
      body.querySelector("#fs").onclick = (e) => { const b = e.target.closest("button"); if (b) { span = +b.dataset.n; LS.set("ins:fgspan", span); draw(); } };
      draw();
      return null;
    }

    const R = { feed, disclosure, research, news, signal, sector, market };
    const html = await R[tab]();
    if (html != null) body.innerHTML = html;
  };
})();
