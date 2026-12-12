/* 가치평가(밴드) — 종목 화면의 '가치평가' 탭.  #/<code>/sim
 * Stkapp '가치평가 시뮬레이터'를 옮긴 것: 평가방식(PER·POR·PBR·PEG) × 목표배수로 목표가를 내고,
 * 과거 배수 분포로 주가 밴드와 배수 추이를 그린다.
 * 데이터는 company JSON 하나로 끝난다 — 연간 재무(DART, 없으면 네이버) + 네이버 추정(E) 3년 + 월봉 + 현재가.
 *  - 연도 지표는 그 해 12/28에 찍고 사이를 직선으로 잇는다(Stkapp와 같다). 적자(≤0)인 구간은 밴드를 비운다.
 *  - 밴드 = 보이는 기간의 월별 배수 중 5~95% 구간의 최소~최대를 4단계로. 평균 = 같은 구간 평균.
 *  - 내가 고친 재무 값(추정 등)은 이 브라우저에만 저장한다(localStorage stk:val:est:<code>).
 *  - EV/EBITDA는 감가상각비가 시트에 없어 뺐다.
 */
(() => {
  "use strict";
  const TYPES = {
    PER: { name: "PER", desc: "순이익(지배)", key: "np", def: 10, step: 1 },
    POR: { name: "POR", desc: "영업이익", key: "op", def: 10, step: 1 },
    PBR: { name: "PBR", desc: "자본총계(지배)", key: "equity", def: 1, step: 0.1 },
    PEG: { name: "PEG", desc: "순이익 × 성장률(%)", key: "peg", def: 1, step: 0.1 },
  };
  const COLS = [["revenue", "매출액"], ["op", "영업이익"], ["np", "순이익(지배)"], ["equity", "자본(지배)"]];
  const SPANS = [[1, "1년"], [2, "2년"], [3, "3년"], [5, "5년"], [10, "10년"], [0, "전체"]];
  const DAY = 86400000;

  window.STK_VAL = function render(view, co, h) {
    const { fmt, esc, css, LS, echarts, charts, rows, viewMode } = h;
    const code = co.code;
    const s = co.snap || {};
    const price = s.price;
    const shares = co.shares?.issued || (s.mktcap && price ? s.mktcap / price : null);   // 주
    const type = TYPES[LS.get("val:type", "POR")] ? LS.get("val:type", "POR") : "POR";
    const T = TYPES[type];
    const mult = Number(LS.get(`val:mult:${type}`, T.def)) || T.def;
    const span = LS.get("val:span", 5);
    const edits = LS.get(`val:est:${code}`, {});

    // ---------------------------------------------------------------- 연도별 재무 (억원)
    const dart = rows(co.Y);
    const nv = rows(co.N).filter((r) => r.freq === "Y");
    const years = new Map();
    for (const r of nv) {
      const y = +String(r.period).slice(0, 4);
      years.set(y, { y, est: !!r.est, src: r.est ? "추정" : "네이버", revenue: r.revenue, op: r.op, np: r.np_ctrl ?? r.np,
        equity: r.bps && shares ? (r.bps * shares) / 1e8 : null });
    }
    for (const r of dart) {                                   // 실적은 DART가 우선
      if (r.y == null) continue;
      const o = years.get(+r.y) || { y: +r.y };
      years.set(+r.y, { ...o, y: +r.y, est: false, src: "DART",
        revenue: r.revenue ?? o.revenue, op: r.op ?? o.op, np: r.np_ctrl ?? r.np ?? o.np, equity: r.equity_ctrl ?? r.equity ?? o.equity });
    }
    // 추정은 컨센서스 3개년(올해~+2년)이 온다. 커버리지가 없는 종목은 빈 줄을 만들어 두고 직접 채우게 한다
    const y0 = new Date().getFullYear();
    for (let y = y0; y <= y0 + 2; y++) if (!years.has(y)) years.set(y, { y, est: true, src: "입력" });
    const fin = [...years.values()].sort((a, b) => a.y - b.y).slice(-13);   // 과거 10년 + 추정 3년
    for (const r of fin) {
      for (const [k] of COLS) {
        const e = edits[r.y]?.[k];
        if (e != null && e !== "") { r[k] = Number(e); r["edit_" + k] = true; }
      }
    }
    fin.forEach((r, i) => {                                   // PEG 지표 = 순이익 × 전년 대비 성장률(%)
      const p = fin[i - 1];
      r.g = p && r.np > 0 && p.np > 0 && p.y === r.y - 1 ? (r.np / p.np - 1) * 100 : null;
      r.peg = r.g > 0 ? r.np * r.g : null;
    });

    // ---------------------------------------------------------------- 시계열 (월말 종가 + 오늘)
    const knots = fin.filter((r) => r[T.key] != null).map((r) => [Date.UTC(r.y, 11, 28), r[T.key]]);
    const metricAt = (t) => {                                // 연도 지표를 직선으로 잇고, 양끝 바깥은 평평하게
      if (!knots.length) return null;
      if (t <= knots[0][0]) return knots[0][1];
      if (t >= knots[knots.length - 1][0]) return knots[knots.length - 1][1];
      for (let i = 1; i < knots.length; i++) {
        const [t1, v1] = knots[i];
        if (t <= t1) { const [t0, v0] = knots[i - 1]; return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0); }
      }
      return null;
    };
    const capOf = (close) => (close && shares ? (close * shares) / 1e8 : null);              // 억원
    const px = (co.P || []).filter((p) => p[1]).map(([ym, close]) => {
      const y = +ym.slice(0, 4), m = +ym.slice(4, 6);
      return [Math.min(Date.UTC(y, m, 0), Date.now()), close];                                // 그 달 말일
    });
    const now = Date.now();
    if (price) {
      if (px.length && now - px[px.length - 1][0] < 20 * DAY) px[px.length - 1] = [now, price];
      else px.push([now, price]);
    }
    const firstPos = fin.find((r) => r[T.key] > 0);
    const fromFin = firstPos ? Date.UTC(firstPos.y, 0, 1) : null;                          // 지표가 없는 앞은 자른다
    let start = span ? now - span * 365.25 * DAY : (px[0]?.[0] ?? now);
    if (fromFin) start = Math.max(start, fromFin);
    const end = fin.length ? Date.UTC(fin[fin.length - 1].y, 11, 31) : now;
    const multAt = (t, close) => { const m = metricAt(t); return m > 0 && close ? capOf(close) / m : null; };
    const hist = px.map(([t, c]) => [t, t >= (fromFin ?? 0) ? multAt(t, c) : null]);

    // ---------------------------------------------------------------- 밴드·평균·현재
    const vis = hist.filter(([t, v]) => t >= start && v > 0 && v < 300).map(([, v]) => v).sort((a, b) => a - b);
    let bands = [], avg = null;
    if (vis.length >= 3) {
      const q = (p) => vis[Math.min(vis.length - 1, Math.max(0, Math.round((vis.length - 1) * p)))];
      const lo = q(0.05), hi = q(0.95);
      const f = vis.filter((v) => v >= lo && v <= hi);
      avg = f.reduce((a, b) => a + b, 0) / f.length;
      let mn = Math.min(...f), mx = Math.max(...f);
      if (mx <= mn) mx = mn + (T.step < 1 ? 1 : 5);
      const st = (mx - mn) / 3;
      bands = [...new Set([0, 1, 2, 3].map((i) => +(mn + st * i).toFixed(1)).filter((v) => v > 0))];
    }
    const todayM = multAt(now, price);

    const thisYear = new Date().getFullYear();
    const target = (y) => {
      const r = fin.find((x) => x.y === y);
      const m = r?.[T.key];
      if (!(m > 0) || !shares) return null;
      const tp = (m * mult * 1e8) / shares;
      return { tp, up: price ? (tp / price - 1) * 100 : null, cap: m * mult };
    };

    // ---------------------------------------------------------------- 화면
    const seg = (name, items, cur) => `<div class="seg" data-vseg="${name}">${items.map(([v, t]) =>
      `<button data-v="${v}" class="${String(cur) === String(v) ? "on" : ""}">${t}</button>`).join("")}</div>`;
    const kcard = (title, main, sub, cls = "") => `<div class="vcard"><div class="muted small">${title}</div><b class="${cls}">${main}</b><div class="small ${cls}">${sub}</div></div>`;
    const signCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
    const pctS = (v) => (v == null ? "-" : `${v > 0 ? "+" : ""}${fmt.n(v, 1)}%`);
    const tgtCards = [0, 1, 2].map((d) => {
      const y = thisYear + d, t = target(y);
      return t ? kcard(`목표가 (${String(y).slice(2)}년)`, fmt.won(Math.round(t.tp)), `${fmt.eok(t.cap)} · ${pctS(t.up)}`, signCls(t.up))
        : kcard(`목표가 (${String(y).slice(2)}년)`, "-", `${T.desc} 없음`);
    }).join("");
    const bUp = s.target_price && price ? (s.target_price / price - 1) * 100 : null;

    const box = document.createElement("div");
    box.className = "val";
    box.innerHTML = `
      <div class="vctrl">
        ${seg("type", Object.keys(TYPES).map((k) => [k, `${k}`]), type)}
        <label class="vmult">목표 ${T.name}<input type="number" step="${T.step}" min="0" value="${mult}" data-vmult> 배</label>
        <span class="muted small">지표: ${esc(T.desc)}</span>
      </div>
      <div class="vcards">
        ${kcard("현재가", fmt.won(price), `시총 ${fmt.cap(s.mktcap)} · 현재 ${T.name} ${todayM ? fmt.n(todayM, 1) + "배" : "-"}`)}
        ${tgtCards}
        ${kcard("증권사 평균 목표가", fmt.won(s.target_price), s.target_price ? `현재가 대비 ${pctS(bUp)}` : "컨센서스 없음", signCls(bUp))}
      </div>
      <div class="vctrl">${seg("span", SPANS, span)}<span class="sp"></span>
        <span class="muted small">밴드 = 보이는 기간 배수의 5~95% 구간 · 평균 ${avg ? fmt.n(avg, 1) + "배" : "-"}</span></div>
      <div class="grid"></div>
      <div class="sec-title">연도별 재무 <span class="muted small" style="font-weight:400">억원 · 칸을 고치면 바로 다시 계산 (이 브라우저에 저장)</span></div>
      <div class="card wide"><div class="tbl-wrap">${finTable()}</div>
        <div class="vfoot"><span class="muted small">${type === "PEG" ? "PEG 성장률 = 전년 대비 순이익 증가율. 적자이거나 전년이 적자면 비움. " : ""}(E) = 증권사 추정 평균(네이버, 올해만) — 빈 추정 칸은 직접 넣으면 그해 목표가가 나온다. 자본(지배)은 DART가 없으면 BPS × 주식수.</span>
        <button class="btn" data-vreset ${Object.keys(edits).length ? "" : "disabled"}>고친 값 되돌리기</button></div></div>`;
    view.appendChild(box);
    const g = box.querySelector(".grid");

    function finTable() {
      const head = `<tr><th>연도</th>${COLS.map(([, n]) => `<th>${n}</th>`).join("")}<th>${type === "PEG" ? "성장률" : T.name + "(연말)"}</th></tr>`;
      const body = fin.map((r) => {
        const yEnd = px.filter(([t]) => t <= Date.UTC(r.y, 11, 31)).slice(-1)[0];
        const m = type === "PEG" ? (r.g != null ? fmt.pct(r.g, 0) : "-")
          : (yEnd && r.y <= thisYear && r[T.key] > 0 ? fmt.n(capOf(yEnd[1]) / r[T.key], 1) + "배" : "-");
        return `<tr class="${r.est ? "est" : ""}"><td>${r.y}${r.est ? "(E)" : ""}</td>${COLS.map(([k]) =>
          `<td><input class="vin ${r["edit_" + k] ? "edited" : ""}" data-y="${r.y}" data-k="${k}" value="${r[k] == null ? "" : Math.round(r[k]).toLocaleString("ko-KR")}" inputmode="numeric"></td>`).join("")}<td>${m}</td></tr>`;
      }).join("");
      return `<table class="data vtbl"><thead>${head}</thead><tbody>${body}</tbody></table>`;
    }

    // ---------------------------------------------------------------- 차트 두 장 (축은 하나씩)
    const C = { s: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--s${i}`)), text: css("--text"), text2: css("--text2"),
      muted: css("--muted"), line: css("--line"), surface2: css("--surface2") };
    const yrTicks = fin.map((r) => r.y);
    const tName = `목표 ${fmt.n(mult, T.step < 1 ? 1 : 0)}배`;
    const flat = (v) => [[start, v], [end, v]];
    // 밴드 선은 연말 지점에서만 꺾이는 직선이라 그 점들만 보내면 된다
    const kts = [...new Set([start, end, ...knots.map(([t]) => t).filter((t) => t > start && t < end)])].sort((a, b) => a - b);
    const bandLine = (m) => kts.map((t) => { const v = metricAt(t); return [t, v > 0 && shares ? (v * m * 1e8) / shares : null]; });
    const pxVis = px.filter(([t]) => t >= start);

    const lines = [
      ...bands.map((b, i) => ({ name: `${fmt.n(b, 1)}배`, kind: "band", m: b, color: C.s[[0, 2, 4, 6][i]] })),
      { name: tName, kind: "key", m: mult, color: C.s[1] },
      ...(avg ? [{ name: `평균 ${fmt.n(avg, 1)}배`, kind: "key", m: avg, color: C.s[5] }] : []),
      ...(todayM > 0 && todayM < 300 ? [{ name: `현재 ${fmt.n(todayM, 1)}배`, kind: "key", m: todayM, color: C.s[3] }] : []),
    ];

    if (viewMode() === "table") {
      const head = `<tr><th>연도</th><th>${T.desc}</th>${lines.map((l) => `<th>${esc(l.name)} 주가</th>`).join("")}</tr>`;
      const body = fin.filter((r) => r[T.key] > 0).map((r) => `<tr><td>${r.y}${r.est ? "(E)" : ""}</td><td>${fmt.eok(r[T.key])}</td>${lines.map((l) =>
        `<td>${shares ? fmt.won(Math.round((r[T.key] * l.m * 1e8) / shares)) : "-"}</td>`).join("")}</tr>`).join("");
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>${T.name} 밴드 — 연도별 밴드 주가</h3><div class="tbl-wrap"><table class="data"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
      g.appendChild(el);
    } else if (!knots.length || !pxVis.length || !shares) {
      g.insertAdjacentHTML("beforeend", `<div class="card wide"><div class="empty">${esc(T.desc)} 또는 주가 데이터가 없어 밴드를 그릴 수 없습니다.</div></div>`);
    } else {
      const base = (title) => ({
        animation: false,
        textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif" },
        grid: { left: 8, right: 16, top: 44, bottom: 8, containLabel: true },
        legend: { top: 0, left: 0, itemWidth: 14, itemHeight: 8, textStyle: { color: C.text2, fontSize: 12 } },
        tooltip: { trigger: "axis", backgroundColor: C.surface2, borderColor: C.line, textStyle: { fontSize: 12, color: C.text },
          axisPointer: { type: "line", lineStyle: { color: C.muted } } },
        xAxis: { type: "time", min: start, max: end, axisLine: { lineStyle: { color: C.line } },
          axisLabel: { color: C.muted, fontSize: 11, hideOverlap: true, formatter: (v) => { const d = new Date(v), yy = String(d.getFullYear()).slice(2);
            return d.getMonth() === 0 ? `${yy}년` : `${yy}.${String(d.getMonth() + 1).padStart(2, "0")}`; } },
          splitLine: { show: false } },
        yAxis: { type: "value", scale: true, splitNumber: 4, splitLine: { lineStyle: { color: C.line } },
          axisLabel: { color: C.muted, fontSize: 11, showMaxLabel: false } },
        aria: { enabled: true },
        title: { show: false, text: title },
      });
      const mk = (title, sub, opt) => {
        const el = document.createElement("div");
        el.className = "card wide";
        el.innerHTML = `<h3>${esc(title)}</h3><div class="sub">${esc(sub)}</div><div class="body"><div class="chart vchart"></div></div>`;
        g.appendChild(el);
        const ch = echarts.init(el.querySelector(".chart"), null, { renderer: "svg" });
        ch.setOption(opt);
        charts.push(ch);
      };
      const lineS = (name, data, color, o = {}) => ({ name, type: "line", data, symbol: "none", connectNulls: false, itemStyle: { color },
        lineStyle: { width: o.width || 1.5, type: o.dash ? "dashed" : "solid", color }, z: o.z || 2, tooltip: o.tip === false ? { show: false } : undefined });

      // 1) 주가 밴드 — 주가(원) vs 지표 × 배수 ÷ 주식수
      const o1 = base("주가 밴드");
      o1.yAxis.axisLabel.formatter = (v) => fmt.n(v);
      // 바깥 밴드가 폭발해도(적자 직후 등) 주가가 눌리지 않게, 축은 주가·목표·평균·현재 선에 맞춘다(Stkapp와 같다)
      const core = [...pxVis.map(([, v]) => v), ...lines.filter((l) => l.kind === "key").flatMap((l) => bandLine(l.m).map(([, v]) => v))]
        .filter((v) => v > 0);
      const pMax = Math.max(...pxVis.map(([, v]) => v));
      o1.yAxis.scale = false;
      o1.yAxis.min = 0;
      o1.yAxis.max = Math.max(Math.max(...core) * 1.1, pMax * 1.5);
      o1.tooltip.valueFormatter = (v) => (v == null ? "-" : fmt.won(Math.round(v)));
      o1.series = [
        lineS("주가", pxVis, C.text, { width: 2, z: 5 }),
        ...lines.map((l) => lineS(l.name, bandLine(l.m), l.color, { dash: l.kind === "band", width: l.kind === "band" ? 1 : 2 })),
      ];
      mk(`${T.name} 밴드`, `주가 vs ${T.desc} × 배수 ÷ 주식수 · 원 · 지표는 연말에 찍고 사이를 직선으로 이음`, o1);

      // 2) 배수 추이 — 월말 배수 + 기준선
      const o2 = base("배수 추이");
      o2.yAxis.axisLabel.formatter = (v) => fmt.n(v, 1);
      o2.yAxis.min = 0;
      o2.yAxis.scale = false;
      o2.yAxis.max = Math.max(...lines.filter((l) => l.kind === "key").map((l) => l.m), ...bands.filter((b) => !avg || b <= avg * 2)) * 1.6;
      o2.tooltip.valueFormatter = (v) => (v == null ? "-" : `${fmt.n(v, 2)}배`);
      o2.series = [
        lineS(`${T.name}`, hist.filter(([t]) => t >= start), C.text, { width: 2, z: 5 }),
        ...lines.map((l) => lineS(l.name, flat(l.m), l.color, { dash: l.kind === "band", width: l.kind === "band" ? 1 : 2, tip: false })),
      ];
      mk(`${T.name} 추이`, `월말 시가총액 ÷ ${T.desc}(그 시점 연도 지표를 직선으로 이은 값) · 배`, o2);
    }

    // ---------------------------------------------------------------- 조작
    const rerender = () => h.rerender();
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-vseg] button");
      if (b) {
        const name = b.parentElement.dataset.vseg;
        LS.set(name === "type" ? "val:type" : "val:span", name === "span" ? +b.dataset.v : b.dataset.v);
        return rerender();
      }
      if (e.target.closest("[data-vreset]")) { localStorage.removeItem(`stk:val:est:${code}`); rerender(); }
    });
    box.querySelector("[data-vmult]").addEventListener("change", (e) => {
      const v = parseFloat(e.target.value);
      if (v > 0) { LS.set(`val:mult:${type}`, v); rerender(); }
    });
    box.querySelectorAll(".vin").forEach((inp) => inp.addEventListener("change", () => {
      const all = LS.get(`val:est:${code}`, {});
      const y = inp.dataset.y, k = inp.dataset.k;
      const raw = inp.value.replace(/[^0-9.-]/g, "");
      all[y] = all[y] || {};
      if (raw === "") delete all[y][k]; else all[y][k] = Number(raw);
      if (!Object.keys(all[y]).length) delete all[y];
      LS.set(`val:est:${code}`, all);
      rerender();
    }));
  };
})();
