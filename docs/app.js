/* StkButler — 순수 JS(빌드 도구 없음) + ECharts.
 * 데이터: 구글 로그인(읽기 전용 권한) 후 Sheets API로 시트를 직접 읽는다. 로컬(?local)은 docs/local/*.json.
 * 라우팅: #/<code>/<tab>   예) #/005930/finance
 */
(() => {
  "use strict";
  const CFG = window.STK_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const LS = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem("stk:" + k)) ?? d; } catch { return d; } },
    set: (k, v) => localStorage.setItem("stk:" + k, JSON.stringify(v)),
  };

  const TABS = [
    ["summary", "요약"], ["business", "사업정보"], ["finance", "재무정보"], ["fundamental", "펀더멘탈"],
    ["valuation", "밸류에이션"], ["sim", "가치평가"], ["return", "주주환원"], ["stock", "주식정보"], ["consensus", "컨센서스"],
  ];

  const state = {
    token: null,                     // { access_token, exp }
    user: null,
    universe: [],
    codeRows: null,                  // company 탭 A열(코드) → 행 번호
    cache: new Map(),
    unit: LS.get("unit", "TTM"),     // TTM | Q | Y
    span: LS.get("span", 10),        // 5 | 10 (년)
    view: LS.get("view", "chart"),   // chart | table
    charts: [],
  };
  try {
    const t = JSON.parse(sessionStorage.getItem("stk:token") || "null");
    if (t && t.exp > Date.now() + 60000) state.token = t;
  } catch { /* 무시 */ }

  // ------------------------------------------------------------------ 데이터 (구글시트 직접 읽기)
  // 접근 제어 = 시트 공유 목록. 시트에 '뷰어'로 공유된 구글 계정만 읽을 수 있다(구글이 막는다).
  const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
  const SCOPE = `${SHEETS_SCOPE} openid email profile`;
  const SCOPE_MSG = "구글 동의 화면에서 'Google Sheets 스프레드시트 확인' 항목에 체크해야 합니다. 다시 로그인해서 체크한 뒤 계속을 눌러 주세요.";

  class AuthError extends Error { constructor(m, noAccess = false) { super(m); this.noAccess = noAccess; } }

  async function sheets(range) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${CFG.SHEET_ID}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${state.token.access_token}` } });
    if (r.status === 401) throw new AuthError("로그인이 만료되었습니다. 다시 로그인해 주세요.");
    if (r.status === 403 || r.status === 404) {
      // 동의 화면에서 'Google Sheets' 항목을 체크하지 않으면 토큰에 권한이 없어 403이 난다 — 시트 공유와는 별개
      const body = await r.text().catch(() => "");
      if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(body)) { state.needConsent = true; throw new AuthError(SCOPE_MSG); }
      throw new AuthError("이 계정은 아직 접근 권한이 없습니다.", true);
    }
    if (!r.ok) throw new Error(`시트 읽기 실패 (${r.status})`);
    return (await r.json()).values || [];
  }
  const pad = (c) => String(c).padStart(6, "0");

  async function api(action, params = {}) {
    if (CFG.API_URL === "local") {
      const url = action === "universe" ? "local/universe.json" : action === "company" ? `local/${params.code}.json`
        : action === "biz" ? `local/biz_${params.code}.json`
        : ["screen", "insight"].includes(action) ? `local/${action}${params.tab ? "_" + params.tab : ""}.json` : null;
      if (!url) return action === "me" ? { email: "local@dev", name: "로컬" } : {};
      const r = await fetch(url);
      return r.ok ? r.json() : null;
    }
    if (action === "me") {
      const r = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${state.token.access_token}` } });
      return r.ok ? r.json() : {};
    }
    if (action === "universe") {
      const [h, ...rows] = await sheets("universe!A:F");
      if (!h) return [];
      const i = (k) => h.indexOf(k);
      return rows.filter((r) => r[i("code")] !== undefined && r[i("code")] !== "")
        .map((r) => [pad(r[i("code")]), r[i("name")], r[i("market")], Math.round(Number(r[i("mktcap")] || 0) / 1e8)]);
    }
    if (action === "screen") {             // 스크리너 지표 표 — 세션 동안 한 번만 읽는다
      if (!state.screen) {
        const [h, ...rows] = await sheets("screen!A:CZ");
        state.screen = (rows || []).map((r) => Object.fromEntries(h.map((k, i) => [k, k === "code" ? pad(r[i]) : r[i] === "" ? null : r[i]])));
      }
      return state.screen;
    }
    if (action === "insight") {            // 인사이트 탭 — 10분 동안 다시 읽지 않는다
      const c = (state.insight ||= {})[params.tab];
      if (c && Date.now() - c.t < 600000) return c.rows;
      const [h, ...rows] = await sheets(`${params.tab}!A:Z`);
      const keep = new Set(["code", "rcept_no", "date", "aid", "oid", "id"]);
      const out = (rows || []).map((r) => Object.fromEntries((h || []).map((k, i) => [k, r[i] === "" || r[i] == null ? null : keep.has(k) ? String(r[i]) : r[i]])))
        .map((r) => (r.code && /^\d{1,6}$/.test(r.code) ? { ...r, code: pad(r.code) } : r));
      state.insight[params.tab] = { t: Date.now(), rows: out };
      return out;
    }
    if (action === "biz") {                // 사업정보 — 종목당 한 줄(code, updated, lvl, src, json)
      if (!state.bizRows) {
        const col = await sheets("biz!A:A");
        state.bizRows = new Map(col.map((r, idx) => [pad(r[0] ?? ""), idx + 1]));
      }
      const row = state.bizRows.get(params.code);
      if (!row) return null;
      const v = await sheets(`biz!E${row}`);
      return v[0]?.[0] ? JSON.parse(v[0][0]) : null;
    }
    if (action === "company") {
      if (!state.codeRows) {
        const col = await sheets("company!A:A");
        state.codeRows = new Map(col.map((r, idx) => [pad(r[0] ?? ""), idx + 1]));
      }
      const row = state.codeRows.get(params.code);
      if (!row) return null;
      const v = await sheets(`company!C${row}`);
      return v[0]?.[0] ? JSON.parse(v[0][0]) : null;
    }
    return null;
  }

  // ------------------------------------------------------------------ 로그인 (Google Identity Services 토큰)
  let tokenClient = null;
  function ensureTokenClient() {
    if (tokenClient || !window.google?.accounts?.oauth2) return tokenClient;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CFG.GOOGLE_CLIENT_ID, scope: SCOPE,
      callback: (resp) => {
        if (resp.error) return showLogin("로그인이 취소되었거나 실패했습니다.");
        if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SHEETS_SCOPE)) { state.needConsent = true; return showLogin(SCOPE_MSG); }
        state.needConsent = false;
        state.token = { access_token: resp.access_token, exp: Date.now() + (resp.expires_in - 60) * 1000 };
        sessionStorage.setItem("stk:token", JSON.stringify(state.token));
        start().catch(fail);
      },
    });
    return tokenClient;
  }

  function showLogin(msg, noAccess = false, email = "") {
    $("#app").hidden = true;
    $("#login").hidden = false;
    const e = $("#login-err");
    e.hidden = !msg; e.textContent = msg || "";
    // 권한 없음: 구글시트 기본 '액세스 요청' 화면으로 보낸다(관리자에게 승인 메일이 간다).
    // authuser가 없으면 브라우저의 기본 구글 계정으로 열린다 — 그 계정이 시트 소유자면 요청 화면 대신 시트가 그냥 열린다.
    $("#login-req").hidden = !noAccess;
    $("#req-link").href = `https://docs.google.com/spreadsheets/d/${CFG.SHEET_ID}/edit${email ? "?authuser=" + encodeURIComponent(email) : ""}`;
    $("#switch-btn").onclick = () => { const tc = ensureTokenClient(); if (tc) tc.requestAccessToken({ prompt: "select_account" }); };
    if (!CFG.GOOGLE_CLIENT_ID || !CFG.SHEET_ID) { e.hidden = false; e.textContent = "config.js에 GOOGLE_CLIENT_ID와 SHEET_ID를 넣어 주세요."; return; }
    const box = $("#gsi-btn");
    if (!box.firstChild) {
      box.innerHTML = `<button id="login-btn" class="gbtn">Google 계정으로 로그인</button>`;
      $("#login-btn").addEventListener("click", () => {
        const tc = ensureTokenClient();
        if (!tc) return showLogin("구글 로그인 모듈을 불러오는 중입니다. 잠시 뒤 다시 눌러 주세요.");
        tc.requestAccessToken({ prompt: state.needConsent ? "consent" : "" });   // 권한을 빼먹었으면 동의 화면을 다시 띄운다
      });
    }
  }

  function fail(e) {
    if (e instanceof AuthError) return logout(e.message, e.noAccess);
    showLogin(e.message);
  }

  function logout(msg, noAccess = false) {
    // 토큰은 버리기만 한다. revoke하면 구글에 준 동의 자체가 취소돼 다음 로그인 때 동의 화면을 처음부터 다시 거친다.
    sessionStorage.removeItem("stk:token");
    if (!msg || noAccess) localStorage.removeItem("stk:universe");   // 직접 로그아웃했거나 권한이 없으면 지운다
    state.token = null;
    state.codeRows = null;
    state.screen = null;
    state.insight = null;
    state.cache.clear();
    const email = noAccess ? state.user?.email || "" : "";
    state.user = null;
    showLogin(msg ? msg + (email ? ` (${email})` : "") : "", noAccess, email);
  }

  // 로그인 직후 화면을 바로 띄운다. 종목 목록(약 2,700행)은 지난번 것을 먼저 쓰고, 시트에서 새로 받아 바꾼다.
  async function start() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    const cached = LS.get("universe", null)?.rows || [];
    state.universe = cached;
    const [, code] = location.hash.split("/");
    const needsList = !code || code === "watch";                   // 홈·관심기업만 종목 목록이 있어야 그릴 수 있다
    if (cached.length || !needsList) route();
    else $("#view").innerHTML = `<div class="loading">종목 목록을 불러오는 중…</div>`;
    const me = api("me").then((u) => {
      state.user = u;
      $("#who").textContent = u?.email ? `${u.name || ""} (${u.email})` : "";
    }).catch(() => {});
    try {
      state.universe = (await api("universe")) || [];
    } catch (e) {
      await me;                    // 권한 없음 안내에 어느 계정인지 보여 주려고 사용자 정보를 기다린다
      throw e;
    }
    try { LS.set("universe", { t: Date.now(), rows: state.universe }); } catch { /* 저장 공간 부족은 무시 */ }
    const [, now] = location.hash.split("/");
    if (!now || now === "watch") route();                         // 새 목록으로 홈·관심기업을 다시 그린다
  }

  // ------------------------------------------------------------------ 숫자
  const fmt = {
    n: (v, d = 0) => v == null || isNaN(v) ? "-" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: d, minimumFractionDigits: d }),
    eok: (v) => {           // 억원 → 조/억
      if (v == null || isNaN(v)) return "-";
      const a = Math.abs(v);
      return a >= 10000 ? `${fmt.n(v / 10000, a >= 100000 ? 0 : 1)}조` : `${fmt.n(v)}억`;
    },
    won: (v) => (v == null ? "-" : `${fmt.n(v)}원`),
    pct: (v, d = 1) => (v == null || isNaN(v) ? "-" : `${fmt.n(v, d)}%`),
    x: (v) => (v == null || isNaN(v) ? "-" : `${fmt.n(v, 2)}배`),
    cap: (won) => fmt.eok(won / 1e8),
  };
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const pct = (a, b) => { const v = div(a, b); return v == null ? null : v * 100; };   // 값이 없으면 0%가 아니라 빈칸

  // ------------------------------------------------------------------ 데이터 → 시계열
  const rows = (t) => (t?.d || []).map((r) => Object.fromEntries(t.k.map((k, i) => [k, r[i]])));
  const FLOW = ["revenue", "op", "np", "cogs", "sga", "np_ctrl", "cfo", "cfi", "cff", "capex", "div_paid", "buyback"];

  /** 단위(TTM/Q/Y)·기간에 맞춘 재무 시계열 [{label, ...}] — DART가 아직 없으면 네이버 요약재무로 대신한다. */
  function series(co, unit = state.unit, span = state.span) {
    let q = rows(co.Q);
    let y = rows(co.Y);
    const nv = rows(co.N).filter((r) => !r.est);
    const fromNaver = !q.length && !y.length;
    if (!q.length) q = nv.filter((r) => r.freq === "Q").map((r) => ({ p: r.period, revenue: r.revenue, op: r.op, np: r.np, np_ctrl: r.np_ctrl }));
    if (!y.length) y = nv.filter((r) => r.freq === "Y").map((r) => ({ y: +r.period.slice(0, 4), revenue: r.revenue, op: r.op, np: r.np, np_ctrl: r.np_ctrl, dps: r.dps }));

    let out;
    if (unit === "Y") {
      out = y.map((r) => ({ ...r, label: String(r.y), key: `${r.y}12` }));
      out = out.slice(-span);
    } else {
      out = q.map((r) => ({ ...r, label: `${r.p.slice(2, 4)}.${r.p.slice(4, 6)}`, key: r.p }));
      if (unit === "TTM") {
        out = out.map((r, i) => {
          const win = out.slice(Math.max(0, i - 3), i + 1);
          const o = { ...r };
          for (const k of FLOW) {
            const vals = win.map((w) => w[k]);
            o[k] = win.length === 4 && vals.every((v) => v != null) ? vals.reduce((a, b) => a + b, 0) : null;
          }
          return o;
        }).filter((r) => r.revenue != null || r.op != null);
      }
      out = out.slice(-span * 4);
    }
    // 연간 전체 재무제표(현금흐름·매출원가 등)는 연간만 있다 → 분기/TTM 화면에선 연말 행에 붙여 쓴다
    out.fromNaver = fromNaver;
    return out;
  }

  function yearly(co, span = state.span) {
    let y = rows(co.Y);
    if (!y.length) {
      y = rows(co.N).filter((r) => r.freq === "Y" && !r.est)
        .map((r) => ({ y: +r.period.slice(0, 4), revenue: r.revenue, op: r.op, np: r.np, np_ctrl: r.np_ctrl, dps: r.dps }));
    }
    return y.slice(-span).map((r) => ({ ...r, label: String(r.y) }));
  }

  /** 월별 주가 + TTM 이익/자본으로 만든 PER·PBR·시총 */
  function monthlyValuation(co) {
    const shares = co.shares?.issued || (co.snap?.mktcap && co.snap?.price ? co.snap.mktcap / co.snap.price : null);
    const q = series(co, "TTM", 50);
    const byKey = q.map((r) => [r.key, r]);
    const qRaw = rows(co.Q);
    return (co.P || []).map(([ym, close, fr]) => {
      // 그 달에 '이미 공시된' 최근 분기 — 분기말 + 2개월 이후부터 반영
      let last = null;
      for (const [k, r] of byKey) if (addMonths(k, 2) <= ym) last = r;
      let eq = null;
      for (const r of qRaw) if (addMonths(r.p, 2) <= ym && r.equity != null) eq = r.equity;
      const cap = shares && close ? (close * shares) / 1e8 : null;  // 억원 (현재 주식수 기준 근사)
      const np = last ? (last.np_ctrl ?? last.np) : null;
      return { ym, label: `${ym.slice(2, 4)}.${ym.slice(4)}`, close, fr, cap,
        per: np > 0 ? cap / np : null, pbr: eq > 0 ? cap / eq : null, np };
    });
  }
  function addMonths(yyyymm, n) {
    let y = +yyyymm.slice(0, 4), m = +yyyymm.slice(4, 6) + n;
    while (m > 12) { m -= 12; y++; }
    return `${y}${String(m).padStart(2, "0")}`;
  }

  // ------------------------------------------------------------------ 차트
  const SER = () => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--s${i}`));
  const C = () => ({ s: SER(), up: css("--up"), down: css("--down"), text: css("--text"), text2: css("--text2"), line: css("--line"), muted: css("--muted"), surface: css("--surface"), surface2: css("--surface2") });

  function disposeCharts() { state.charts.forEach((c) => c.dispose()); state.charts = []; }

  /**
   * card(container, {title, sub, data, x, series:[{name,key,type,color,stack,dashed,area}], fmt, note, wide})
   * 축은 하나만 쓴다(단위가 다른 값은 별도 카드).
   */
  function card(root, o) {
    const el = document.createElement("div");
    el.className = "card" + (o.wide ? " wide" : "");
    el.innerHTML = `<h3>${esc(o.title)}</h3>${o.sub ? `<div class="sub">${esc(o.sub)}</div>` : ""}<div class="body"></div>${o.note ? `<div class="note">${esc(o.note)}</div>` : ""}`;
    root.appendChild(el);
    const body = $(".body", el);
    const data = (o.data || []).filter((r) => o.series.some((s) => r[s.key] != null));
    if (!data.length) {
      body.innerHTML = `<div class="empty">${esc(o.empty || "데이터가 아직 없습니다.\n새벽 배치가 채우면 표시됩니다.")}</div>`;
      return el;
    }
    const f = o.fmt || fmt.eok;
    if (state.view === "table") {
      body.innerHTML = tableHtml(data, o.series, f);
      return el;
    }
    const box = document.createElement("div");
    box.className = "chart";
    body.appendChild(box);
    const c = C();
    const chart = echarts.init(box, null, { renderer: "svg" });
    const many = data.length > 24;
    chart.setOption({
      animation: false,
      textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif" },
      grid: { left: 8, right: 12, top: 34, bottom: 8, containLabel: true },
      legend: o.series.length > 1 ? { top: 0, left: 0, itemWidth: 10, itemHeight: 10, icon: "roundRect", textStyle: { color: c.text2, fontSize: 12 } } : undefined,
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => f(v),
        backgroundColor: c.surface2, borderColor: c.line, textStyle: { fontSize: 12, color: c.text },
        axisPointer: { type: o.series.some((s) => s.type === "line") ? "line" : "shadow", shadowStyle: { color: "rgba(128,128,128,.12)" }, lineStyle: { color: c.muted } },
      },
      xAxis: {
        type: "category", data: data.map((r) => r.label), axisTick: { show: false },
        axisLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, hideOverlap: true },
      },
      yAxis: {
        type: "value", scale: !!o.scale, splitNumber: 4,
        splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => f(v) },
      },
      series: o.series.map((s, i) => {
        const color = s.color || c.s[i % 8];
        const base = { name: s.name, data: data.map((r) => r[s.key] ?? null), itemStyle: { color } };
        if (s.type === "line") {
          return { ...base, type: "line", symbol: many ? "none" : "circle", symbolSize: 6, connectNulls: true,
            lineStyle: { width: 2, type: s.dashed ? "dashed" : "solid", color },
            areaStyle: s.area ? { opacity: 0.12 } : undefined };
        }
        return { ...base, type: "bar", stack: s.stack, barMaxWidth: 18, barGap: "20%",
          itemStyle: { color, borderRadius: s.stack ? 0 : [3, 3, 0, 0], borderColor: s.stack ? c.surface : undefined, borderWidth: s.stack ? 1 : 0,
            decal: s.hatch ? { symbol: "rect", dashArrayX: [1, 0], dashArrayY: [2, 3], rotation: Math.PI / 4, color: "rgba(255,255,255,.55)" } : undefined } };
      }),
      aria: { enabled: true, decal: { show: false } },
    });
    state.charts.push(chart);
    return el;
  }

  function tableHtml(data, ser, f) {
    const head = `<tr><th>항목</th>${data.map((r) => `<th>${esc(r.label)}</th>`).join("")}</tr>`;
    const body = ser.map((s) => `<tr><td>${esc(s.name)}</td>${data.map((r) => `<td>${f(r[s.key])}</td>`).join("")}</tr>`).join("");
    return `<div class="tbl-wrap"><table class="data"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }

  function section(view, title) {
    if (title) view.insertAdjacentHTML("beforeend", `<div class="sec-title">${esc(title)}</div>`);
    const g = document.createElement("div");
    g.className = "grid";
    view.appendChild(g);
    return g;
  }

  // ------------------------------------------------------------------ 탭별 카드
  const unitName = () => ({ TTM: "최근 4분기 누적", Q: "분기", Y: "연간" }[state.unit]);

  const CARDS = {
    perf: (g, co) => {
      const d = series(co);
      card(g, { title: "실적", sub: `${unitName()} · 억원`, data: d, series: [
        { name: "매출액", key: "revenue" }, { name: "영업이익", key: "op" }, { name: "순이익", key: "np" }],
        note: d.fromNaver ? "DART 백필 전이라 네이버 요약재무(최근 몇 년)로 표시 중" : "" });
    },
    margin: (g, co) => {
      const d = series(co).map((r) => ({ ...r, opm: pct(r.op, r.revenue), npm: pct(r.np, r.revenue) }));
      card(g, { title: "이익률", sub: unitName(), data: d, fmt: fmt.pct, series: [
        { name: "영업이익률", key: "opm", type: "line" }, { name: "순이익률", key: "npm", type: "line" }] });
    },
    cost: (g, co) => {
      const d = yearly(co).map((r) => ({ ...r }));
      card(g, { title: "매출 구성", sub: "연간 · 매출 = 매출원가 + 판관비 + 영업이익", data: d, series: [
        { name: "매출원가", key: "cogs", stack: "a" }, { name: "판매관리비", key: "sga", stack: "a" }, { name: "영업이익", key: "op", stack: "a" }],
        empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
    },
    balance: (g, co) => {
      const d = series(co, state.unit === "Y" ? "Y" : "Q");
      card(g, { title: "재무현황", sub: "억원 · 자산 = 부채 + 자본", data: d, series: [
        { name: "부채총계", key: "liabilities", stack: "a" }, { name: "자본총계", key: "equity", stack: "a" }] });
    },
    debt: (g, co) => {
      const d = series(co, state.unit === "Y" ? "Y" : "Q").map((r) => ({ ...r,
        debt: div(r.liabilities, r.equity) * 100 || null, cur: div(r.cur_assets, r.cur_liab) * 100 || null }));
      card(g, { title: "안정성", sub: "부채비율 · 유동비율", data: d, fmt: fmt.pct, series: [
        { name: "부채비율", key: "debt", type: "line" }, { name: "유동비율", key: "cur", type: "line" }] });
    },
    cash: (g, co) => {
      const d = yearly(co).map((r) => ({ ...r, fcf: r.cfo != null && r.capex != null ? r.cfo - Math.abs(r.capex) : null }));
      card(g, { title: "현금흐름", sub: "연간 · 억원 · FCF = 영업CF − 유형자산 취득", data: d, series: [
        { name: "영업활동", key: "cfo" }, { name: "투자활동", key: "cfi" }, { name: "재무활동", key: "cff" },
        { name: "FCF", key: "fcf", type: "line" }], empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
    },
    roe: (g, co) => {
      // ROE = TTM 순이익 / 기말 자본 (분기 기준 근사)
      const d = series(co, state.unit === "Y" ? "Y" : "TTM").map((r) => ({ ...r,
        roe: div(r.np_ctrl ?? r.np, r.equity_ctrl ?? r.equity) * 100 || null,
        roa: div(r.np, r.assets) * 100 || null }));
      card(g, { title: "수익성", sub: "ROE · ROA (최근 4분기 순이익 / 기말 자본·자산)", data: d, fmt: fmt.pct, series: [
        { name: "ROE", key: "roe", type: "line" }, { name: "ROA", key: "roa", type: "line" }] });
    },
    growth: (g, co) => {
      const base = series(co, state.unit === "Y" ? "Y" : "TTM", state.span + 1);
      const lag = state.unit === "Y" ? 1 : 4;
      const d = base.map((r, i) => {
        const p = base[i - lag];
        const gr = (a, b) => (p && a != null && b != null && b > 0 ? (a / b - 1) * 100 : null);
        return { ...r, gRev: gr(r.revenue, p?.revenue), gOp: gr(r.op, p?.op) };
      }).slice(lag);
      card(g, { title: "성장성", sub: "전년 대비 증가율 (영업이익은 전년이 흑자일 때만)", data: d, fmt: fmt.pct, series: [
        { name: "매출액 증가율", key: "gRev" }, { name: "영업이익 증가율", key: "gOp" }] });
    },
    price: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "주가", sub: "월봉 종가", data: d, fmt: fmt.won, scale: true, series: [
        { name: "종가", key: "close", type: "line", area: true }] });
    },
    cap: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "시가총액", sub: "월말 종가 × 현재 발행주식수(근사)", data: d, series: [
        { name: "시가총액", key: "cap", type: "line", area: true }] });
    },
    per: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "PER 추이", sub: "시가총액 / 최근 4분기 지배순이익 (공시 2개월 뒤 반영)", data: d, fmt: fmt.x, series: [
        { name: "PER", key: "per", type: "line" }], note: "적자 구간은 비워 둡니다." });
    },
    pbr: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "PBR 추이", sub: "시가총액 / 최근 분기말 자본", data: d, fmt: fmt.x, series: [
        { name: "PBR", key: "pbr", type: "line" }] });
    },
    band: (g, co) => {
      const mv = monthlyValuation(co).slice(-state.span * 12);
      const pers = mv.map((r) => r.per).filter((v) => v > 0 && v < 200).sort((a, b) => a - b);
      if (pers.length < 12) return card(g, { title: "PER 밴드", data: [], series: [{ key: "x" }], empty: "PER 계산에 필요한 이익·주가가 부족합니다." });
      const qtl = (p) => pers[Math.floor((pers.length - 1) * p)];
      const lv = [qtl(0.1), qtl(0.5), qtl(0.9)];
      const d = mv.map((r) => ({ ...r, b0: r.np > 0 ? (r.np * lv[0]) : null, b1: r.np > 0 ? r.np * lv[1] : null, b2: r.np > 0 ? r.np * lv[2] : null }));
      card(g, { title: "PER 밴드", sub: `시가총액 vs 이익 × 과거 PER (하위10% ${fmt.n(lv[0], 1)} · 중앙 ${fmt.n(lv[1], 1)} · 상위10% ${fmt.n(lv[2], 1)}배)`,
        data: d, wide: true, series: [
          { name: "시가총액", key: "cap", type: "line", color: css("--text") },
          { name: `${fmt.n(lv[0], 1)}배`, key: "b0", type: "line", dashed: true, color: css("--s1") },
          { name: `${fmt.n(lv[1], 1)}배`, key: "b1", type: "line", dashed: true, color: css("--s3") },
          { name: `${fmt.n(lv[2], 1)}배`, key: "b2", type: "line", dashed: true, color: css("--s2") }] });
    },
    dps: (g, co) => {
      const d = yearly(co);
      card(g, { title: "주당배당금", sub: "연간 · 보통주", data: d, fmt: fmt.won, series: [{ name: "DPS", key: "dps" }] });
    },
    dyield: (g, co) => {
      const d = yearly(co);
      card(g, { title: "배당수익률 · 배당성향", sub: "연간 (사업보고서 기준)", data: d, fmt: fmt.pct, series: [
        { name: "배당수익률", key: "dyield", type: "line" }, { name: "배당성향", key: "payout", type: "line" }],
        empty: "배당 정보(DART) 백필 후 표시됩니다." });
    },
    shret: (g, co) => {
      const d = yearly(co).map((r) => ({ ...r, dv: r.div_paid != null ? Math.abs(r.div_paid) : null, bb: r.buyback != null ? Math.abs(r.buyback) : null }))
        .map((r) => ({ ...r, ratio: (r.dv != null || r.bb != null) && r.np_ctrl > 0 ? ((r.dv || 0) + (r.bb || 0)) / r.np_ctrl * 100 : null }));
      card(g, { title: "주주환원 금액", sub: "연간 · 억원 · 현금흐름표의 배당금 지급 + 자기주식 취득", data: d, series: [
        { name: "배당금", key: "dv", stack: "a" }, { name: "자사주 매입", key: "bb", stack: "a" }],
        empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
      card(g, { title: "주주환원율", sub: "(배당 + 자사주 매입) / 지배순이익", data: d, fmt: fmt.pct, series: [
        { name: "주주환원율", key: "ratio", type: "line" }], empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
    },
    foreign: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "외국인 보유율", sub: "월별", data: d, fmt: fmt.pct, scale: true, series: [{ name: "외국인 보유율", key: "fr", type: "line" }] });
    },
    estimate: (g, co) => {
      const all = rows(co.N).filter((r) => r.freq === (state.unit === "Q" ? "Q" : "Y"));
      const d = all.map((r) => ({ label: `${r.period.slice(state.unit === "Q" ? 2 : 0, 4)}${state.unit === "Q" ? "." + r.period.slice(4, 6) : ""}${r.est ? "(E)" : ""}`,
        revA: r.est ? null : r.revenue, opA: r.est ? null : r.op, revE: r.est ? r.revenue : null, opE: r.est ? r.op : null }));
      card(g, { title: `실적 · 컨센서스 (${state.unit === "Q" ? "분기" : "연간"})`, sub: "억원 · 빗금 = 증권사 추정 평균(네이버)", data: d, series: [
        { name: "매출액", key: "revA", stack: "r", color: css("--s1") }, { name: "매출액(E)", key: "revE", stack: "r", color: css("--s1"), hatch: true },
        { name: "영업이익", key: "opA", stack: "o", color: css("--s2") }, { name: "영업이익(E)", key: "opE", stack: "o", color: css("--s2"), hatch: true }] });
    },
    consHist: (g, co) => {
      const ch = co.CH || [];
      const periods = [...new Set(ch.map((r) => r[1]))].sort().slice(-2);
      const dates = [...new Set(ch.map((r) => r[0]))].sort();
      const d = dates.map((dt) => {
        const o = { label: dt.slice(2).replaceAll("-", ".") };
        for (const p of periods) { const r = ch.find((x) => x[0] === dt && x[1] === p); o["op" + p] = r ? r[2] : null; }
        return o;
      });
      card(g, { title: "영업이익 컨센서스 변화", sub: "주별 기록 · 억원", data: d, series: periods.map((p, i) => ({ name: `${p.slice(0, 4)}E`, key: "op" + p, type: "line" })),
        empty: "매주 첫 배치에서 한 번씩 쌓입니다. 몇 주 지나면 추이가 보입니다." });
      const t = dates.map((dt) => { const r = ch.find((x) => x[0] === dt); return { label: dt.slice(2).replaceAll("-", "."), tp: r ? r[4] : null }; });
      card(g, { title: "목표주가 변화", sub: "주별 기록", data: t, fmt: fmt.won, series: [{ name: "목표주가", key: "tp", type: "line" }],
        empty: "매주 첫 배치에서 한 번씩 쌓입니다." });
    },
  };

  const LAYOUT = {
    summary: [["재무정보", ["perf", "balance", "cash"]], ["밸류에이션", ["per", "pbr"]], ["주주환원", ["dps"]], ["주식정보", ["price"]]],
    finance: [[null, ["perf", "margin", "cost", "balance", "debt", "cash"]]],
    fundamental: [[null, ["roe", "growth", "margin", "debt"]]],
    valuation: [[null, ["band", "per", "pbr", "cap"]]],
    return: [[null, ["dps", "dyield", "shret"]]],
    stock: [[null, ["price", "foreign"]]],
    consensus: [[null, ["estimate", "consHist"]]],
  };

  // ------------------------------------------------------------------ 화면
  function header(co) {
    const s = co.snap || {};
    const cls = s.chg > 0 ? "up" : s.chg < 0 ? "down" : "";
    const sign = s.chg > 0 ? "▲" : s.chg < 0 ? "▼" : "";
    const tre = co.shares?.issued && co.shares?.treasury != null ? (co.shares.treasury / co.shares.issued) * 100 : null;
    const up = s.target_price && s.price ? (s.target_price / s.price - 1) * 100 : null;
    const roe = rows(co.N).filter((r) => r.freq === "Y" && !r.est).slice(-1)[0]?.roe;
    const watch = LS.get("watch", []);
    return `<div class="co-head">
      <div class="co-title">
        <button class="star ${watch.includes(co.code) ? "on" : ""}" data-star="${co.code}" title="관심기업">★</button>
        <h1>${esc(co.name)}</h1>
        <span class="px ${cls}">${fmt.won(s.price)}</span>
        <span class="${cls}">${sign} ${fmt.pct(Math.abs(s.chg ?? 0), 2)}</span>
      </div>
      <div class="metrics">
        <span>${co.code}</span><span>${esc(co.market || "")}</span>
        <span>시가총액<b>${fmt.cap(s.mktcap)}</b></span>
        <span>ROE<b>${fmt.pct(roe)}</b></span>
        <span>PER<b>${fmt.n(s.per, 2)}</b></span>
        <span>fPER<b>${fmt.n(s.fper, 2)}</b></span>
        <span>PBR<b>${fmt.n(s.pbr, 2)}</b></span>
        <span>배당수익률<b>${fmt.pct(s.div_yield, 2)}</b></span>
        <span>자사주비율<b>${fmt.pct(tre, 2)}</b></span>
        <span>목표주가<b>${fmt.won(s.target_price)}</b>${up != null ? ` <span class="${up >= 0 ? "up" : "down"}" style="border:0;padding:0">(${up >= 0 ? "+" : ""}${fmt.n(up, 1)}%)</span>` : ""}</span>
      </div>
    </div>`;
  }

  function controls(tab) {
    const seg = (name, items, cur) => `<div class="seg" data-seg="${name}">${items.map(([v, t]) =>
      `<button data-v="${v}" class="${String(cur) === String(v) ? "on" : ""}">${t}</button>`).join("")}</div>`;
    const showUnit = !["stock", "valuation", "return", "business", "sim"].includes(tab);
    return `<div class="ctrl">
      ${showUnit ? seg("unit", [["TTM", "4분기누적"], ["Q", "분기"], ["Y", "연도"]], state.unit) : ""}
      ${!["business", "sim"].includes(tab) ? seg("span", [[10, "10년"], [5, "5년"], [3, "3년"]], state.span) : ""}
      <span class="sp"></span>
      ${tab !== "business" ? seg("view", [["chart", "차트"], ["table", "표"]], state.view) : ""}
    </div>`;
  }

  function business(view, co) {
    const i = co.info || {};
    const g = section(view, null);
    const el = document.createElement("div");
    el.className = "card wide";
    const est = i.est_dt ? `${i.est_dt.slice(0, 4)}.${i.est_dt.slice(4, 6)}.${i.est_dt.slice(6, 8)}` : "-";
    const home = i.homepage ? (/^https?:/.test(i.homepage) ? i.homepage : "http://" + i.homepage) : "";
    el.innerHTML = `<h3>기업 개요</h3>
      <dl class="kv" style="margin:12px 0">
        <dt>회사명</dt><dd>${esc(i.corp_name || co.name)}</dd>
        <dt>대표이사</dt><dd>${esc(i.ceo || "-")}</dd>
        <dt>설립일</dt><dd>${est}</dd>
        <dt>결산월</dt><dd>${i.acc_mt ? esc(i.acc_mt) + "월" : "-"}</dd>
        <dt>업종코드</dt><dd>${esc(i.induty_code || "-")}</dd>
        <dt>주소</dt><dd>${esc(i.address || "-")}</dd>
        <dt>홈페이지</dt><dd>${home ? `<a href="${esc(home)}" target="_blank" rel="noopener" style="color:var(--accent)">${esc(i.homepage)}</a>` : "-"}</dd>
        <dt>발행주식수</dt><dd>${co.shares?.issued ? fmt.n(co.shares.issued) + "주" : "-"}${co.shares?.treasury ? ` (자기주식 ${fmt.n(co.shares.treasury)}주)` : ""}</dd>
      </dl>
      ${i.description ? `<h3 style="margin-top:18px">사업 내용</h3><p class="desc">${esc(i.description)}</p>` : ""}`;
    g.appendChild(el);
    CARDS.perf(g, co);
    bizCards(view, co.code);
  }

  /** 사업정보 — 정기보고서 원문에서 뽑은 부문별 매출·수주잔고·가동률·관련 표 (butler/biz.py) */
  async function bizCards(view, code) {
    const box = document.createElement("div");
    box.innerHTML = `<div class="loading">사업보고서 내용을 불러오는 중…</div>`;
    view.appendChild(box);
    let b = state.bizCache?.get(code);
    if (b === undefined) {
      try { b = await api("biz", { code }); } catch (e) { box.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; return; }
      (state.bizCache ||= new Map()).set(code, b);
    }
    if (location.hash.split("/")[2] !== "business" || location.hash.split("/")[1] !== code) return;   // 그사이 다른 화면으로 갔다
    box.innerHTML = "";
    if (!b || !Object.keys(b.src || {}).length) {
      box.innerHTML = `<div class="card wide" style="margin-top:12px"><h3>사업보고서 내용</h3><div class="empty">아직 수집되지 않았습니다. 새벽 배치가 시가총액 큰 종목부터 채웁니다.</div></div>`;
      return;
    }
    const g = section(box, "사업보고서에서 뽑은 내용");
    const per = (p) => `${p.slice(2, 4)}.${p.slice(5, 7)}`;

    // 부문별 매출 (연간) — 최신 보고서의 부문 이름 기준, 그 보고서에 없는 해는 옛 보고서에서
    const segY = Object.keys(b.seg || {}).sort().reverse();
    if (segY.length) {
      const names = [], val = {};
      for (const y of segY) for (const [n, v] of b.seg[y]) {
        if (n === "합계") continue;
        if (y === segY[0] && !names.includes(n)) names.push(n);
        for (const [yy, x] of Object.entries(v)) { (val[n] ||= {}); if (val[n][yy] == null) val[n][yy] = x; }
      }
      const years = [...new Set(names.flatMap((n) => Object.keys(val[n] || {})))].sort();
      const last = years[years.length - 1];
      const top = [...names].sort((a, b2) => Math.abs(val[b2]?.[last] || 0) - Math.abs(val[a]?.[last] || 0));
      const main = top.slice(0, 7), rest = top.slice(7);
      const d = years.map((y) => {
        const o = { label: y };
        for (const n of main) o[n] = val[n]?.[y] ?? null;
        if (rest.length) o.__etc = rest.reduce((a, n) => a + (val[n]?.[y] || 0), 0);
        return o;
      });
      const ser = main.map((n) => ({ name: n, key: n, stack: "s" }));
      if (rest.length) ser.push({ name: "그 외", key: "__etc", stack: "s" });
      card(g, { title: "부문별 매출", sub: "사업보고서 '매출 및 수주상황' · 연간 · 부문 간 내부거래 포함", data: d, series: ser, wide: true });
    }

    // 수주잔고 추이
    const bl = Object.entries(b.bl || {}).sort(([a], [c]) => a.localeCompare(c));
    if (bl.length) {
      card(g, { title: "수주잔고", sub: "정기보고서 '수주상황' 표의 기말 잔고 합계", data: bl.map(([p, x]) => ({ label: per(p), v: x.total })),
        series: [{ name: "수주잔고", key: "v" }] });
      const [lp, lx] = bl[bl.length - 1];
      if (lx.items?.length) {
        const el = document.createElement("div");
        el.className = "card";
        el.innerHTML = `<h3>수주잔고 내역</h3><div class="sub">${per(lp)} 보고서 · 단위 ${esc(lx.unit || "")} → 억원</div>
          <div class="tbl-wrap"><table class="data"><tbody>${lx.items.map(([n, v]) => `<tr><td>${esc(n)}</td><td>${fmt.eok(v)}</td></tr>`).join("")}
          <tr><td><b>합계</b></td><td><b>${fmt.eok(lx.total)}</b></td></tr></tbody></table></div>`;
        g.appendChild(el);
      }
    }

    // 가동률 — 부문별 추이
    const ut = Object.entries(b.ut || {}).sort(([a], [c]) => a.localeCompare(c));
    if (ut.length) {
      const lastRows = ut[ut.length - 1][1].rows || [];
      const labs = lastRows.map((r) => r[0]).slice(0, 8);
      const d = ut.map(([p, x]) => Object.fromEntries([["label", per(p)], ...labs.map((l, i) => ["u" + i, (x.rows || []).find((r) => r[0] === l)?.[1] ?? null]),
        ["tot", x.total ?? null]]));
      const ser = labs.map((l, i) => ({ name: l, key: "u" + i, type: "line" }));
      if (!labs.length) ser.push({ name: "평균", key: "tot", type: "line" });
      card(g, { title: "가동률", sub: "정기보고서 '생산설비' 표 · %", data: d, fmt: fmt.pct, series: ser });
    }

    // 최근 보고서의 관련 표 원본
    if (b.T?.t?.length) {
      const el = document.createElement("div");
      el.className = "card wide biz-raw";
      let sec = "";
      el.innerHTML = `<h3>${esc(b.T.nm || "")} 원문 표</h3>
        <div class="sub">주요 제품 · 원재료 및 생산설비 · 매출 및 수주상황 — <a href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${esc(b.T.rno)}" target="_blank" rel="noopener" style="color:var(--accent)">DART에서 보기</a></div>` +
        b.T.t.map((t) => {
          const h = t.s !== sec ? `<h4>${esc((sec = t.s))}</h4>` : "";
          const [head, ...body] = t.r;
          return `${h}${t.u ? `<div class="unit">단위: ${esc(t.u)}</div>` : ""}<div class="tbl-wrap"><table class="data"><thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>${t.n ? `<div class="note">${esc(t.n)}</div>` : ""}`;
        }).join("");
      g.appendChild(el);
    }
  }

  async function showCompany(code, tab) {
    const view = $("#view");
    disposeCharts();
    view.innerHTML = `<div class="loading">불러오는 중…</div>`;
    let co = state.cache.get(code);
    if (!co) {
      try { co = await api("company", { code }); } catch (e) { if (e instanceof AuthError) return logout(e.message, e.noAccess); view.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; return; }
      if (!co) { view.innerHTML = `<div class="loading">아직 수집되지 않은 종목입니다. 다음 새벽 배치 후 다시 확인해 주세요.</div>`; return; }
      state.cache.set(code, co);
    }
    pushRecent(co);
    $("#updated").textContent = co.updated ? `데이터 기준 ${co.updated}` : "";
    view.innerHTML = header(co) +
      `<div class="tabs">${TABS.map(([k, t]) => `<a class="tab ${k === tab ? "on" : ""}" href="#/${code}/${k}">${t}</a>`).join("")}</div>` +
      controls(tab);
    if (tab === "business") return business(view, co);
    if (tab === "sim") {                       // 가치평가(밴드) — docs/valuation.js
      return window.STK_VAL(view, co, { fmt, esc, css, LS, echarts, rows, charts: state.charts,
        viewMode: () => state.view, rerender: () => showCompany(code, tab) });
    }
    for (const [title, keys] of LAYOUT[tab] || LAYOUT.summary) {
      const g = section(view, title);
      keys.forEach((k) => CARDS[k](g, co));
    }
  }

  function showHome(watchOnly) {
    disposeCharts();
    $("#updated").textContent = "";
    const watch = LS.get("watch", []);
    const list = watchOnly ? state.universe.filter((u) => watch.includes(u[0])) : state.universe.slice(0, 50);
    $("#view").innerHTML = `<div class="home">
      <h2>${watchOnly ? "관심기업" : "시가총액 상위"}</h2>
      ${list.length ? `<div class="list">${list.map(([c, n, m, cap]) =>
        `<a href="#/${c}/summary"><span class="muted">${c}</span><b>${esc(n)}</b><span class="muted">${esc(m)}</span><span style="text-align:right">${fmt.eok(cap)}</span></a>`).join("")}</div>`
        : `<p class="muted">${watchOnly ? "종목 화면에서 ★를 눌러 추가하세요." : "종목 목록이 비어 있습니다. 배치를 먼저 돌려 주세요."}</p>`}
    </div>`;
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === (watchOnly ? "watch" : "home")));
  }

  function route() {
    const [, code, tab] = location.hash.split("/");
    const navKey = code === "insight" ? `insight/${tab || "feed"}`
      : code === "watch" || Object.hasOwn(EMBED, code || "") || window.STK_PAGES?.[code] ? code : !code ? "home" : "";
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === navKey));
    if (Object.hasOwn(EMBED, code || "")) return showEmbed(code, tab);
    if (window.STK_PAGES?.[code]) return showPage(code, tab);
    if (code === "watch") return showHome(true);
    if (/^[0-9A-Z]{6}$/.test(code || "")) return showCompany(code, TABS.some(([k]) => k === tab) ? tab : "summary");
    showHome(false);
  }

  // ------------------------------------------------------------------ 수급 · 급증 (kosdaq-surge 화면을 그대로 품는다)
  // 데이터는 kosdaq-surge 리포의 JSON(같은 github.io 출처)에 그대로 두고, 화면만 iframe으로 붙인다.
  const SURGE_URL = CFG.SURGE_URL || "https://shinkiyeol9814-droid.github.io/kosdaq-surge/";
  const EMBED = { surge: "", flow: "flow", inst: "inst" };
  function embedSrc(kind, sub) {
    const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    const hash = EMBED[kind] ? EMBED[kind] + (sub ? "/" + sub : "") : (sub || "");
    return `${SURGE_URL}?embed=1&theme=${theme}${hash ? "#" + hash : ""}`;
  }
  function showEmbed(kind, sub) {
    disposeCharts();
    $("#updated").textContent = "";
    const cur = $("#embed");
    // 같은 iframe이면 주소의 # 부분만 바꿔 다시 불러오지 않는다
    if (cur && cur.dataset.theme === (document.documentElement.dataset.theme || "dark")) {
      cur.contentWindow.location.replace(embedSrc(kind, sub));
      return;
    }
    $("#view").innerHTML = `<div class="embed-wrap"><iframe id="embed" title="거래대금 급증·수급" src="${esc(embedSrc(kind, sub))}"
      data-theme="${document.documentElement.dataset.theme || "dark"}"></iframe></div>`;
  }

  // ------------------------------------------------------------------ 별도 화면(스크리너·인사이트, docs/*.js)
  function showPage(name, sub) {
    disposeCharts();
    $("#updated").textContent = "";
    const ctx = { view: $("#view"), api, fmt, esc, LS, sub, css, echarts: window.echarts, charts: state.charts,
      onAuth: (e) => (e instanceof AuthError ? (logout(e.message, e.noAccess), true) : false) };
    Promise.resolve(window.STK_PAGES[name](ctx)).catch((e) => { if (!ctx.onAuth(e)) $("#view").innerHTML = `<div class="loading err">${esc(e.message)}</div>`; });
  }

  // ------------------------------------------------------------------ 버전 이력 (docs/changelog.json)
  let changelog = null;
  async function loadChangelog() {
    try {
      changelog = (await (await fetch(`changelog.json?t=${Date.now()}`)).json()).versions || [];
      const btn = $("#ver-btn");
      if (changelog[0]) {
        btn.textContent = `v${changelog[0].v}`;
        const seen = localStorage.getItem("stk:ver-seen");
        btn.classList.toggle("new", seen !== changelog[0].v);       // 새 버전이 나오면 점 표시
      }
    } catch { /* 이력이 없어도 앱은 그대로 */ }
  }
  function showChangelog() {
    if (!changelog?.length) return;
    localStorage.setItem("stk:ver-seen", changelog[0].v);
    $("#ver-btn").classList.remove("new");
    const box = document.createElement("div");
    box.className = "panel";
    box.innerHTML = `<div class="panel-box narrow ver-box"><div class="panel-h"><b>버전 이력</b><button class="x" data-close>×</button></div>
      <div class="ver-list">${changelog.map((v, i) => `<section class="ver-i"><div class="ver-h"><b>v${esc(v.v)}</b>${i === 0 ? '<span class="badge">최신</span>' : ""}
        <span class="muted small">${esc(v.d)}</span></div><ul>${v.items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></section>`).join("")}</div></div>`;
    box.addEventListener("click", (e) => { if (e.target === box || e.target.closest("[data-close]")) box.remove(); });
    document.addEventListener("keydown", function esc_(e) { if (e.key === "Escape") { box.remove(); document.removeEventListener("keydown", esc_); } });
    document.body.appendChild(box);
  }

  // ------------------------------------------------------------------ 테마 (기본 다크)
  function setTheme(t) {
    if (t === "light") document.documentElement.dataset.theme = "light";
    else delete document.documentElement.dataset.theme;
    localStorage.setItem("stk:theme", t);
    $("#theme-btn").textContent = t === "light" ? "다크 모드로" : "라이트 모드로";
  }

  // ------------------------------------------------------------------ 최근 본 종목 / 칩
  function pushRecent(co) {
    let r = LS.get("recent", []).filter((x) => x.code !== co.code);
    r.unshift({ code: co.code, name: co.name, chg: co.snap?.chg });
    LS.set("recent", r.slice(0, 15));
    renderRecent(co.code);
  }
  function renderRecent(cur) {
    const r = LS.get("recent", []);
    $("#recent").innerHTML = r.map((x) => `<li><a href="#/${x.code}/summary" class="${x.code === cur ? "on" : ""}"><span>${esc(x.name)}</span>
      <span class="${x.chg > 0 ? "up" : x.chg < 0 ? "down" : "muted"} small">${x.chg != null ? (x.chg > 0 ? "+" : "") + fmt.n(x.chg, 1) + "%" : ""}</span></a></li>`).join("");
    $("#chips").innerHTML = r.slice(0, 5).map((x) => `<a class="chip" href="#/${x.code}/summary"><b>${esc(x.name)}</b>
      <span class="${x.chg > 0 ? "up" : x.chg < 0 ? "down" : ""}">${x.chg != null ? (x.chg > 0 ? "+" : "") + fmt.n(x.chg, 1) + "%" : ""}</span>
      <button class="x" data-unrecent="${x.code}" title="닫기">×</button></a>`).join("");
  }

  // ------------------------------------------------------------------ 검색
  function setupSearch() {
    const q = $("#q"), ul = $("#sugg");
    let items = [], idx = 0;
    const norm = (s) => s.toLowerCase().replace(/\s/g, "");
    const render = () => {
      ul.hidden = !items.length;
      ul.innerHTML = items.map(([c, n, m], i) => `<li data-code="${c}" class="${i === idx ? "on" : ""}"><span><b>${esc(n)}</b> <span class="muted small">${c}</span></span><span class="muted small">${m}</span></li>`).join("");
    };
    q.addEventListener("input", () => {
      const t = norm(q.value);
      idx = 0;
      if (!t) { items = []; return render(); }
      const starts = [], has = [];
      for (const u of state.universe) {
        const n = norm(u[1]);
        if (n.startsWith(t) || u[0].startsWith(t)) starts.push(u); else if (n.includes(t)) has.push(u);
        if (starts.length >= 10) break;
      }
      items = starts.concat(has).slice(0, 10);
      render();
    });
    const go = (c) => { location.hash = `#/${c}/summary`; q.value = ""; items = []; render(); q.blur(); };
    q.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { idx = Math.min(idx + 1, items.length - 1); render(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { idx = Math.max(idx - 1, 0); render(); e.preventDefault(); }
      else if (e.key === "Enter" && items[idx]) go(items[idx][0]);
      else if (e.key === "Escape") { items = []; render(); q.blur(); }
    });
    ul.addEventListener("mousedown", (e) => { const li = e.target.closest("li"); if (li) go(li.dataset.code); });
    q.addEventListener("blur", () => setTimeout(() => { ul.hidden = true; }, 150));
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement !== q) { e.preventDefault(); q.focus(); }
    });
  }

  // ------------------------------------------------------------------ 이벤트
  document.addEventListener("click", (e) => {
    const s = e.target.closest("[data-seg] button");
    if (s) {
      const name = s.parentElement.dataset.seg, v = s.dataset.v;
      state[name] = name === "span" ? +v : v;
      LS.set(name, state[name]);
      return route();
    }
    const star = e.target.closest("[data-star]");
    if (star) {
      const c = star.dataset.star;
      let w = LS.get("watch", []);
      w = w.includes(c) ? w.filter((x) => x !== c) : [c, ...w];
      LS.set("watch", w);
      star.classList.toggle("on", w.includes(c));
      return;
    }
    const un = e.target.closest("[data-unrecent]");
    if (un) {
      e.preventDefault();
      LS.set("recent", LS.get("recent", []).filter((x) => x.code !== un.dataset.unrecent));
      return renderRecent();
    }
    if (e.target.closest("#menu-btn")) return $("#app").classList.toggle("menu-open");
    if (e.target.id === "scrim") return $("#app").classList.remove("menu-open");
    if (e.target.id === "logout") logout();
    if (e.target.id === "ver-btn") showChangelog();
    if (e.target.id === "theme-btn") {
      setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
      if (!$("#app").hidden) route();          // 차트 색을 새 테마로 다시 그린다
    }
  });
  document.querySelectorAll(".navgrp").forEach((d) => {
    const k = "grp:" + d.dataset.grp;
    if (LS.get(k, true) === false) d.open = false;
    d.addEventListener("toggle", () => LS.set(k, d.open));
  });
  window.addEventListener("hashchange", () => { $("#app").classList.remove("menu-open"); route(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#app").classList.remove("menu-open"); });
  window.addEventListener("resize", () => state.charts.forEach((c) => c.resize()));

  // ------------------------------------------------------------------ 새 배포 자동 반영
  // GitHub Pages는 모든 파일을 10분 캐시(max-age=600)하고, 배포마다 모든 파일의 Last-Modified가 그 시각으로 바뀐다.
  // 서버의 index.html 시각이 지금 페이지(document.lastModified)보다 새로우면, 이 페이지가 쓰는 파일을 캐시를 건너뛰어
  // 다시 받아 HTTP 캐시를 갈아 끼운 뒤 새로고침한다(Ctrl+Shift+R 없이). 화면을 보고 있을 때는 안내만 띄운다.
  const pageTime = Date.parse(document.lastModified) || 0;
  let updating = false;
  async function serverTime() {
    try {
      const r = await fetch(`index.html?t=${Date.now()}`, { method: "HEAD", cache: "no-store" });
      return Date.parse(r.headers.get("last-modified")) || 0;
    } catch { return 0; }
  }
  async function applyUpdate(t) {
    if (updating || sessionStorage.getItem("stk:updated-to") === String(t)) return;   // 이미 한 번 시도했다 — 되풀이하지 않는다
    updating = true;
    sessionStorage.setItem("stk:updated-to", String(t));
    const files = ["./", "index.html", "changelog.json", ...[...document.querySelectorAll("script[src], link[rel=stylesheet]")]
      .map((el) => el.getAttribute("src") || el.getAttribute("href")).filter((u) => u && !/^(https?:)?\/\//.test(u))];
    await Promise.all(files.map((f) => fetch(f, { cache: "reload" }).catch(() => {})));
    location.reload();
  }
  async function checkUpdate(auto) {
    if (CFG.API_URL === "local" || updating || !pageTime) return;
    const t = await serverTime();
    if (t <= pageTime + 1000) return;
    if (auto) return applyUpdate(t);
    const tip = $("#tip");
    tip.innerHTML = `새 버전이 나왔습니다 <button class="link" type="button">지금 적용</button>`;
    tip.hidden = false;
    tip.querySelector("button").onclick = () => applyUpdate(t);
  }
  checkUpdate(true);                                               // 열 때: 바로 최신으로
  document.addEventListener("visibilitychange", () => {            // 다른 탭·앱에 있다 돌아올 때: 보고 있지 않았으니 바로 적용
    if (document.visibilityState === "visible") checkUpdate(true);
  });
  setInterval(() => document.visibilityState === "visible" && checkUpdate(false), 10 * 60 * 1000);   // 보는 중: 안내만

  // ------------------------------------------------------------------ 시작
  document.addEventListener("DOMContentLoaded", () => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    setupSearch();
    renderRecent();
    loadChangelog();
    if (CFG.API_URL === "local" || state.token) start().catch(fail);
    else showLogin();
  });
})();
