/* Stkler — 순수 JS(빌드 도구 없음) + ECharts.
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
    ["valuation", "밸류에이션"], ["return", "주주환원"], ["stock", "주식정보"], ["consensus", "컨센서스"],
  ];
  // 탭 안의 하위 탭 — 주소 #/{코드}/{탭}/{하위}
  const SUBS = {
    finance: [["is", "손익계산서"], ["bs", "재무상태표"], ["cf", "현금흐름표"]],
    fundamental: [["profit", "수익성"], ["growth", "성장성"], ["stable", "안정성"], ["eff", "효율성"]],
    valuation: [["band", "밴드"], ["multiple", "밸류지표"], ["pershare", "주당지표"], ["sim", "가치평가"]],
    return: [["div", "배당"], ["buyback", "자사주"], ["tsr", "투자수익률"], ["holder", "주주현황"]],
    business: [["segment", "사업부문"], ["region", "사업지역"], ["export", "수출실적"], ["util", "수주·가동률"],
      ["rnd", "연구개발비"], ["emp", "임직원"], ["subs", "자회사"], ["raw", "사업의 내용"]],
  };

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

  // ---------------- 진행률: 시트 읽기마다 받은 바이트를 세고, 지난번 크기(localStorage stk:sz)를 분모로 쓴다
  const NET_NAMES = { universe: "종목 목록", company: "기업 데이터", screen: "지표 표", own: "주주·자사주", flow_s: "투자자별 매매",
    biz: "사업보고서", market: "시장 지표", sector: "업종", disclosure: "공시", research: "리포트", news: "뉴스", signal: "투자신호" };
  const NET_GUESS = { universe: 150e3, company: 40e3, screen: 2e6, own: 30e3, flow_s: 12e3, biz: 40e3, market: 400e3,
    sector: 10e3, disclosure: 2e6, research: 400e3, news: 60e3, signal: 60e3 };      // 처음 읽을 때의 어림 크기(바이트)
  const net = { jobs: new Map(), seq: 0, sz: LS.get("sz", {}), tm: LS.get("tm", {}), hide: 0, tick: 0 };
  function netKey(range) {                    // 'company!C123' → 'company!C' (같은 꼴의 읽기끼리 크기를 기억)
    const [tab, a = ""] = range.split("!");
    return `${tab}!${a.replace(/\d+/g, "")}`;
  }
  function netDraw() {
    const jobs = [...net.jobs.values()];
    const live = jobs.filter((j) => !j.done);
    let bar = document.getElementById("netbar");
    if (!bar) {
      bar = document.createElement("div"); bar.id = "netbar"; bar.innerHTML = "<i></i>";
      document.body.appendChild(bar);
    }
    if (!live.length) {                       // 다 받으면 잠깐 100%를 보여 주고 감춘다
      bar.firstChild.style.width = "100%";
      clearTimeout(net.hide);
      net.hide = setTimeout(() => { if (![...net.jobs.values()].some((j) => !j.done)) { bar.classList.remove("on"); net.jobs.clear(); } }, 300);
    } else bar.classList.add("on");
    // 읽기마다 진행 비율 = 받은 양 ÷ 지난번 크기, 그리고 걸린 시간 ÷ 지난번 걸린 시간 중 큰 쪽.
    // 시트는 응답 첫 바이트까지가 대부분이라(서버가 범위를 만드는 시간) 시간 쪽이 없으면 막대가 0에 멈춰 있다.
    const frac = (j) => {
      if (j.done) return 1;
      const byte = j.got / Math.max(j.est, j.got * 1.1);
      const time = 1 - Math.exp(-2 * (performance.now() - j.t0) / j.ms);     // 지난번 시간에 86%, 넘어가면 천천히
      return Math.min(0.97, Math.max(byte, time * (j.got ? 1 : 0.9)));
    };
    const p = jobs.length ? Math.min(99, Math.round((jobs.reduce((a, j) => a + frac(j), 0) / jobs.length) * 100)) : 0;
    if (live.length && !net.tick) net.tick = setInterval(netDraw, 150);   // 응답을 기다리는 동안에도 움직이게
    if (!live.length && net.tick) { clearInterval(net.tick); net.tick = 0; }
    if (live.length) bar.firstChild.style.width = `${Math.max(p, 4)}%`;
    const kb = jobs.reduce((a, j) => a + j.got, 0) / 1024;
    const wake = live.length && live.every((j) => j.cold && !j.got);
    const names = wake ? "데이터 시트를 여는 중 — 오랜만에 열면 5초쯤 걸립니다" : [...new Set(live.map((j) => j.name + (j.got ? " 받는 중" : " 요청 중")))].join(" · ");
    const txt = live.length ? `${p}% · ${kb >= 1024 ? (kb / 1024).toFixed(1) + "MB" : Math.round(kb) + "KB"}${names ? " · " + names : ""}` : "";
    document.querySelectorAll(".loading:not(.err)").forEach((el) => {     // 화면의 '불러오는 중' 자리마다 막대를 붙인다
      let pr = el.querySelector(".lprog");
      if (!pr) { pr = document.createElement("div"); pr.className = "lprog"; pr.innerHTML = "<div class=\"lbar\"><i></i></div><span></span>"; el.appendChild(pr); }
      pr.hidden = !live.length;
      pr.querySelector("i").style.width = `${Math.max(p, 4)}%`;
      pr.querySelector("span").textContent = txt;
    });
  }
  // 시트는 한동안 안 읽으면 잠든다 — 깨어 있으면 0.2초, 자다 깨면 약 4~5초(2026-12-15 실측, 132만 칸. 620만 칸일 때는 11~14초). 4분 쉬면 잠들고 1분은 괜찮다.
  const COLD_AFTER = 90000;
  const isCold = () => CFG.API_URL !== "local" && Date.now() - LS.get("warm", 0) > COLD_AFTER;
  function netStart(key) {                    // 요청을 보내기 전에 등록 — 응답 대기 시간도 진행률에 든다
    const tab = key.split("!")[0];
    const cold = isCold();
    const job = { key, name: NET_NAMES[tab] || tab, got: 0, t0: performance.now(), cold, ms: cold ? 5000 : net.tm[key] || 1500,
      est: net.sz[key] || (key.endsWith("!A:A") ? 30e3 : NET_GUESS[tab]) || 100e3, done: false };
    net.jobs.set(++net.seq, job);
    netDraw();
    return job;
  }
  function netEnd(job, ok) {
    if (job.done) return;
    job.done = true;
    if (ok && !job.cold) { net.tm[job.key] = Math.round(performance.now() - job.t0); try { LS.set("tm", net.tm); } catch { /* 무시 */ } }
    netDraw();
  }
  async function readCounted(r, key, job = netStart(key)) {   // 본문을 조각마다 세며 읽는다(Content-Length는 압축 크기라 못 쓴다)
    let ok = false;
    try {
      if (!r.body?.getReader) { const t = await r.text(); job.got = t.length; return t; }
      const rd = r.body.getReader(), dec = new TextDecoder(), parts = [];
      let last = 0;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        parts.push(dec.decode(value, { stream: true }));
        job.got += value.length;
        if (performance.now() - last > 80) { last = performance.now(); netDraw(); }
      }
      parts.push(dec.decode());
      net.sz[key] = job.got;
      try { LS.set("sz", net.sz); } catch { /* 무시 */ }
      ok = true;
      return parts.join("");
    } finally { netEnd(job, ok); }
  }

  async function sheets(range, quiet = false) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${CFG.SHEET_ID}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
    const t0 = performance.now();
    const job = quiet ? { done: true, got: 0, est: 1, t0, ms: 1 } : netStart(netKey(range));
    let r;
    try { r = await fetch(url, { headers: { Authorization: `Bearer ${state.token.access_token}` } }); } catch (e) { netEnd(job); throw e; }
    if (!r.ok) netEnd(job);
    if (r.status === 401) throw new AuthError("로그인이 만료되었습니다. 다시 로그인해 주세요.");
    if (r.status === 403 || r.status === 404) {
      // 동의 화면에서 'Google Sheets' 항목을 체크하지 않으면 토큰에 권한이 없어 403이 난다 — 시트 공유와는 별개
      const body = await r.text().catch(() => "");
      if (/insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(body)) { state.needConsent = true; throw new AuthError(SCOPE_MSG); }
      throw new AuthError("이 계정은 아직 접근 권한이 없습니다.", true);
    }
    if (!r.ok) throw Object.assign(new Error(`시트 읽기 실패 (${r.status})`), { status: r.status });
    const body = quiet ? await r.text() : await readCounted(r, netKey(range), job);
    try { LS.set("warm", Date.now()); } catch { /* 저장 공간 부족은 무시 */ }
    if (window.STK_DEBUG) console.log(`[sheets] ${range} ${Math.round(performance.now() - t0)}ms ${Math.round(body.length / 1024)}KB`);
    return JSON.parse(body).values || [];
  }
  // 종목코드 → 행 번호(company·own·flow_s·biz). 지난번 지도를 localStorage에 두고, 읽은 행의 A열이 그 종목인지 확인한다 —
  // 왕복 한 번(A열 전체 읽기)을 아낀다. 행이 바뀌었으면 지도를 새로 받아 다시 읽는다.
  async function rowOf(tab, code, fresh, quiet) {
    const k = `rows:${tab}`;
    if (fresh || !state[k]) {
      const saved = !fresh && LS.get(k, null);
      if (saved && Date.now() - saved.t < 3 * 86400000) state[k] = new Map(Object.entries(saved.m));
      else {
        const col = await sheets(`${tab}!A:A`, quiet);
        state[k] = new Map(col.map((r, idx) => [pad(r[0] ?? ""), idx + 1]));
        try { LS.set(k, { t: Date.now(), m: Object.fromEntries(state[k]) }); } catch { /* 저장 공간 부족은 무시 */ }
        state[k].fresh = true;
      }
    }
    return state[k].get(code) || null;
  }
  async function rowCell(tab, col, code, quiet) {
    for (let i = 0; i < 2; i++) {
      const fresh = i > 0;
      const row = await rowOf(tab, code, fresh, quiet);
      if (!row) { if (state[`rows:${tab}`].fresh) return null; continue; }   // 옛 지도에 없으면 새 지도로 한 번 더
      let v;
      try { v = await sheets(`${tab}!A${row}:${col}${row}`, quiet); }
      catch (e) {         // 400 = 행이 탭 범위 밖(탭이 줄어든 뒤 옛 지도) → 지도를 새로 받아 한 번 더, 새 지도로도 그러면 '없음'
        if (e.status !== 400) throw e;
        if (state[`rows:${tab}`].fresh) return null;
        continue;
      }
      const r = v[0] || [];
      if (pad(r[0] ?? "") !== code) { if (state[`rows:${tab}`].fresh) return null; continue; }
      const cell = r[col.charCodeAt(0) - 65];
      return cell ? JSON.parse(cell) : null;
    }
    return null;
  }
  const pad = (c) => String(c).padStart(6, "0");

  // ---------------- 기기 사본(IndexedDB 'stkler'): 한 번 본 데이터는 바로 그리고, 뒤에서 시트를 읽어 달라졌으면 화면을 다시 그린다
  const KEEP_MS = 7 * 86400000;
  let dbp = null;
  const idb = (mode, fn) => (dbp ||= new Promise((ok, no) => {
    const q = indexedDB.open("stkler", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("kv");
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  })).then((db) => new Promise((ok, no) => {
    const tx = db.transaction("kv", mode), q = fn(tx.objectStore("kv"));
    tx.oncomplete = () => ok(q?.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  })).catch(() => null);                       // 사생활 보호 모드 등 저장소가 없으면 사본 없이 그대로 동작
  const dropCopies = () => idb("readwrite", (o) => o.clear());
  const pruneCopies = () => idb("readwrite", (o) => {
    const q = o.openCursor();
    q.onsuccess = () => { const c = q.result; if (c) { if (Date.now() - c.value.t > KEEP_MS) c.delete(); c.continue(); } };
    return q;
  });
  /** key의 사본이 있으면 그것을 바로 돌려주고 뒤에서 load(quiet=true) → 달라졌으면 fresh(값) 뒤 화면을 다시 그린다. 없으면 기다려 받는다. */
  async function copyFirst(key, load, fresh) {
    const token = state.token;
    const save = (v) => { if (v != null && state.token === token) idb("readwrite", (o) => o.put({ t: Date.now(), v }, key)); };
    const old = await idb("readonly", (o) => o.get(key));
    if (!old || Date.now() - old.t > KEEP_MS) { const v = await load(false); save(v); return v; }
    const hash = location.hash;
    load(true).then((v) => {
      if (v == null || state.token !== token) return;
      save(v);
      if (JSON.stringify(v) === JSON.stringify(old.v)) return;
      fresh(v);
      redraw(hash);
    }).catch((e) => { if (e instanceof AuthError && state.token === token) logout(e.message, e.noAccess); });   // 그 밖의 실패는 사본으로 계속
    return old.v;
  }
  let redrawT = 0;
  function redraw(hash) {                      // 여러 개가 잇달아 오면 한 번만. 입력·창을 쓰는 중이면 건드리지 않는다(다음 화면부터 새 값)
    clearTimeout(redrawT);
    redrawT = setTimeout(async () => {
      if (location.hash !== hash || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || "") || document.querySelector(".panel")) return;
      const y = window.scrollY, v = $("#view");
      v.style.minHeight = `${v.offsetHeight}px`;       // 다시 그리는 동안 스크롤 자리를 지킨다
      await route();
      window.scrollTo(0, y);
      setTimeout(() => { v.style.minHeight = ""; }, 1500);
    }, 400);
  }
  // 보고 있는 동안 1분마다 한 칸을 읽어 시트가 잠들지 않게 한다(마지막 조작 뒤 30분까지만)
  let lastUse = Date.now();
  ["click", "keydown", "scroll", "touchstart"].forEach((n) => window.addEventListener(n, () => { lastUse = Date.now(); }, { passive: true }));
  function keepWarm() {
    if (CFG.API_URL === "local" || !state.token || document.visibilityState !== "visible" || Date.now() - lastUse > 30 * 60000) return;
    if (Date.now() - LS.get("warm", 0) > 50000) sheets("universe!A1", true).catch(() => {});
  }
  setInterval(keepWarm, 60000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { lastUse = Date.now(); keepWarm(); } });

  async function api(action, params = {}) {
    if (CFG.API_URL === "local") {
      const url = action === "universe" ? "local/universe.json" : action === "company" ? `local/${params.code}.json`
        : action === "biz" ? `local/biz_${params.code}.json`
        : action === "rowjson" ? `local/${params.tab === "flow_s" ? "flow" : params.tab}_${params.code}.json`
        : action === "cols" ? `local/cols_${params.range.split("!")[0]}.json`
        : ["screen", "insight"].includes(action) ? `local/${action}${params.tab ? "_" + params.tab : ""}.json` : null;
      if (!url) return action === "me" ? { email: "local@dev", name: "로컬" } : {};
      const tab = action === "rowjson" ? params.tab : action === "insight" ? params.tab : action;
      const job = netStart(`${tab}!local`);
      const r = await fetch(url).catch(() => null);
      if (!r?.ok) { netEnd(job); return null; }
      return JSON.parse(await readCounted(r, `${tab}!local`, job));      // 로컬에서도 진행률이 보이게
    }
    if (action === "me") {
      const r = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${state.token.access_token}` } });
      return r.ok ? r.json() : {};
    }
    if (action === "universe") {
      const [h, ...rows] = await sheets("universe!A:F", !!state.universe.length);
      if (!h) return [];
      const i = (k) => h.indexOf(k);
      return rows.filter((r) => r[i("code")] !== undefined && r[i("code")] !== "")
        .map((r) => [pad(r[i("code")]), r[i("name")], r[i("market")], Math.round(Number(r[i("mktcap")] || 0) / 1e8),
          r[i("price")] === "" || r[i("price")] == null ? null : +r[i("price")], r[i("chg")] === "" || r[i("chg")] == null ? null : +r[i("chg")]]);   // 현재가·등락은 낮에도 갱신(insight 배치)
    }
    if (action === "screen") {             // 스크리너 지표 표 — 세션 동안 한 번만 읽는다
      if (!state.screen) {
        state.screen = await copyFirst("screen", async (quiet) => {
          const [h, ...rows] = await sheets("screen!A:CZ", quiet);
          return (rows || []).map((r) => Object.fromEntries(h.map((k, i) => [k, k === "code" ? pad(r[i]) : r[i] === "" ? null : r[i]])));
        }, (v) => { state.screen = v; });
      }
      return state.screen;
    }
    if (action === "insight") {            // 인사이트 탭 — 10분 동안 다시 읽지 않는다
      const c = (state.insight ||= {})[params.tab];
      if (c && Date.now() - c.t < 600000) return c.rows;
      const keep = new Set(["code", "rcept_no", "date", "aid", "oid", "id"]);
      const put = (v) => { (state.insight ||= {})[params.tab] = { t: Date.now(), rows: v }; };
      const out = await copyFirst(`insight:${params.tab}`, async (quiet) => {
        const [h, ...rows] = await sheets(`${params.tab}!A:Z`, quiet);
        return (rows || []).map((r) => Object.fromEntries((h || []).map((k, i) => [k, r[i] === "" || r[i] == null ? null : keep.has(k) ? String(r[i]) : r[i]])))
        .map((r) => (r.code && /^\d{1,6}$/.test(r.code) ? { ...r, code: pad(r.code) } : r));
      }, put);
      put(out);
      return out;
    }
    if (action === "cols") return sheets(params.range);      // 데이터 점검 화면 — 열 몇 개를 사본 없이 그대로
    if (action === "biz") return api("rowjson", { tab: "biz", col: "E", code: params.code });   // 사업정보 (code, updated, lvl, src, json)
    if (action === "rowjson") return copyFirst(`${params.tab}:${params.code}`, (quiet) => rowCell(params.tab, params.col, params.code, quiet), (v) => {
      if (params.tab === "biz") (state.bizCache ||= new Map()).set(params.code, v);
      (state.rowCache ||= new Map()).set(`${params.tab}:${params.code}`, Promise.resolve(v));
    });   // 종목당 한 줄 JSON 탭(biz·own·flow_s)
    if (action === "company") return copyFirst(`company:${params.code}`, (quiet) => rowCell("company", "C", params.code, quiet), (v) => state.cache.set(params.code, v));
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
    if (!msg || noAccess) dropCopies();
    if (!msg || noAccess) localStorage.removeItem("stk:universe");   // 직접 로그아웃했거나 권한이 없으면 지운다
    state.token = null;
    state.rowCache = null;
    state.bizCache = null;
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
    pruneCopies();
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
  const mmdd = (d) => { const x = String(d || "").replace(/\D/g, ""); return x.length >= 8 ? `${x.slice(4, 6)}.${x.slice(6, 8)}` : String(d || ""); };
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const pct = (a, b) => { const v = div(a, b); return v == null ? null : v * 100; };   // 값이 없으면 0%가 아니라 빈칸
  const sum = (...v) => (v.every((x) => x == null) ? null : v.reduce((a, x) => a + (x || 0), 0));
  const abs = (v) => (v == null ? null : Math.abs(v));
  const FULL_EMPTY = "전체 재무제표(DART) 백필 후 표시됩니다.";

  // ------------------------------------------------------------------ 데이터 → 시계열
  const rows = (t) => (t?.d || []).map((r) => Object.fromEntries(t.k.map((k, i) => [k, r[i]])));
  const FLOW = ["revenue", "op", "np", "cogs", "sga", "np_ctrl", "cfo", "cfi", "cff", "capex", "div_paid", "buyback",
    "gp", "fin_inc", "fin_cost", "pretax", "tax", "dep", "amort", "capex_int", "equity_inc", "oth_inc", "oth_cost"];

  /** 분기 전체 재무제표(fin_q 탭, {"2026.3": {항목: 억원}} — 손익·현금흐름은 그 해 누적)를 분기 재무(co.Q)에 합친다.
   *  분기 값 = 이번 누적 − 앞 분기 누적, 4분기 = 연간(co.Y) − 3분기 누적. 이미 있는 주요계정 값은 그대로 둔다. */
  function withFq(co, F) {
    if (!F || !co.Q?.d?.length) return;
    const Y = Object.fromEntries(rows(co.Y).map((r) => [r.y, r])), keys = new Set(co.Q.k);
    const flow = new Set(FLOW), some = new Set(["div_paid", "buyback", "capex_int"]);      // 없는 분기엔 줄 자체가 빠지는 항목 → 0으로 본다
    const out = rows(co.Q).map((r) => {
      const y = +r.p.slice(0, 4), q = +r.p.slice(4) / 3, cum = q === 4 ? Y[y] : F[`${y}.${q}`], prev = q > 1 ? F[`${y}.${q - 1}`] : null;
      if (!cum || (q === 4 && !prev)) return r;
      const o = { ...r };
      for (const k of new Set([...Object.keys(cum), ...some])) {
        if (o[k] != null || k === "y" || /^(dps|payout|dyield|div_total|fv)$/.test(k)) continue;
        let v = cum[k] ?? null;
        if (flow.has(k)) {
          if (v == null && some.has(k) && cum.cfo != null) v = 0;
          if (q > 1) v = v == null || !prev || (prev[k] == null && !some.has(k)) ? null : v - (prev[k] || 0);
        }
        if (v != null) { o[k] = Math.round(v * 10) / 10; keys.add(k); }
      }
      return o;
    });
    const k = [...keys];
    co.Q0 = co.Q;                                // 밸류에이션 밴드는 예전 값(주요계정)으로 계산한다 — 중간부터 지배순이익이 섞이면 선이 끊겨 보인다
    co.Q = { k, d: out.map((r) => k.map((x) => r[x] ?? null)) };
  }

  /** 재무 카드용 시계열 — 화면에서 고른 단위(분기·4분기 누적·연도). keys(분기로는 늦게 채워지는 항목)의 분기 값이 아직 없으면 연간으로 대신한다.
   *  .u 기간 이름, .yoy 전년 같은 때까지의 줄 수, .lag 평균 낼 직전 값까지의 줄 수, .lead 계산 뒤 잘라 낼 앞줄 수(more로 더 읽은 만큼) */
  function fin(co, keys, more = 0, unit = state.unit) {
    let d = null;
    if (unit !== "Y") {
      d = series(co, unit, state.span + more);
      if (keys.some((k) => d.filter((r) => r[k] != null).length >= 2)) {
        const lag = unit === "TTM" ? 4 : 1, cut = d.findIndex((r) => keys.some((k) => r[k] != null));      // 세부 계정이 없는 옛 분기는 뺀다(영업이익만 덜렁 그려진다)
        const lead = more ? Math.max(d.length - state.span * 4 - cut, lag) : 0;
        return Object.assign(d.slice(cut), { u: { TTM: "최근 4분기 누적", Q: "분기" }[unit], yoy: 4, lag, lead });
      }
    }
    d = yearly(co, state.span + more);
    return Object.assign(d, { u: state.unit === "Y" || co.Q0 ? "연간" : "연간(분기 값은 모으는 중)", yoy: 1, lag: 1, lead: more ? Math.max(d.length - state.span, 1) : 0 });
  }
  const finT = (co, keys, more = 0) => fin(co, keys, more, state.unit === "Q" ? "TTM" : state.unit);       // 회전율·ROE처럼 1년 치로 재는 지표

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
    return y.slice(-span).map((r) => ({ ...r, label: String(r.y), key: `${r.y}12` }));
  }

  /** 월별 주가 + TTM 이익/자본으로 만든 PER·PBR·시총 */
  function monthlyValuation(co) {
    const shares = co.shares?.issued || (co.snap?.mktcap && co.snap?.price ? co.snap.mktcap / co.snap.price : null);
    const q = series({ ...co, Q: co.Q0 || co.Q }, "TTM", 50);
    const byKey = q.map((r) => [r.key, r]);
    const qRaw = rows(co.Q0 || co.Q);
    const yr = yearly(co, 50);                     // 연간 값(배당·현금흐름)은 사업보고서가 나오는 다음 해 4월부터 반영
    return (co.P || []).map(([ym, close, fr]) => {
      let ly = null;
      for (const r of yr) if (`${r.y + 1}04` <= ym) ly = r;
      const fcfA = ly?.cfo != null && ly?.capex != null ? ly.cfo - Math.abs(ly.capex) : null;
      const dvA = ly ? (ly.div_total ?? abs(ly.div_paid)) : null;
      // 그 달에 '이미 공시된' 최근 분기 — 분기말 + 2개월 이후부터 반영
      let last = null;
      for (const [k, r] of byKey) if (addMonths(k, 2) <= ym) last = r;
      let eq = null;
      for (const r of qRaw) if (addMonths(r.p, 2) <= ym && r.equity != null) eq = r.equity;
      const cap = shares && close ? (close * shares) / 1e8 : null;  // 억원 (현재 주식수 기준 근사)
      const np = last ? (last.np_ctrl ?? last.np) : null;
      return { ym, label: `${ym.slice(2, 4)}.${ym.slice(4)}`, close, fr, cap, eq,
        per: np > 0 ? cap / np : null, pbr: eq > 0 ? cap / eq : null, np,
        psr: last?.revenue > 0 ? cap / last.revenue : null, por: last?.op > 0 ? cap / last.op : null,
        rev: last?.revenue ?? null, op: last?.op ?? null, dvA, cfoA: ly?.cfo ?? null, fcfA,
        pdr: dvA > 0 && cap ? cap / dvA : null, pocfr: ly?.cfo > 0 && cap ? cap / ly.cfo : null, pfcfr: fcfA > 0 && cap ? cap / fcfA : null };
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
  /** 카드 제목 옆 '복사' 단추 — 표를 탭 구분 텍스트로 클립보드에 (엑셀에 그대로 붙는다) */
  function addCopy(el) {
    const h = el.querySelector("h3");
    if (!h || h.querySelector(".copy")) return;
    h.insertAdjacentHTML("beforeend", `<button class="copy" title="표를 복사해 엑셀에 붙여넣기">복사</button>`);
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest?.(".card .copy");
    if (!b) return;
    const el = b.closest(".card"), t = el.querySelector("table");
    const text = el._tsv ? el._tsv() : t ? [...t.rows].map((r) => [...r.cells].map((c) => c.textContent.trim().replace(/[,%원배]|억$/g, "")).join("\t")).join("\n") : "";
    try { await navigator.clipboard.writeText(text); b.textContent = "복사됨"; } catch { b.textContent = "실패"; }
    setTimeout(() => (b.textContent = "복사"), 1500);
  });

  /** 파이(도넛) 카드 — [[이름, 값], ...] */
  function pieCard(root, title, sub, items, f = fmt.eok) {
    const el = document.createElement("div");
    el.className = "card";
    el.innerHTML = `<h3>${esc(title)}</h3><div class="sub">${esc(sub)}</div><div class="body"></div>`;
    root.appendChild(el);
    const body = $(".body", el);
    const tot = items.reduce((a, [, v]) => a + v, 0);
    el._tsv = () => ["이름\t값\t비중(%)", ...items.map(([n, v]) => `${n}\t${Math.round(v * 100) / 100}\t${Math.round((v / tot) * 1000) / 10}`)].join("\n");
    addCopy(el);
    if (!items.length) { body.innerHTML = `<div class="empty">데이터가 없습니다.</div>`; return; }
    if (state.view === "table") {
      body.innerHTML = `<div class="tbl-wrap"><table class="data"><thead><tr><th>이름</th><th>값</th><th>비중</th></tr></thead><tbody>${
        items.map(([n, v]) => `<tr><td>${esc(n)}</td><td>${f(v)}</td><td>${fmt.pct((v / tot) * 100)}</td></tr>`).join("")}</tbody></table></div>`;
      return;
    }
    const box = document.createElement("div");
    box.className = "chart";
    body.appendChild(box);
    const c = C();
    const chart = EC.init(box, null, { renderer: "svg" });
    chart.setOption({ color: c.s, tooltip: { trigger: "item", backgroundColor: c.surface2, borderColor: c.line, textStyle: { fontSize: 12, color: c.text }, valueFormatter: (v) => `${f(v)} (${fmt.pct((v / tot) * 100)})` },
      legend: { type: "scroll", bottom: 0, textStyle: { color: c.text2 } },
      series: [{ type: "pie", radius: ["36%", "62%"], center: ["50%", "45%"], labelLine: { length: 8, length2: 8 }, data: items.map(([name, value]) => ({ name, value })),
        label: { color: c.text2, overflow: "none", formatter: (p) => `${p.name}\n${fmt.n(p.percent, 1)}%` }, itemStyle: { borderColor: c.surface, borderWidth: 2 } }] });
    state.charts.push(chart);
  }

  /** 차트 만들기 — echarts.init과 쓰는 법이 같다. 세 가지를 한곳에서 챙긴다:
   *  1) 위쪽 범례(legend.top 0)를 HTML로 바꿔 차트 위에 둔다 — 이름이 길거나 화면이 좁아 여러 줄이 돼도 그림·축과 겹치지 않는다(누르면 계열 끄기).
   *  2) 카드 폭이 바뀌면(회전·창 크기·메뉴) 스스로 다시 맞춘다.  3) 말풍선이 화면 밖으로 나가지 않는다. */
  /** 좁은 화면에선 탭이 한 줄로 밀린다 — 고른 탭이 보이게 */
  function showOnTab() {
    document.querySelectorAll("#view .tabs .on, #view .subtabs .on").forEach((a) => {
      const p = a.parentElement;
      p.scrollLeft = a.offsetLeft - (p.clientWidth - a.offsetWidth) / 2;
    });
  }

  const EC = {
    init(box, theme, opts) {
      const chart = echarts.init(box, theme, opts);
      const set = chart.setOption.bind(chart);
      let lg = null;
      const fit = () => {                        // 범례가 차지한 만큼 차트 높이를 줄여 카드 크기를 비슷하게 유지
        if (!box.isConnected) return;
        box.style.height = "";
        if (lg) box.style.height = `${Math.max(190, box.clientHeight - lg.offsetHeight)}px`;
        chart.resize();
      };
      chart.setOption = (opt, ...a) => {
        if (opt.tooltip) opt.tooltip.confine = true;
        if (opt.legend?.top === 0 && Array.isArray(opt.series)) {
          const ser = opt.series.filter((x) => x.name), two = ser.some((x) => x.yAxisIndex === 1);
          const side = (x) => (two ? ` (${x.yAxisIndex === 1 ? "우" : "좌"})` : "");
          opt.legend = { show: false };
          if (opt.grid) opt.grid.top = 14;
          lg ||= box.parentNode.insertBefore(document.createElement("div"), box);
          lg.className = "lgd";
          lg.innerHTML = ser.map((x) => `<button type="button" title="${esc(x.name)}"><i class="${
            x.type === "line" ? (x.lineStyle?.type === "dashed" ? "ln dash" : "ln") : ""}" style="color:${x.itemStyle?.color || "inherit"}"></i><span>${esc(x.name + side(x))}</span></button>`).join("");
          [...lg.children].forEach((b, i) => { b.onclick = () => { b.classList.toggle("off"); chart.dispatchAction({ type: "legendToggleSelect", name: ser[i].name }); }; });
        }
        set(opt, ...a);
        if (lg) fit();
      };
      if (window.ResizeObserver) new ResizeObserver((_, ro) => {
        if (chart.isDisposed()) return ro.disconnect();
        if (box.clientWidth && box.clientWidth !== chart.getWidth()) fit();      // 그린 폭과 비교 — 차트를 넣는 순간 스크롤바가 생겨 줄어드는 것도 잡는다
      }).observe(box);
      return chart;
    },
  };

  /** 좌우 축 나누기 — 크기가 크게 다른 값을 한 축에 올리면 작은 쪽은 바닥에 붙어 추이가 안 보인다.
   *  series에 right: true를 적거나, o.auto면 가장 큰 계열(묶음)의 1/4도 안 되는 계열을 오른쪽 축 선으로 보낸다. */
  function sides(o, data) {
    const ser = o.series.map((x) => ({ ...x }));
    if (o.auto && !ser.some((x) => x.right)) {
      const size = {};
      for (const x of ser) {
        const m = Math.max(0, ...data.map((r) => Math.abs(r[x.key] ?? 0))), g = x.stack || x.key;
        size[g] = x.stack ? (size[g] || 0) + m : m;
      }
      const top = Math.max(...Object.values(size));
      for (const x of ser) if (size[x.stack || x.key] > 0 && size[x.stack || x.key] * 4 <= top) { x.right = true; if (!x.stack) x.type = "line"; }
    }
    return ser;
  }
  const niceUp = (v) => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)), n = v / p; return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((x) => x >= n - 1e-9) * p; };
  /** 좌우 축의 눈금 — 눈금 수를 같게 해 격자선이 겹치고, 음수가 있으면 두 축의 0도 같은 높이에 둔다(안 그러면 흑자가 적자처럼 보인다) */
  function axisPair(ser, data) {
    const range = (xs) => {
      let lo = Infinity, hi = -Infinity;
      const put = (v) => { if (v != null && isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
      for (const r of data) {
        const st = {};
        for (const x of xs) {
          const v = r[x.key];
          if (v == null) continue;
          if (x.stack) { const t = (st[x.stack] ||= [0, 0]); t[v < 0 ? 0 : 1] += v; } else put(v);
        }
        Object.values(st).forEach((t) => t.forEach(put));
      }
      return { lo: lo === Infinity ? 0 : lo, hi: hi === -Infinity ? 0 : hi, line: xs.every((x) => x.type === "line"), int: xs.every((x) => x.int) };
    };
    const A = [range(ser.filter((x) => !x.right)), range(ser.filter((x) => x.right))];
    if (A.some((a) => a.lo < 0)) {
      let best = null;
      for (let D = 1; D <= 4; D++) for (let U = 1; U <= 5; U++) {
        if (D + U < 4 || D + U > 6) continue;
        const st = A.map((a) => niceUp(Math.max(a.hi / U, -a.lo / D)));
        const use = A.reduce((t, a, i) => t + (Math.max(a.hi, 0) - Math.min(a.lo, 0)) / (st[i] * (D + U)), 0);
        if (!best || use > best.use) best = { use, st, D, U };
      }
      return best.st.map((x) => ({ min: -x * best.D, max: x * best.U, interval: x }));
    }
    return A.map((a) => {
      const from = a.line && !a.int && a.lo > a.hi * 0.5 ? a.lo - (a.hi - a.lo) * 0.15 : 0;        // 선만 있는 축이 좁은 범위에서 움직이면 그 범위를 편다
      let st = a.int ? Math.max(1, Math.ceil(a.hi / 4)) : niceUp((a.hi - from) / 4), min = Math.floor(from / st) * st;
      while (min + st * 4 < a.hi - 1e-9) { st = niceUp(st * 1.01); min = Math.floor(from / st) * st; }
      return { min, max: min + st * 4, interval: st };
    });
  }

  function card(root, o) {
    const el = document.createElement("div");
    el.className = "card";                       // 차트 카드는 모두 같은 크기(o.wide 무시 — 표 카드만 wide)
    el.innerHTML = `<h3>${esc(o.title)}</h3>${o.sub ? `<div class="sub">${esc(o.sub)}</div>` : ""}<div class="body"></div>${o.note ? `<div class="note">${esc(o.note)}</div>` : ""}`;
    root.appendChild(el);
    const body = $(".body", el);
    const has = (r) => o.series.some((s) => r[s.key] != null);
    let data = (o.data || []).filter(has);
    if (o.gaps && data.length) {                 // 시간 축: 처음~끝 사이의 빈 기간은 빈 칸으로 남긴다
      const all = o.data, a = all.indexOf(data[0]), b = all.indexOf(data[data.length - 1]);
      data = all.slice(a, b + 1);
    }
    if (!data.length) {
      body.innerHTML = `<div class="empty">${esc(o.empty || "데이터가 아직 없습니다.\n새벽 배치가 채우면 표시됩니다.")}</div>`;
      return el;
    }
    const f = o.fmt || fmt.eok;
    el._tsv = () => [["기간", ...o.series.map((x) => x.name || x.key)].join("\t"),     // 표 복사(엑셀 붙여넣기용 — 숫자는 서식 없이)
      ...data.map((r) => [r.label, ...o.series.map((x) => (r[x.key] == null ? "" : Math.round(r[x.key] * 100) / 100))].join("\t"))].join("\n");
    addCopy(el);
    if (state.view === "table") {
      body.innerHTML = tableHtml(data, o.series, f);
      toLatest(el);
      return el;
    }
    const ser = sides(o, data), two = ser.some((x) => x.right && data.some((r) => r[x.key] != null)) && ser.some((x) => !x.right);
    const ax = two ? axisPair(ser, data) : null, fR = ser.find((x) => x.right)?.fmt || f;
    const box = document.createElement("div");
    box.className = "chart";
    body.appendChild(box);
    const c = C();
    const chart = EC.init(box, null, { renderer: "svg" });
    const many = data.length > 24;
    chart.setOption({
      animation: false,
      textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif" },
      grid: { left: 8, right: two ? 8 : 16, top: 34, bottom: 8, containLabel: true },
      legend: ser.length > 1 ? { top: 0, left: 0, itemWidth: 10, itemHeight: 10, icon: "roundRect", textStyle: { color: c.text2, fontSize: 12 } } : undefined,
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => f(v),
        backgroundColor: c.surface2, borderColor: c.line, textStyle: { fontSize: 12, color: c.text },
        axisPointer: { type: ser.some((s) => s.type === "line") ? "line" : "shadow", shadowStyle: { color: "rgba(128,128,128,.12)" }, lineStyle: { color: c.muted } },
      },
      xAxis: {
        type: "category", data: data.map((r) => r.label), axisTick: { show: false },
        axisLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, hideOverlap: true, showMaxLabel: true },      // 가장 최근 기간은 늘 적는다
      },
      yAxis: two ? ax.map((a, i) => ({ type: "value", position: i ? "right" : "left", ...a, splitLine: { show: !i, lineStyle: { color: c.line } },
        axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => (i ? fR : f)(v) } })) : {
        type: "value", scale: !!o.scale, splitNumber: 4, max: o.max,
        splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => f(v) },
      },
      series: ser.map((s, i) => {
        const color = s.color || c.s[i % 8];
        const base = { name: s.name, data: data.map((r) => r[s.key] ?? null), itemStyle: { color }, yAxisIndex: two && s.right ? 1 : 0, z: s.type === "line" ? 3 : 2,
          ...(s.fmt ? { tooltip: { valueFormatter: (v) => s.fmt(v) } } : {}) };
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

  /** 기간이 열인 표는 최신(오른쪽 끝)이 먼저 보이게 밀어 둔다 — 첫 열(항목)은 붙박이 */
  function toLatest(el) { const w = $(".tbl-wrap", el); if (w) w.scrollLeft = w.scrollWidth; }

  function tableHtml(data, ser, f) {
    const head = `<tr><th>항목</th>${data.map((r) => `<th>${esc(r.label)}</th>`).join("")}</tr>`;
    const body = ser.map((s) => `<tr><td>${esc(s.name)}</td>${data.map((r) => `<td>${(s.fmt || f)(r[s.key])}</td>`).join("")}</tr>`).join("");
    return `<div class="tbl-wrap"><table class="data"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  }

  function section(view, title) {
    if (title) view.insertAdjacentHTML("beforeend", `<div class="sec-title">${esc(title)}</div>`);
    const g = document.createElement("div");
    g.className = "grid";
    view.appendChild(g);
    return g;
  }

  /** 재무제표 표 — 계정이 줄, 기간이 열(최신이 오른쪽). stock=재무상태(분기는 분기말 값). 분기 세부 계정은 fin_q에서 온다 */
  function stmt(g, co, title, lines, stock = false) {
    const src = title === "현금흐름표" ? fin(co, ["cfo"]) : state.unit === "Y" ? fin(co, []) : Object.assign(series(co), { u: unitName() });
    const data = src.map((r) => ({ ...r,
      gp: r.gp ?? (r.revenue != null && r.cogs != null ? r.revenue - r.cogs : null),
      ncur_assets: r.ncur_assets ?? (r.assets != null && r.cur_assets != null ? r.assets - r.cur_assets : null),
      ncur_liab: r.ncur_liab ?? (r.liabilities != null && r.cur_liab != null ? r.liabilities - r.cur_liab : null),
      fcf: r.cfo != null && r.capex != null ? r.cfo - Math.abs(r.capex) : null })).filter((r) => lines.some(([, k]) => r[k] != null));
    const used = lines.filter(([, k]) => data.some((r) => r[k] != null));
    const el = document.createElement("div");
    el.className = "card wide";
    const part = state.unit !== "Y" && title !== "현금흐름표" && !data.some((r) => r[stock ? "cash" : "sga"] != null || r[stock ? "ppe" : "pretax"] != null);
    el.innerHTML = `<h3>${esc(title)}</h3><div class="sub">${stock && state.unit !== "Y" ? "분기말" : src.u} · 억원${part ? " · 분기 세부 계정은 모으는 중(지금은 주요 계정만)" : ""}</div>` +
      (used.length ? `<div class="tbl-wrap"><table class="data stmt"><thead><tr><th>계정</th>${data.map((r) => `<th>${esc(r.label)}</th>`).join("")}</tr></thead><tbody>` +
        used.map(([nm, k, lv]) => `<tr class="lv${lv}"><td>${esc(nm)}</td>${data.map((r) => `<td class="${r[k] < 0 ? "down" : ""}">${fmt.n(r[k])}</td>`).join("")}</tr>`).join("") +
        `</tbody></table></div>` : `<div class="empty">${FULL_EMPTY}</div>`);
    g.appendChild(el);
    toLatest(el);
    addCopy(el);
  }

  /** 배수 밴드 — 시가총액 vs 기준값 × 과거 배수(보이는 기간의 하위10%·중앙·상위10%) */
  function bandCard(g, co, title, baseName, mk, base, dg, note) {
    const mv = monthlyValuation(co).slice(-state.span * 12);
    const v = mv.map((r) => r[mk]).filter((x) => x > 0 && x < 500).sort((a, b) => a - b);
    if (v.length < 12) return card(g, { title, data: [], series: [{ key: "x" }], empty: `${baseName}·주가 데이터가 부족해 밴드를 그릴 수 없습니다.` });
    const q = (p) => v[Math.floor((v.length - 1) * p)];
    const lv = [q(0.1), q(0.5), q(0.9)];
    const d = mv.map((r) => ({ ...r, b0: r[base] > 0 ? r[base] * lv[0] : null, b1: r[base] > 0 ? r[base] * lv[1] : null, b2: r[base] > 0 ? r[base] * lv[2] : null }));
    card(g, { title, sub: `시가총액 vs ${baseName} × 과거 배수 (하위10% ${fmt.n(lv[0], dg)} · 중앙 ${fmt.n(lv[1], dg)} · 상위10% ${fmt.n(lv[2], dg)}배)`,
      data: d, note, series: [
        { name: "시가총액", key: "cap", type: "line", color: css("--text") },
        { name: `${fmt.n(lv[0], dg)}배`, key: "b0", type: "line", dashed: true, color: css("--s1") },
        { name: `${fmt.n(lv[1], dg)}배`, key: "b1", type: "line", dashed: true, color: css("--s3") },
        { name: `${fmt.n(lv[2], dg)}배`, key: "b2", type: "line", dashed: true, color: css("--s2") }] });
  }

  // ------------------------------------------------------------------ 탭별 카드
  const unitName = () => ({ TTM: "최근 4분기 누적", Q: "분기", Y: "연간" }[state.unit]);

  const at = (d) => (d.u.startsWith("연간") ? d.u.replace("연간", "연말") : "분기말");       // 재무상태 값은 기간이 아니라 시점이다
  const FY3 = "새 계정(기타손익·지분법·매입채무·투자부동산 등)은 전체 재무제표를 다시 받는 중입니다 — 밤마다 시가총액 큰 종목부터, 최근 연도부터 채워진다.";
  const ymd = (s) => { s = String(s || "").replace(/-/g, ""); return s.length >= 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}` : s; };
  const d8 = (s) => String(s || "").replace(/-/g, "");       // 2026-12-04 → 20261204

  /** 종목당 한 줄 JSON 탭(own·flow_s) — 같은 종목을 여러 카드가 읽어도 한 번만 부른다 */
  function codeJson(tab, col, code) {
    const k = `${tab}:${code}`;
    const m = (state.rowCache ||= new Map());
    if (!m.has(k)) m.set(k, api("rowjson", { tab, col, code }).catch((e) => { m.delete(k); throw e; }));
    return m.get(k);
  }
  /** 나중에 채우는 카드 자리 — 격자 순서를 지키려고 먼저 자리를 만들고, 데이터가 오면 그 안에 카드를 그린다 */
  function later(g, promise, draw) {
    const s = document.createElement("div");
    s.style.display = "contents";
    s.innerHTML = `<div class="card"><div class="loading">불러오는 중…</div></div>`;
    g.appendChild(s);
    promise.then((v) => { if (!s.isConnected) return; s.innerHTML = ""; draw(s, v); })
      .catch((e) => { if (e instanceof AuthError) return logout(e.message, e.noAccess); if (s.isConnected) s.innerHTML = `<div class="card"><div class="loading err">${esc(e.message)}</div></div>`; });
  }
  /** 산점도 카드 — 점 [{label, x, y}] 을 시간 순서대로 잇고 마지막 점을 강조한다 */
  function scatterCard(g, title, sub, pts, xName, xf, yf) {
    const el = document.createElement("div");
    el.className = "card";
    el.innerHTML = `<h3>${esc(title)}</h3><div class="sub">${esc(sub)}</div><div class="body"></div>`;
    g.appendChild(el);
    const body = $(".body", el);
    el._tsv = () => [`연도\t${xName}\t값`, ...pts.map((r) => `${r.label}\t${Math.round(r.x * 100) / 100}\t${Math.round(r.y * 100) / 100}`)].join("\n");
    addCopy(el);
    if (!pts.length) { body.innerHTML = `<div class="empty">데이터가 부족합니다.</div>`; return; }
    if (state.view === "table") { body.innerHTML = tableHtml(pts, [{ name: xName, key: "x" }, { name: "값", key: "y" }], (v) => fmt.n(v, 2)); return; }
    const box = document.createElement("div");
    box.className = "chart";
    body.appendChild(box);
    const c = C();
    const chart = EC.init(box, null, { renderer: "svg" });
    const last = pts.length - 1;
    chart.setOption({
      animation: false, textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif" },
      grid: { left: 8, right: 16, top: 24, bottom: 24, containLabel: true },
      tooltip: { trigger: "item", backgroundColor: c.surface2, borderColor: c.line, textStyle: { fontSize: 12, color: c.text },
        formatter: (p) => `${p.data.value?.[2] ?? p.data[2]}<br>${xName} ${xf(p.data.value?.[0] ?? p.data[0])} · ${yf(p.data.value?.[1] ?? p.data[1])}` },
      xAxis: { type: "value", name: xName, nameLocation: "middle", nameGap: 22, nameTextStyle: { color: c.muted, fontSize: 11 }, scale: true,
        splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => xf(v) } },
      yAxis: { type: "value", scale: true, splitNumber: 4, splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => yf(v) } },
      series: [
        { type: "line", data: pts.map((r) => [r.x, r.y, r.label]), symbol: "none", lineStyle: { color: c.line, width: 1 }, silent: true, z: 1 },
        { type: "scatter", data: pts.map((r, i) => ({ value: [r.x, r.y, r.label], itemStyle: { color: i === last ? c.s[1] : c.s[0], borderColor: c.surface, borderWidth: 2 } })),
          symbolSize: 10, z: 2, label: { show: true, position: "top", color: c.text2, fontSize: 11, formatter: (p) => p.data.value[2].slice(2) } },
      ],
    });
    state.charts.push(chart);
  }

  const CARDS = {
    perf: (g, co) => {
      const d = series(co);
      card(g, { title: "실적", sub: `${unitName()} · 억원`, data: d, series: [
        { name: "매출액", key: "revenue" }, { name: "영업이익", key: "op", type: "line", right: true }, { name: "순이익", key: "np", type: "line", right: true }],
        note: d.fromNaver ? "DART 백필 전이라 네이버 요약재무(최근 몇 년)로 표시 중" : "" });
    },
    margin: (g, co) => {
      const d = series(co).map((r) => ({ ...r, opm: pct(r.op, r.revenue), npm: pct(r.np, r.revenue) }));
      card(g, { title: "이익률", sub: unitName(), data: d, fmt: fmt.pct, series: [
        { name: "영업이익률", key: "opm", type: "line" }, { name: "순이익률", key: "npm", type: "line" }] });
    },
    cost: (g, co) => {
      const d = fin(co, ["cogs", "sga"]);
      card(g, { title: "매출 구성", sub: d.u + " · 매출 = 매출원가 + 판관비 + 영업이익", data: d, series: [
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
      card(g, { title: "안정성", sub: "부채비율 · 유동비율", data: d, fmt: fmt.pct, auto: true, series: [
        { name: "부채비율", key: "debt", type: "line" }, { name: "유동비율", key: "cur", type: "line" }] });
    },
    cash: (g, co) => {
      const y = fin(co, ["cfo"]), d = y.map((r) => ({ ...r, fcf: r.cfo != null && r.capex != null ? r.cfo - Math.abs(r.capex) : null }));
      card(g, { title: "현금흐름", sub: y.u + " · 억원 · FCF = 영업CF − 유형자산 취득", data: d, series: [
        { name: "영업활동", key: "cfo" }, { name: "투자활동", key: "cfi" }, { name: "재무활동", key: "cff" },
        { name: "FCF", key: "fcf", type: "line" }], empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
    },
    roe: (g, co) => {
      // ROE = TTM 순이익 / 기말 자본 (분기 기준 근사)
      const d = series(co, state.unit === "Y" ? "Y" : "TTM").map((r) => ({ ...r,
        roe: div(r.np_ctrl ?? r.np, r.equity_ctrl ?? r.equity) * 100 || null,
        roa: div(r.np, r.assets) * 100 || null }));
      card(g, { title: "수익성", sub: "ROE · ROA (최근 4분기 순이익 / 기말 자본·자산)", data: d, fmt: fmt.pct, auto: true, series: [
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
      card(g, { title: "성장성", sub: "전년 대비 증가율 (영업이익은 전년이 흑자일 때만)", data: d, fmt: fmt.pct, auto: true, series: [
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
    band: (g, co) => bandCard(g, co, "PER 밴드", "순이익", "per", "np", 1),
    dps: (g, co) => {
      const d = yearly(co);
      card(g, { title: "주당배당금", sub: "연간 · 보통주", data: d, fmt: fmt.won, series: [{ name: "DPS", key: "dps" }] });
    },
    dyield: (g, co) => {
      const d = yearly(co);
      card(g, { title: "배당수익률 · 배당성향", sub: "연간 (사업보고서 기준)", data: d, fmt: fmt.pct, series: [
        { name: "배당성향", key: "payout" }, { name: "배당수익률", key: "dyield", type: "line", right: true }],
        empty: "배당 정보(DART) 백필 후 표시됩니다." });
    },
    shret: (g, co) => {
      const y = fin(co, ["div_paid", "buyback"]), d = y.map((r) => ({ ...r, dv: r.div_paid != null ? Math.abs(r.div_paid) : null, bb: r.buyback != null ? Math.abs(r.buyback) : null }))
        .map((r) => ({ ...r, ratio: (r.dv != null || r.bb != null) && r.np_ctrl > 0 ? ((r.dv || 0) + (r.bb || 0)) / r.np_ctrl * 100 : null }));
      card(g, { title: "주주환원 금액 · 환원율", sub: y.u + " · 억원 · 현금흐름표의 배당금 지급 + 자기주식 취득 · 환원율 = 둘의 합 / 지배순이익", data: d, series: [
        { name: "배당금", key: "dv", stack: "a" }, { name: "자사주 매입", key: "bb", stack: "a" }, { name: "주주환원율", key: "ratio", type: "line", right: true, fmt: fmt.pct, color: css("--text") }],
        empty: "전체 재무제표(DART) 백필 후 표시됩니다." });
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
        { name: "영업이익", key: "opA", stack: "o", color: css("--s2"), right: true }, { name: "영업이익(E)", key: "opE", stack: "o", color: css("--s2"), hatch: true, right: true }] });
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
    // ---------------- 재무정보 (손익 · 재무상태 · 현금흐름)
    nonop: (g, co) => {
      const d = fin(co, ["pretax"]);
      card(g, { title: "영업이익 → 순이익", sub: d.u + " · 억원 · 금융수익·비용과 법인세", data: d, series: [
        { name: "영업이익", key: "op" }, { name: "금융수익", key: "fin_inc" }, { name: "금융비용", key: "fin_cost" },
        { name: "법인세차감전이익", key: "pretax" }, { name: "당기순이익", key: "np" }], empty: FULL_EMPTY });
    },
    isTable: (g, co) => stmt(g, co, "손익계산서", [
      ["매출액", "revenue", 0], ["매출원가", "cogs", 1], ["매출총이익", "gp", 0], ["판매비와관리비", "sga", 1], ["영업이익", "op", 0],
      ["기타수익", "oth_inc", 1], ["기타비용", "oth_cost", 1], ["지분법손익", "equity_inc", 1], ["금융수익", "fin_inc", 1], ["금융비용", "fin_cost", 1], ["법인세차감전이익", "pretax", 0], ["법인세비용", "tax", 1],
      ["당기순이익", "np", 0], ["지배주주순이익", "np_ctrl", 1]]),
    assetMix: (g, co) => {
      const d = series(co, state.unit === "Y" ? "Y" : "Q").map((r) => ({ ...r,
        nca: r.ncur_assets ?? (r.assets != null && r.cur_assets != null ? r.assets - r.cur_assets : null) }));
      card(g, { title: "자산 구성", sub: "억원 · 유동자산 + 비유동자산", data: d, series: [
        { name: "유동자산", key: "cur_assets", stack: "a" }, { name: "비유동자산", key: "nca", stack: "a" }] });
    },
    borrow: (g, co) => {
      const y = fin(co, ["borrow_st", "borrow_lt", "bonds", "cash"]), d = y.map((r) => ({ ...r, bst: sum(r.borrow_st, r.borrow_cl), liq: sum(r.cash, r.st_fin) }));
      card(g, { title: "차입금 · 현금성 자산", sub: at(y) + " · 억원 · 단기 = 단기차입금 + 유동성장기부채", data: d, series: [
        { name: "단기차입금", key: "bst", stack: "b" }, { name: "사채", key: "bonds", stack: "b" }, { name: "장기차입금", key: "borrow_lt", stack: "b" },
        { name: "현금 + 단기금융상품", key: "liq", type: "line" }], empty: FULL_EMPTY });
    },
    wc: (g, co) => {
      const d = fin(co, ["recv", "inv"]);
      card(g, { title: "매출채권 · 재고자산", sub: at(d) + " · 억원", data: d, auto: true, series: [
        { name: "매출채권", key: "recv" }, { name: "재고자산", key: "inv" }], empty: FULL_EMPTY });
    },
    bsTable: (g, co) => stmt(g, co, "재무상태표", [
      ["자산총계", "assets", 0], ["유동자산", "cur_assets", 1], ["현금및현금성자산", "cash", 2], ["단기금융상품", "st_fin", 2],
      ["매출채권", "recv", 2], ["재고자산", "inv", 2], ["비유동자산", "ncur_assets", 1], ["유형자산", "ppe", 2], ["무형자산", "intang", 2],
      ["영업권", "goodwill", 2], ["투자부동산", "inv_prop", 2], ["관계기업투자", "assoc", 2],
      ["부채총계", "liabilities", 0], ["유동부채", "cur_liab", 1], ["매입채무", "payable", 2], ["단기차입금", "borrow_st", 2], ["유동성장기부채", "borrow_cl", 2],
      ["비유동부채", "ncur_liab", 1], ["사채", "bonds", 2], ["장기차입금", "borrow_lt", 2],
      ["자본총계", "equity", 0], ["지배주주지분", "equity_ctrl", 1], ["이익잉여금", "retained", 1]], true),
    capexDep: (g, co) => {
      const y = fin(co, ["capex"]), d = y.map((r) => ({ ...r, cx: abs(r.capex), cxi: abs(r.capex_int), da: sum(r.dep, r.amort) }));
      card(g, { title: "투자 · 감가상각", sub: y.u + " · 억원 · 설비투자가 감가상각보다 크면 설비를 늘리는 중", data: d, series: [
        { name: "유형자산 취득", key: "cx", stack: "c" }, { name: "무형자산 취득", key: "cxi", stack: "c" },
        { name: "감가상각비 + 무형자산상각비", key: "da", type: "line" }], empty: FULL_EMPTY });
    },
    cfTable: (g, co) => stmt(g, co, "현금흐름표", [
      ["영업활동 현금흐름", "cfo", 0], ["감가상각비", "dep", 1], ["무형자산상각비", "amort", 1],
      ["투자활동 현금흐름", "cfi", 0], ["유형자산 취득", "capex", 1], ["무형자산 취득", "capex_int", 1],
      ["재무활동 현금흐름", "cff", 0], ["배당금 지급", "div_paid", 1], ["자기주식 취득", "buyback", 1], ["잉여현금흐름(FCF)", "fcf", 0]]),

    // ---------------- 펀더멘탈
    margins: (g, co) => {
      const d = series(co).map((r) => ({ ...r, gpm: pct(r.gp ?? (r.cogs != null && r.revenue != null ? r.revenue - r.cogs : null), r.revenue),
        opm: pct(r.op, r.revenue), npm: pct(r.np, r.revenue) }));
      card(g, { title: "이익률", sub: unitName(), data: d, fmt: fmt.pct, series: [
        { name: "매출총이익률", key: "gpm", type: "line" }, { name: "영업이익률", key: "opm", type: "line" }, { name: "순이익률", key: "npm", type: "line" }] });
    },
    ebitda: (g, co) => {
      const y = fin(co, ["dep", "amort"]), d = y.map((r) => ({ ...r, ebitda: r.op != null && (r.dep != null || r.amort != null) ? r.op + (r.dep || 0) + (r.amort || 0) : null }))
        .map((r) => ({ ...r, em: pct(r.ebitda, r.revenue) }));
      card(g, { title: "EBITDA · 마진", sub: y.u + " · 억원 · 영업이익 + 감가상각비 + 무형자산상각비 · 마진 = EBITDA / 매출액", data: d, series: [
        { name: "EBITDA", key: "ebitda" }, { name: "EBITDA 마진", key: "em", type: "line", right: true, fmt: fmt.pct }], empty: "감가상각비를 현금흐름표에 따로 적은 회사만 계산됩니다(대부분은 주석에만 있다)." });
    },
    growth2: (g, co) => {
      const base = series(co, state.unit === "Y" ? "Y" : "TTM", state.span + 1);
      const lag = state.unit === "Y" ? 1 : 4;
      const d = base.map((r, i) => {
        const p = base[i - lag];
        const gr = (a, b) => (p && a != null && b != null && b > 0 ? (a / b - 1) * 100 : null);
        return { ...r, gNp: gr(r.np, p?.np), gA: gr(r.assets, p?.assets), gE: gr(r.equity, p?.equity) };
      }).slice(lag);
      card(g, { title: "순이익 증가율", sub: "전년 대비 (전년이 흑자일 때만)", data: d, fmt: fmt.pct, series: [{ name: "순이익 증가율", key: "gNp" }] });
      card(g, { title: "규모 성장", sub: "자산·자본 전년 대비 증가율", data: d, fmt: fmt.pct, series: [
        { name: "자산 증가율", key: "gA", type: "line" }, { name: "자본 증가율", key: "gE", type: "line" }] });
    },
    eqRatio: (g, co) => {
      const d = series(co, state.unit === "Y" ? "Y" : "Q").map((r) => ({ ...r, er: pct(r.equity, r.assets),
        dep: pct(sum(r.borrow_st, r.borrow_cl, r.bonds, r.borrow_lt), r.assets) }));
      card(g, { title: "자기자본비율 · 차입금의존도", sub: "자본 / 자산 · 차입금 / 자산", data: d, fmt: fmt.pct, series: [
        { name: "자기자본비율", key: "er", type: "line" }, { name: "차입금의존도", key: "dep", type: "line" }] });
    },
    netcash: (g, co) => {
      const y = fin(co, ["cash", "borrow_st", "borrow_lt", "bonds"]), d = y.map((r) => {
        const debt = sum(r.borrow_st, r.borrow_cl, r.bonds, r.borrow_lt), liq = sum(r.cash, r.st_fin);
        return { ...r, nc: debt == null && liq == null ? null : (liq || 0) - (debt || 0) };
      });
      card(g, { title: "순현금", sub: at(y) + " · 억원 · 현금 + 단기금융상품 − 차입금 (음수면 순차입금)", data: d, series: [
        { name: "순현금", key: "nc" }], empty: FULL_EMPTY });
    },
    icr: (g, co) => {
      const y = fin(co, ["fin_cost"]), d = y.map((r) => ({ ...r, icr: r.fin_cost > 0 && r.op != null ? r.op / r.fin_cost : null }));
      card(g, { title: "이자보상배율(근사)", sub: y.u + " · 영업이익 / 금융비용 — 금융비용에는 이자 말고 환손실 등도 들어 있다", data: d, fmt: fmt.x, series: [
        { name: "영업이익 / 금융비용", key: "icr", type: "line" }], empty: FULL_EMPTY });
    },
    turnover: (g, co) => {
      const y = finT(co, ["inv", "recv"], 1);
      const avg = (r, p, k) => (r[k] != null && p?.[k] != null ? (r[k] + p[k]) / 2 : r[k]);
      const d = y.map((r, i) => {
        const p = y[i - y.lag];
        return { ...r, at: div(r.revenue, avg(r, p, "assets")), it: div(r.revenue, avg(r, p, "inv")), rt: div(r.revenue, avg(r, p, "recv")) };
      }).slice(y.lead).map((r) => ({ ...r, id: r.it ? 365 / r.it : null, rd: r.rt ? 365 / r.rt : null }));
      const times = (v) => (v == null ? "-" : `${fmt.n(v, 2)}회`), days = (v) => (v == null ? "-" : `${fmt.n(v)}일`);
      card(g, { title: "회전율", sub: y.u + " · 매출액 / 평균 자산 · 재고 · 매출채권", data: d, fmt: times, auto: true, series: [
        { name: "총자산회전율", key: "at", type: "line" }, { name: "재고자산회전율", key: "it", type: "line" }, { name: "매출채권회전율", key: "rt", type: "line" }] });
      card(g, { title: "회전일수", sub: y.u + " · 365 / 회전율", data: d, fmt: days, series: [
        { name: "재고자산 회전일수", key: "id", type: "line" }, { name: "매출채권 회전일수", key: "rd", type: "line" }], empty: FULL_EMPTY });
    },

    // ---------------- 밸류에이션
    pbrBand: (g, co) => bandCard(g, co, "PBR 밴드", "자본", "pbr", "eq", 2),
    psrBand: (g, co) => bandCard(g, co, "PSR 밴드", "매출액", "psr", "rev", 2),
    porBand: (g, co) => bandCard(g, co, "POR 밴드", "영업이익", "por", "op", 1),
    pdrBand: (g, co) => bandCard(g, co, "PDR 밴드", "배당금 총액", "pdr", "dvA", 1, "연간 배당금 총액 — 사업보고서가 나오는 다음 해 4월부터 반영"),
    pocfrBand: (g, co) => bandCard(g, co, "POCFR 밴드", "영업현금흐름", "pocfr", "cfoA", 1, "연간 영업현금흐름 — 다음 해 4월부터 반영"),
    pfcfrBand: (g, co) => bandCard(g, co, "PFCFR 밴드", "잉여현금흐름", "pfcfr", "fcfA", 1, "연간 FCF(영업CF − 유형자산 취득) — 다음 해 4월부터 반영"),
    psr: (g, co) => {
      const d = monthlyValuation(co).slice(-state.span * 12);
      card(g, { title: "PSR 추이", sub: "시가총액 / 최근 4분기 매출액", data: d, fmt: fmt.x, series: [{ name: "PSR", key: "psr", type: "line" }] });
      card(g, { title: "POR 추이", sub: "시가총액 / 최근 4분기 영업이익 (적자 구간은 비움)", data: d, fmt: fmt.x, series: [{ name: "POR", key: "por", type: "line" }] });
    },
    evEbitda: (g, co) => {
      const mv = monthlyValuation(co);
      const y = finT(co, ["dep", "amort"]), d = y.map((r) => {
        const cap = mv.filter((m) => m.ym <= r.key).slice(-1)[0]?.cap;
        const ebitda = r.op != null && (r.dep != null || r.amort != null) ? r.op + (r.dep || 0) + (r.amort || 0) : null;
        const debt = sum(r.borrow_st, r.borrow_cl, r.bonds, r.borrow_lt), liq = sum(r.cash, r.st_fin);
        const ev = cap != null && (debt != null || liq != null) ? cap + (debt || 0) - (liq || 0) : null;
        return { ...r, ev, eve: ebitda > 0 && ev != null ? ev / ebitda : null };
      });
      card(g, { title: "EV/EBITDA", sub: at(y) + " · EV = 시가총액 + 차입금 − 현금·단기금융상품", data: d, fmt: fmt.x, series: [
        { name: "EV/EBITDA", key: "eve", type: "line" }], empty: "감가상각비를 현금흐름표에 따로 적은 회사만 계산됩니다(대부분은 주석에만 있다)." });
    },
    pershare: (g, co) => {
      const all = rows(co.N).filter((r) => r.freq === "Y").slice(-(state.span + 3));
      const lab = (r) => `${r.period.slice(0, 4)}${r.est ? "(E)" : ""}`;
      const mk = (k) => all.map((r) => ({ label: lab(r), a: r.est ? null : r[k], e: r.est ? r[k] : null }));
      const two = (k) => [{ name: "실적", key: "a", stack: "x", color: css("--s1") }, { name: "추정", key: "e", stack: "x", color: css("--s1"), hatch: true }];
      card(g, { title: "EPS (주당순이익)", sub: "원 · 빗금 = 증권사 추정(네이버)", data: mk("eps"), fmt: fmt.won, series: two() });
      card(g, { title: "BPS (주당순자산)", sub: "원", data: mk("bps"), fmt: fmt.won, series: two() });
      card(g, { title: "DPS (주당배당금)", sub: "원", data: mk("dps"), fmt: fmt.won, series: two() });
      const sh = co.shares?.issued;
      const y = fin(co, ["revenue"]), d = y.map((r) => ({ ...r, sps: sh && r.revenue != null ? (r.revenue * 1e8) / sh : null }));
      card(g, { title: "SPS (주당매출액)", sub: y.u + " · 원 · 매출액 / 현재 발행주식수(근사)", data: d, fmt: fmt.won, series: [{ name: "SPS", key: "sps" }] });
    },

    // ---------------- 주주환원
    divTotal: (g, co) => {
      const d = yearly(co).map((r) => ({ ...r, dt: r.div_total ?? abs(r.div_paid) }));
      card(g, { title: "배당금 총액", sub: "연간 · 억원 (사업보고서, 없으면 현금흐름표의 배당금 지급)", data: d, series: [{ name: "배당금 총액", key: "dt" }],
        empty: "배당 정보(DART) 백필 후 표시됩니다." });
    },
    buyback: (g, co) => {
      const y = fin(co, ["buyback"]), d = y.map((r) => ({ ...r, bb: abs(r.buyback) })).map((r) => ({ ...r, br: r.bb != null && r.np_ctrl > 0 ? (r.bb / r.np_ctrl) * 100 : null }));
      card(g, { title: "자사주 매입", sub: y.u + " · 억원 · 현금흐름표의 자기주식 취득 · 비율 = 매입 / 지배순이익", data: d, series: [
        { name: "매입 금액", key: "bb" }, { name: "순이익 대비", key: "br", type: "line", right: true, fmt: fmt.pct }], empty: FULL_EMPTY });
    },
    treasury: (g, co) => {
      const s = co.shares || {};
      const el = document.createElement("div");
      el.className = "card";
      const r = s.issued && s.treasury != null ? (s.treasury / s.issued) * 100 : null;
      el.innerHTML = `<h3>자기주식 현황</h3><div class="sub">보통주 · 최근 사업보고서</div>
        <dl class="kv" style="margin:12px 0"><dt>발행주식수</dt><dd>${s.issued ? fmt.n(s.issued) + "주" : "-"}</dd>
        <dt>자기주식</dt><dd>${s.treasury != null ? fmt.n(s.treasury) + "주" : "-"}</dd>
        <dt>자기주식 비율</dt><dd>${fmt.pct(r, 2)}</dd><dt>유통주식수</dt><dd>${s.float ? fmt.n(s.float) + "주" : "-"}</dd></dl>`;
      g.appendChild(el);
    },

    // ---------------- 2026-12-13 추가 (비교표 '하' 항목)
    news: async (g, co) => {                      // 이 종목의 공시 · 리포트 · 투자신호 (인사이트 탭을 종목코드로 거른다)
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>최근 소식</h3><div class="sub">공시 30일 · 리포트 90일 · 투자신호</div><div class="muted small">불러오는 중…</div>`;
      g.appendChild(el);
      const [dis, res, sig] = await Promise.all(["disclosure", "research", "signal"].map((t) => api("insight", { tab: t }).catch(() => [])));
      if (!el.isConnected) return;
      const c = co.code;
      const items = [
        ...(dis || []).filter((r) => r.code === c).map((r) => ({ d: String(r.date), k: "공시", t: `${r.cat ? "[" + r.cat + "] " : ""}${r.title}`, u: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.rcept_no}` })),
        ...(res || []).filter((r) => r.code === c).map((r) => ({ d: String(r.date), k: "리포트", t: `${r.title} · ${r.broker || ""}`, u: `https://m.stock.naver.com/research/${r.kind}/${r.id}` })),
        ...(sig || []).filter((r) => r.code === c).map((r) => ({ d: String(r.date), k: "신호", t: r.text, u: "" })),
      ].sort((a, b) => (a.d < b.d ? 1 : -1));
      const tabs = ["전체", "공시", "리포트", "신호"];
      let on = "전체";
      const draw = () => {
        const xs = items.filter((x) => on === "전체" || x.k === on).slice(0, 12);
        el.innerHTML = `<h3>최근 소식</h3><div class="sub">공시 30일 · 리포트 90일 · 투자신호(숫자로 확인되는 사실)</div>
          <div class="seg" style="margin:6px 0">${tabs.map((t) => `<button data-t="${t}" class="${t === on ? "on" : ""}">${t} ${t === "전체" ? items.length : items.filter((x) => x.k === t).length}</button>`).join("")}</div>
          ${xs.length ? `<div class="hnews two">${xs.map((x) => `<a ${x.u ? `href="${esc(x.u)}" target="_blank" rel="noopener"` : ""}><span class="muted small">${esc(mmdd(x.d))}</span><span class="tag">${x.k}</span><span>${esc(x.t)}</span></a>`).join("")}</div>`
            : `<div class="muted small">해당 기간 소식이 없습니다.</div>`}`;
        el.querySelector(".seg").onclick = (e) => { const b = e.target.closest("button"); if (b) { on = b.dataset.t; draw(); } };
      };
      draw();
    },
    capVsBook: (g, co) => {                       // 재무상태 — 매출 vs 자본 vs 시총
      const mv = monthlyValuation(co);
      const y = fin(co, ["equity"]), d = y.map((r) => ({ ...r, cap: mv.filter((m) => m.ym <= r.key).slice(-1)[0]?.cap ?? null }));
      card(g, { title: "매출액 vs 자본 vs 시가총액", sub: y.u + " · 억원 · 시가총액은 기간 말 월말 종가 × 현재 주식수", data: d, series: [
        { name: "매출액", key: "revenue" }, { name: "자본총계", key: "equity" }, { name: "시가총액", key: "cap", type: "line", right: true, color: css("--text") }] });
    },
    eqMix: (g, co) => {
      const y = fin(co, ["retained"]), d = y.map((r) => ({ ...r, other: r.equity != null && r.retained != null ? r.equity - r.retained : null }));
      card(g, { title: "자본 구성", sub: at(y) + " · 억원 · 이익잉여금 + 그 외(자본금·자본잉여금·기타·비지배)", data: d, series: [
        { name: "이익잉여금", key: "retained", stack: "e" }, { name: "그 외 자본", key: "other", stack: "e" }], empty: FULL_EMPTY });
    },
    ccr: (g, co) => {
      const y = fin(co, ["cfo"]), d = y.map((r) => ({ ...r, ccr: r.np > 0 && r.cfo != null ? (r.cfo / r.np) * 100 : null }));
      card(g, { title: "현금전환비율 (CCR)", sub: y.u + " · 영업현금흐름 / 순이익 — 100%보다 크면 이익이 현금으로 들어온다", data: d, fmt: fmt.pct, series: [
        { name: "CCR", key: "ccr", type: "line" }], empty: FULL_EMPTY });
    },
    capexRatio: (g, co) => {
      const y = fin(co, ["capex"], 1), cx = y.map((r) => abs(r.capex));
      const d = y.map((r, i) => ({ ...r, cx: cx[i], cr: pct(cx[i], r.revenue), cg: cx[i - y.yoy] > 0 && cx[i] != null ? (cx[i] / cx[i - y.yoy] - 1) * 100 : null })).slice(y.lead);
      card(g, { title: "CAPEX · 매출액 대비", sub: y.u + " · 억원 · 유형자산 취득 · 비율 = 유형자산 취득 / 매출액", data: d, series: [
        { name: "CAPEX", key: "cx" }, { name: "매출액 대비", key: "cr", type: "line", right: true, fmt: fmt.pct }], empty: FULL_EMPTY });
      card(g, { title: "CAPEX 증가율", sub: y.u + " · 전년 대비", data: d, fmt: fmt.pct, series: [{ name: "CAPEX 증가율", key: "cg" }], empty: FULL_EMPTY });
    },
    dupont: (g, co) => {
      const y = finT(co, ["equity"], 1);
      const avg = (r, p, k) => (r[k] != null && p?.[k] != null ? (r[k] + p[k]) / 2 : r[k]);
      const d = y.map((r, i) => {
        const p = y[i - y.lag], A = avg(r, p, "assets"), E = avg(r, p, "equity");
        const npm = div(r.np, r.revenue), at = div(r.revenue, A), lev = div(A, E);
        return { ...r, npm: npm == null ? null : npm * 100, at, lev, roe: npm != null && at != null && lev != null ? npm * at * lev * 100 : null };
      }).slice(y.lead);
      card(g, { title: "ROE 듀퐁분석", sub: y.u + " · ROE = 순이익률 × 총자산회전율 × 레버리지 (평균 자산·자본)", data: d, fmt: fmt.pct, series: [
        { name: "ROE", key: "roe", type: "line" }, { name: "순이익률", key: "npm", type: "line" }] });
      card(g, { title: "총자산회전율 · 레버리지", sub: y.u + " · 배 (레버리지 = 평균 자산 / 평균 자본)", data: d, fmt: fmt.x, auto: true, series: [
        { name: "총자산회전율", key: "at", type: "line" }, { name: "레버리지", key: "lev", type: "line" }] });
    },
    costGrowth: (g, co) => {
      const y = fin(co, ["cogs", "sga"], 1);
      const gr = (a, b) => (a != null && b > 0 ? (a / b - 1) * 100 : null);
      const d = y.map((r, i) => ({ ...r, p: y[i - y.yoy] })).map((r) => ({ ...r, gc: gr(r.cogs, r.p?.cogs), gs: gr(r.sga, r.p?.sga), gr: gr(r.revenue, r.p?.revenue) })).slice(y.lead);
      card(g, { title: "비용 증가율", sub: y.u + " · 전년 대비 — 매출보다 비용이 빨리 늘면 이익률이 떨어진다", data: d, fmt: fmt.pct, series: [
        { name: "매출액", key: "gr", type: "line" }, { name: "매출원가", key: "gc", type: "line" }, { name: "판매관리비", key: "gs", type: "line" }], empty: FULL_EMPTY });
    },
    cycle: (g, co) => {
      const y = finT(co, ["inv", "recv"], 1);
      const avg = (r, p, k) => (r[k] != null && p?.[k] != null ? (r[k] + p[k]) / 2 : r[k]);
      const d = y.map((r, i) => {
        const p = y[i - y.lag], id = r.revenue > 0 && avg(r, p, "inv") != null ? (avg(r, p, "inv") / r.revenue) * 365 : null,
          rd = r.revenue > 0 && avg(r, p, "recv") != null ? (avg(r, p, "recv") / r.revenue) * 365 : null,
          base = r.cogs > 0 ? r.cogs : r.revenue, pd = base > 0 && avg(r, p, "payable") != null ? (avg(r, p, "payable") / base) * 365 : null;
        const cyc = id != null && rd != null ? id + rd : null;
        return { ...r, cyc, pd, ccc: cyc != null && pd != null ? cyc - pd : null, ccr: r.np > 0 && r.cfo != null ? (r.cfo / r.np) * 100 : null };
      }).slice(y.lead);
      card(g, { title: "영업순환주기 · 현금 회전일수", sub: y.u + " · 영업순환주기 = 재고 + 매출채권 회전일수 · 현금 회전일수 = 영업순환주기 − 매입채무 회전일수(매출원가 기준)", data: d,
        fmt: (v) => (v == null ? "-" : `${fmt.n(v)}일`), series: [{ name: "영업순환주기", key: "cyc", type: "line" },
          { name: "매입채무 회전일수", key: "pd", type: "line" }, { name: "현금 회전일수", key: "ccc", type: "line" }], empty: FULL_EMPTY });
    },
    pershare2: (g, co) => {
      const sh = co.shares?.issued;
      const ps = (v) => (sh && v != null ? (v * 1e8) / sh : null);
      const y = fin(co, ["cfo"]), d = y.map((r) => ({ ...r, ops: ps(r.op), ocf: ps(r.cfo), fcf: ps(r.cfo != null && r.capex != null ? r.cfo - Math.abs(r.capex) : null) }));
      card(g, { title: "OPS (주당영업이익)", sub: y.u + " · 원 · 영업이익 / 현재 발행주식수(근사)", data: d, fmt: fmt.won, series: [{ name: "OPS", key: "ops" }] });
      card(g, { title: "OCFPS (주당영업현금흐름)", sub: y.u + " · 원", data: d, fmt: fmt.won, series: [{ name: "OCFPS", key: "ocf" }], empty: FULL_EMPTY });
      card(g, { title: "FCFPS (주당잉여현금흐름)", sub: y.u + " · 원", data: d, fmt: fmt.won, series: [{ name: "FCFPS", key: "fcf" }], empty: FULL_EMPTY });
    },
    idxCompare: (g, co) => {
      const mv = monthlyValuation(co).slice(-state.span * 12);
      const keys = [["close", "주가"], ["per", "PER"], ["pbr", "PBR"], ["psr", "PSR"], ["por", "POR"]];
      const first = Object.fromEntries(keys.map(([k]) => [k, mv.find((r) => r[k] > 0)?.[k]]));
      const d = mv.map((r) => Object.fromEntries([["label", r.label], ...keys.map(([k]) => [k, first[k] && r[k] > 0 ? (r[k] / first[k]) * 100 : null])]));
      card(g, { title: "지표 지수화 비교", sub: "보이는 기간 첫 값 = 100 — 주가가 이익보다 빨리 올랐는지(배수 확장) 본다", data: d, fmt: (v) => fmt.n(v),
        series: keys.map(([k, n]) => ({ name: n, key: k, type: "line" })) });
    },
    fcfPayout: (g, co) => {
      const d = yearly(co).map((r) => {
        const dv = r.div_total ?? abs(r.div_paid), fcf = r.cfo != null && r.capex != null ? r.cfo - Math.abs(r.capex) : null;
        return { ...r, fp: dv != null && fcf > 0 ? (dv / fcf) * 100 : null };
      });
      card(g, { title: "배당성향 (순이익 · FCF 기준)", sub: "연간 · 배당금 / 지배순이익 · 배당금 / 잉여현금흐름", data: d, fmt: fmt.pct, auto: true, series: [
        { name: "순이익 기준", key: "payout", type: "line" }, { name: "FCF 기준", key: "fp", type: "line" }], empty: FULL_EMPTY });
    },
    totalReturn: (g, co) => {
      const P = (co.P || []).slice(-state.span * 12 - 1);
      if (P.length < 13) return card(g, { title: "투자자 총수익률", data: [], series: [{ key: "x" }], empty: "주가 데이터가 부족합니다." });
      const dps = Object.fromEntries(yearly(co, 50).map((r) => [r.y, r.dps]));
      const c0 = P[0][1];
      let cum = 0;
      const d = P.map(([ym, close]) => {
        if (ym.slice(4) === "04" && dps[+ym.slice(0, 4) - 1] > 0) cum += dps[+ym.slice(0, 4) - 1];   // 배당은 다음 해 4월 지급으로 본다
        return { label: `${ym.slice(2, 4)}.${ym.slice(4)}`, px: close && c0 ? (close / c0) * 100 : null, tr: close && c0 ? ((close + cum) / c0) * 100 : null };
      });
      card(g, { title: "투자자 총수익률 지수", sub: "보이는 기간 첫 달 = 100 · 총수익 = 주가 + 받은 배당(재투자 안 함)", data: d, fmt: (v) => fmt.n(v),
        series: [{ name: "주가", key: "px", type: "line" }, { name: "주가 + 배당", key: "tr", type: "line" }] });
      const yr = {};
      for (const [ym, close] of co.P || []) yr[ym.slice(0, 4)] = close;
      const ys = Object.keys(yr).sort();
      const a = ys.slice(1).map((y, i) => ({ label: y, pr: yr[ys[i]] ? (yr[y] / yr[ys[i]] - 1) * 100 : null, dr: dps[+y] && yr[ys[i]] ? (dps[+y] / yr[ys[i]]) * 100 : null })).slice(-state.span);
      card(g, { title: "연간 투자수익률", sub: "주가수익률(연말 대비) + 배당수익률(그해 DPS / 전년 말 주가)", data: a, fmt: fmt.pct, series: [
        { name: "주가수익률", key: "pr", stack: "r" }, { name: "배당수익률", key: "dr", stack: "r" }] });
    },
    retTable: async (g, co) => {
      const el = document.createElement("div");
      el.className = "card";
      g.appendChild(el);
      const P = co.P || [], now = co.snap?.price;
      const back = (n) => P[P.length - 1 - n]?.[1];
      const periods = [["1개월", 1], ["3개월", 3], ["6개월", 6], ["1년", 12], ["3년", 36], ["5년", 60], ["10년", 120]];
      const draw = (kospi) => {
        const kNow = kospi?.length ? kospi[kospi.length - 1][1] : null;
        const kBack = (n) => { if (!kospi?.length) return null; const ym = P[P.length - 1 - n]?.[0]; if (!ym) return null; const hit = kospi.filter(([d]) => d.slice(0, 6) <= ym).slice(-1)[0]; return hit?.[1]; };
        el.innerHTML = `<h3>기간 수익률</h3><div class="sub">현재가 기준 · 과거는 월말 종가${kospi ? " · 코스피 대비" : ""}</div>
          <div class="tbl-wrap"><table class="data"><thead><tr><th>기간</th><th>수익률</th>${kospi ? "<th>코스피</th><th>초과</th>" : ""}</tr></thead><tbody>${periods.map(([n, m]) => {
            const r = now && back(m) ? (now / back(m) - 1) * 100 : null, k = kNow && kBack(m) ? (kNow / kBack(m) - 1) * 100 : null;
            const c = (v) => `<td class="${v > 0 ? "up" : v < 0 ? "down" : ""}">${fmt.pct(v)}</td>`;
            return `<tr><td>${n}</td>${c(r)}${kospi ? c(k) + c(r != null && k != null ? r - k : null) : ""}</tr>`;
          }).join("")}</tbody></table></div>`;
        addCopy(el);
      };
      draw(null);
      try {
        const m = await api("insight", { tab: "market" });
        const k = (m || []).filter((r) => r.kospi != null).map((r) => [String(r.date).replaceAll("-", ""), +r.kospi]);
        if (k.length && el.isConnected) draw(k);
      } catch { /* 코스피를 못 읽어도 종목 수익률은 보인다 */ }
    },
    surprise: (g, co) => {
      const ch = co.CH || [];
      const ys = yearly(co, 50);
      const act = Object.fromEntries(ys.map((r) => [String(r.y), r.op]));
      const actR = Object.fromEntries(ys.map((r) => [String(r.y), r.revenue]));
      const per = [...new Set(ch.map((r) => String(r[1]).slice(0, 4)))].sort();
      const sp = (a, e) => (a != null && e ? ((a - e) / Math.abs(e)) * 100 : null);
      const all = per.map((y) => {
        const last = ch.filter((r) => String(r[1]).slice(0, 4) === y && r[0] <= `${y}-12-31`).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-1)[0];
        const e = last?.[2] ?? null, a = act[y] ?? null, re = last?.[5] ?? null, ra = actR[y] ?? null;
        return { label: y, a, e, s: sp(a, e), ra, re, rs: sp(ra, re) };
      });
      const d = all.filter((r) => r.a != null && r.e != null);
      const dr = all.filter((r) => r.ra != null && r.re != null);
      const none = "실적이 나온 해의 컨센서스 기록이 아직 없습니다(2026-12부터 쌓는 중).";
      card(g, { title: "영업이익 vs 예상치", sub: "연간 · 억원 · 예상치 = 그해 마지막 컨센서스(주 1회 기록)", data: d, series: [
        { name: "실제", key: "a" }, { name: "예상", key: "e", hatch: true }], empty: none });
      card(g, { title: "매출액 vs 예상치", sub: "연간 · 억원 · 예상치 = 그해 마지막 컨센서스", data: dr, series: [
        { name: "실제", key: "ra" }, { name: "예상", key: "re", hatch: true }], empty: none });
      card(g, { title: "어닝 서프라이즈", sub: "(실제 − 예상) / 예상 · ±10% 넘으면 서프라이즈/쇼크", auto: true, data: all.filter((r) => r.s != null || r.rs != null), fmt: fmt.pct,
        series: [{ name: "매출액", key: "rs" }, { name: "영업이익", key: "s" }], empty: none });
    },

    // ---------------- 2026-12-14 추가 (기능 비교 '상' 항목)
    costRatio: (g, co) => {
      const y = fin(co, ["cogs", "sga"]), d = y.map((r) => ({ ...r, cr: pct(r.cogs, r.revenue), sr: pct(r.sga, r.revenue) }));
      card(g, { title: "비용률", sub: `${y.u} · 매출 대비 매출원가 · 판매관리비 — 둘을 더하면 100% − 영업이익률`, data: d, fmt: fmt.pct, auto: true, series: [
        { name: "매출원가율", key: "cr", type: "line" }, { name: "판관비율", key: "sr", type: "line" }], empty: FULL_EMPTY });
    },
    roePbr: (g, co) => {
      // 연도별 (ROE, 연말 PBR) 점 — 오른쪽 위로 갈수록 시장이 높은 수익성에 값을 더 쳐 준다
      const mv = monthlyValuation(co);
      const capAt = (y) => [...mv].reverse().find((m) => m.ym.slice(0, 4) === String(y) && m.cap != null)?.cap ?? null;
      const pts = yearly(co).map((r) => {
        const eq = r.equity_ctrl ?? r.equity, cap = capAt(r.y);
        return { label: String(r.y), roe: div(r.np_ctrl ?? r.np, eq) * 100 || null, pbr: cap && eq > 0 ? cap / eq : null };
      })
        .filter((r) => r.roe != null && r.pbr != null);
      const el = document.createElement("div");
      el.className = "card";
      el.innerHTML = `<h3>ROE - PBR</h3><div class="sub">연간 · ROE(지배순이익 / 기말 지배자본) vs PBR(그해 마지막 달 시가총액 / 기말 지배자본)</div><div class="body"></div>`;
      g.appendChild(el);
      const body = $(".body", el);
      el._tsv = () => ["연도\tROE(%)\tPBR(배)", ...pts.map((r) => `${r.label}\t${Math.round(r.roe * 100) / 100}\t${Math.round(r.pbr * 100) / 100}`)].join("\n");
      addCopy(el);
      if (!pts.length) { body.innerHTML = `<div class="empty">${esc(FULL_EMPTY)}</div>`; return; }
      if (state.view === "table") { body.innerHTML = tableHtml(pts, [{ name: "ROE", key: "roe" }, { name: "PBR", key: "pbr" }], (v) => fmt.n(v, 2)); return; }
      const box = document.createElement("div");
      box.className = "chart";
      body.appendChild(box);
      const c = C();
      const chart = EC.init(box, null, { renderer: "svg" });
      const last = pts.length - 1;
      chart.setOption({
        animation: false, textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif" },
        grid: { left: 8, right: 16, top: 24, bottom: 24, containLabel: true },
        tooltip: { trigger: "item", backgroundColor: c.surface2, borderColor: c.line, textStyle: { fontSize: 12, color: c.text },
          formatter: (p) => `${p.data[2]}<br>ROE ${fmt.pct(p.data[0])} · PBR ${fmt.x(p.data[1])}` },
        xAxis: { type: "value", name: "ROE", nameLocation: "middle", nameGap: 22, nameTextStyle: { color: c.muted, fontSize: 11 }, scale: true,
          splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => fmt.pct(v) } },
        yAxis: { type: "value", scale: true, splitNumber: 4, splitLine: { lineStyle: { color: c.line } }, axisLabel: { color: c.muted, fontSize: 11, formatter: (v) => fmt.x(v) } },
        series: [
          { type: "line", data: pts.map((r) => [r.roe, r.pbr, r.label]), symbol: "none", lineStyle: { color: c.line, width: 1 }, silent: true, z: 1 },
          { type: "scatter", data: pts.map((r, i) => ({ value: [r.roe, r.pbr, r.label], itemStyle: { color: i === last ? c.s[1] : c.s[0], borderColor: c.surface, borderWidth: 2 } })),
            symbolSize: 10, z: 2, label: { show: true, position: "top", color: c.text2, fontSize: 11, formatter: (p) => p.data.value[2].slice(2) } },
        ],
      });
      state.charts.push(chart);
    },
    sharesTrend: (g, co) => {
      const d = (co.SH || []).map(([y, issued, tre, flt, major]) => ({ label: String(y), tre, rest: issued != null ? issued - (tre || 0) : null,
        tr: pct(tre, issued), major })).slice(-state.span);
      const man = (v) => (v == null ? "-" : `${fmt.n(v / 1e4)}만주`);
      const none = "연도별 주식수를 모으는 중입니다(새벽 배치가 최신 해부터 채운다).";
      card(g, { title: "발행주식수 추이", sub: "연간 · 보통주 · 사업보고서 기준", data: d, fmt: man, series: [
        { name: "자기주식 외", key: "rest", stack: "s" }, { name: "자기주식", key: "tre", stack: "s" }], empty: none });
      card(g, { title: "자기주식 비율 · 최대주주 지분율", sub: "연간 · % · 최대주주는 특수관계인 포함", data: d, fmt: fmt.pct, auto: true, series: [
        { name: "최대주주+특수관계인", key: "major", type: "line" }, { name: "자기주식", key: "tr", type: "line" }], empty: none });
    },
    holders: (g, co) => {
      const h = co.HD;
      const s = co.shares || {};
      const lastSH = (co.SH || []).slice(-1)[0];
      const issued = lastSH?.[1] ?? s.issued, tre = lastSH?.[2] ?? s.treasury;
      const major = lastSH?.[4] ?? (h ? h.d.reduce((a, r) => a + (r[3] || 0), 0) : null);
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>최대주주 및 특수관계인</h3><div class="sub">${h ? `${h.y}년 사업보고서 · 기말 · 보통주` : "사업보고서"}</div><div class="body"></div>`;
      g.appendChild(el);
      const body = $(".body", el);
      if (!h || !h.d.length) { body.innerHTML = `<div class="empty">주주 현황을 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다).</div>`; addCopy(el); return; }
      body.innerHTML = `<div class="tbl-wrap"><table class="data"><thead><tr><th>이름</th><th>관계</th><th>주식수</th><th>지분율</th></tr></thead><tbody>${
        h.d.map(([n, rel, sh, rt]) => `<tr><td>${esc(n)}</td><td>${esc(rel)}</td><td>${sh != null ? fmt.n(sh) : "-"}</td><td>${fmt.pct(rt, 2)}</td></tr>`).join("")
      }<tr><td><b>합계</b></td><td></td><td></td><td><b>${fmt.pct(major, 2)}</b></td></tr></tbody></table></div>`;
      addCopy(el);
    },

    // ---------------- 2026-12-14 추가 (비교표 '중' 항목)
    otherPl: (g, co) => {
      const d = fin(co, ["oth_inc", "oth_cost", "equity_inc"]);
      card(g, { title: "기타손익 · 지분법손익", sub: d.u + " · 억원 · 영업이익과 순이익 사이에서 금융손익 말고 움직이는 항목", data: d, series: [
        { name: "기타수익", key: "oth_inc" }, { name: "기타비용", key: "oth_cost" }, { name: "지분법손익", key: "equity_inc" }], empty: FY3 });
    },
    assetLayout: (g, co) => {
      const y = fin(co, ["ppe"]), d = y.map((r) => {
        const liq = sum(r.cash, r.st_fin), nca = r.ncur_assets ?? (r.assets != null && r.cur_assets != null ? r.assets - r.cur_assets : null);
        const intg = sum(r.intang, r.goodwill), invs = sum(r.inv_prop, r.assoc);
        const oc = r.cur_assets != null ? r.cur_assets - (liq || 0) - (r.recv || 0) - (r.inv || 0) : null;
        const on = nca != null && r.ppe != null ? nca - r.ppe - (intg || 0) - (invs || 0) : null;
        return { ...r, liq, intg, invs, oc: oc > 0 ? oc : oc == null ? null : 0, on: on > 0 ? on : on == null ? null : 0, has: r.ppe != null ? 1 : null };
      }).filter((r) => r.has);
      const ser = [["현금·단기금융", "liq"], ["매출채권", "recv"], ["재고자산", "inv"], ["기타 유동자산", "oc"], ["유형자산", "ppe"],
        ["무형자산(영업권 포함)", "intg"], ["투자부동산·관계기업", "invs"], ["기타 비유동자산", "on"]];
      card(g, { title: "자산의 배치", sub: at(y) + " · 억원 · 회사가 돈을 어디에 묻어 두었나", data: d, series: ser.map(([name, key]) => ({ name, key, stack: "a" })), empty: FULL_EMPTY });
      const l = d[d.length - 1];
      if (l) pieCard(g, `자산의 배치 (${l.label})`, "기말 · 억원 · 비중", ser.map(([n, k]) => [n, l[k]]).filter(([, v]) => v > 0));
    },
    nwc: (g, co) => {
      const y = finT(co, ["payable"]), d = y.map((r) => {
        const nwc = r.payable != null && (r.recv != null || r.inv != null) ? (r.recv || 0) + (r.inv || 0) - r.payable : null;
        return { ...r, nwc, nwcR: pct(nwc, r.revenue) };
      });
      card(g, { title: "순운전자본", sub: at(y) + " · 억원 · 매출채권 + 재고자산 − 매입채무", data: d, series: [
        { name: "매출채권", key: "recv" }, { name: "재고자산", key: "inv" }, { name: "매입채무", key: "payable" },
        { name: "순운전자본", key: "nwc", type: "line", color: css("--text") }], empty: FY3 });
      card(g, { title: "순운전자본 / 매출액", sub: y.u + " · % · 매출 1원을 만드는 데 묶이는 돈", data: d, fmt: fmt.pct, series: [{ name: "순운전자본 / 매출액", key: "nwcR", type: "line" }], empty: FY3 });
    },
    epsPer: (g, co) => {
      const mv = monthlyValuation(co);
      const capAt = (y) => [...mv].reverse().find((m) => m.ym.slice(0, 4) === String(y) && m.cap != null)?.cap ?? null;
      const y = yearly(co, state.span + 1);
      const d = y.map((r, i) => {
        const np = r.np_ctrl ?? r.np, pn = y[i - 1] ? (y[i - 1].np_ctrl ?? y[i - 1].np) : null, cap = capAt(r.y);
        const gr = pn > 0 && np != null ? (np / pn - 1) * 100 : null, per = np > 0 && cap ? cap / np : null;
        return { label: String(r.y), gr, per, peg: per != null && gr > 0 ? per / gr : null };
      }).slice(1);
      scatterCard(g, "EPS 증가율 - PER", "연간 · 지배순이익 증가율(주식수 변화 무시) vs 그해 마지막 달 PER — 왼쪽 위는 이익이 덜 늘었는데 비싼 해",
        d.filter((r) => r.gr != null && r.per != null).map((r) => ({ label: r.label, x: r.gr, y: r.per })), "EPS 증가율", fmt.pct, fmt.x);
      card(g, { title: "PEG", sub: "연간 · PER / EPS 증가율(%) — 이익이 줄어든 해는 비운다", data: d, fmt: (v) => fmt.n(v, 2), series: [{ name: "PEG", key: "peg", type: "line" }] });
    },
    volume: (g, co) => {
      const d = (co.P || []).filter((r) => r[3] != null).slice(-state.span * 12)
        .map(([ym, close, , vol]) => ({ label: `${ym.slice(2, 4)}.${ym.slice(4)}`, vol, amt: close && vol ? (close * vol) / 1e8 : null }));
      const empty = "월별 거래량은 다음 새벽 배치부터 보입니다.";
      card(g, { title: "월별 거래량", sub: "월 · 만주", data: d, fmt: (v) => (v == null ? "-" : `${fmt.n(v / 1e4)}만주`), series: [{ name: "거래량", key: "vol" }], empty });
      card(g, { title: "월별 거래대금(어림)", sub: "월 · 억원 · 거래량 × 월말 종가", data: d, series: [{ name: "거래대금", key: "amt" }], empty });
    },
    investor: (g, co) => later(g, codeJson("flow_s", "C", co.code), (s, f) => {
      const d = (f?.d || []).map(([dt, fr, org, ind, close, hold]) => ({ dt, label: `${dt.slice(2, 4)}.${dt.slice(4)}`, fr, org, ind, close, hold }));
      const none = "종목별 투자자 동향은 다음 새벽 배치부터 보입니다.";
      let a = [0, 0, 0];
      const cum = d.map((r) => { a = [a[0] + (r.fr || 0), a[1] + (r.org || 0), a[2] + (r.ind || 0)]; return { ...r, cf: a[0], co: a[1], ci: a[2] }; });
      card(s, { title: "투자자별 누적 순매수", sub: `최근 ${d.length}거래일 · 억원 · 순매수 주수 × 그날 종가`, data: cum, empty: none, series: [
        { name: "외국인", key: "cf", type: "line" }, { name: "기관", key: "co", type: "line" }, { name: "개인", key: "ci", type: "line" }] });
      const wk = [];
      for (const r of d) {                                           // 주별 합 (월요일 기준 주)
        const t = new Date(`20${r.dt.slice(0, 2)}-${r.dt.slice(2, 4)}-${r.dt.slice(4)}T00:00:00`);
        const mon = new Date(t - ((t.getDay() + 6) % 7) * 864e5), key = `${String(mon.getMonth() + 1).padStart(2, "0")}.${String(mon.getDate()).padStart(2, "0")}`;
        let w = wk[wk.length - 1];
        if (!w || w.label !== key) wk.push((w = { label: key, fr: 0, org: 0, ind: 0 }));
        w.fr += r.fr || 0; w.org += r.org || 0; w.ind += r.ind || 0;
      }
      card(s, { title: "주별 순매수", sub: "주(월요일 시작) · 억원", data: wk, empty: none, series: [
        { name: "외국인", key: "fr" }, { name: "기관", key: "org" }, { name: "개인", key: "ind" }] });
    }),
    insider: (g, co) => later(g, codeJson("own", "D", co.code), (s, o) => {
      const el = o?.el || [];
      const closeAt = Object.fromEntries((co.P || []).map((r) => [r[0], r[1]]));
      const px = (dt) => closeAt[dt.slice(0, 6)] ?? co.snap?.price ?? null;
      const rowsE = el.map(([dt, nm, pos, chg, hold, rt]) => ({ dt: d8(dt), nm, pos, chg, hold, rt, amt: chg != null && px(dt) ? (chg * px(dt)) / 1e8 : null }));
      const none = "임원·주요주주 소유보고를 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다).";
      const by = {};
      for (const r of rowsE) { const m = r.dt.slice(0, 6); (by[m] ||= { q: 0, a: 0 }); by[m].q += r.chg || 0; by[m].a += r.amt || 0; }
      const months = Object.keys(by).sort().slice(-state.span * 12);
      let acc = 0;
      const d = months.map((m) => { acc += by[m].a; return { label: `${m.slice(2, 4)}.${m.slice(4)}`, a: by[m].a, cum: acc }; });
      card(s, { title: "내부자 순매수 금액(어림)", sub: "월 · 억원 · 임원·주요주주 소유보고의 증감 주수 × 그 달 월말 종가 (보고 단가는 DART API에 없다)", data: d, empty: none, series: [
        { name: "월 순매수", key: "a" }, { name: "누적", key: "cum", type: "line", right: true, color: css("--text") }] });
      const box = document.createElement("div");
      box.className = "card wide";
      const last = rowsE.slice(-15).reverse();
      box.innerHTML = `<h3>내부자 거래</h3><div class="sub">임원·주요주주 특정증권등 소유상황보고 · 최근 ${last.length}건 · 금액은 어림</div>${last.length ? `<div class="tbl-wrap"><table class="data"><thead><tr>
        <th>보고일</th><th>보고자</th><th>직위·관계</th><th>증감(주)</th><th>금액(어림)</th><th>보유(주)</th><th>보유비율</th></tr></thead><tbody>${last.map((r) => `<tr>
        <td>${esc(ymd(r.dt))}</td><td>${esc(r.nm)}</td><td>${esc(r.pos)}</td><td class="${r.chg > 0 ? "up" : r.chg < 0 ? "down" : ""}">${fmt.n(r.chg)}</td>
        <td class="${r.amt > 0 ? "up" : r.amt < 0 ? "down" : ""}">${fmt.eok(r.amt)}</td><td>${fmt.n(r.hold)}</td><td>${fmt.pct(r.rt, 2)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">${none}</div>`}`;
      s.appendChild(box);
      addCopy(box);
    }),
    major5: (g, co) => later(g, codeJson("own", "D", co.code), (s, o) => {
      const mj = (o?.mj || []).map((r) => [d8(r[0]), ...r.slice(1)]);
      const none = "5% 대량보유 보고를 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다).";
      const latest = {};
      for (const r of mj) latest[r[1]] = r;                           // 보고자마다 마지막 보고
      const cur = Object.values(latest).filter((r) => (r[3] || 0) > 0).sort((a, b) => (b[3] || 0) - (a[3] || 0));
      const box = document.createElement("div");
      box.className = "card wide";
      box.innerHTML = `<h3>5% 이상 보유주주</h3><div class="sub">주식등의 대량보유상황보고 · 보고자마다 마지막 보고 (5% 미만으로 줄어 보고를 끝낸 곳은 뺐다)</div>${cur.length ? `<div class="tbl-wrap"><table class="data"><thead><tr>
        <th>보고자</th><th>마지막 보고</th><th>주식수</th><th>보유비율</th><th>직전 대비</th><th>사유</th></tr></thead><tbody>${cur.map((r) => `<tr><td>${esc(r[1])}</td><td>${esc(ymd(r[0]))}</td>
        <td>${fmt.n(r[2])}</td><td>${fmt.pct(r[3], 2)}</td><td class="${r[4] > 0 ? "up" : r[4] < 0 ? "down" : ""}">${r[4] == null ? "-" : `${r[4] > 0 ? "+" : ""}${fmt.n(r[4], 2)}%p`}</td><td>${esc(r[5])}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">${none}</div>`}`;
      s.appendChild(box);
      addCopy(box);
      const top = cur.slice(0, 5).map((r) => r[1]);
      const months = [...new Set(mj.map((r) => r[0].slice(0, 6)))].sort();
      const lastV = {};
      const d = months.map((m) => {
        for (const r of mj) if (r[0].slice(0, 6) === m && top.includes(r[1])) lastV[r[1]] = r[3];
        return Object.fromEntries([["label", `${m.slice(2, 4)}.${m.slice(4)}`], ...top.map((n, i) => ["h" + i, lastV[n] ?? null])]);
      });
      card(s, { title: "5% 보유주주 보유비율 변동", sub: "보고가 있던 달 · % · 지금 보유비율 큰 5곳", data: d, fmt: (v) => fmt.pct(v, 2), empty: none,
        series: top.map((n, i) => ({ name: n, key: "h" + i, type: "line" })) });
    }),
    minority: (g, co) => {
      const d = rows(co.OY).map((r) => ({ ...r, label: String(r.y) })).slice(-state.span);
      const none = "소액주주 현황을 모으는 중입니다(새벽 배치가 최신 해부터 채운다).";
      card(g, { title: "소액주주 수", sub: "연말 · 명 · 사업보고서", data: d, fmt: (v) => (v == null ? "-" : `${fmt.n(v)}명`), series: [{ name: "소액주주", key: "mr_holders" }], empty: none });
      card(g, { title: "소액주주 지분율", sub: "연말 · % · 발행주식 중 소액주주가 가진 비율", data: d, fmt: (v) => fmt.pct(v, 2), series: [{ name: "소액주주 지분율", key: "mr_shares_rate", type: "line" }], empty: none });
    },
    ownerMix: (g, co) => later(g, codeJson("own", "D", co.code), (s, o) => {
      const sh = (co.SH || []).slice(-1)[0], oy = rows(co.OY).slice(-1)[0] || {};
      const issued = sh?.[1] ?? co.shares?.issued, tre = sh?.[2] ?? co.shares?.treasury;
      const major = sh?.[4] ?? (co.HD ? co.HD.d.reduce((a, r) => a + (r[3] || 0), 0) : null);
      const fam = new Set((co.HD?.d || []).map((r) => r[0].replace(/\s/g, "")));
      const latest = {};
      for (const r of o?.mj || []) latest[r[1]] = r;
      const five = Object.values(latest).filter((r) => (r[3] || 0) >= 5 && !fam.has(r[1].replace(/\s/g, "")) && !/특별관계자|외\s*\d+/.test(r[1]) || false)
        .reduce((a, r) => a + (r[3] || 0), 0);
      const trp = pct(tre, issued), mr = oy.mr_shares_rate;
      const known = (major || 0) + (five || 0) + (trp || 0) + (mr || 0);
      const items = [["최대주주+특수관계인", major], ["5% 이상 주주(그 외)", five || null], ["자기주식", trp], ["소액주주", mr], ["기타", known < 100 ? 100 - known : null]]
        .filter(([, v]) => v > 0);
      if (major == null && !five && mr == null) {
        card(s, { title: "투자자별 지분 현황", data: [], series: [{ key: "x" }], empty: "주주 현황을 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다)." });
        return;
      }
      pieCard(s, `투자자별 지분 현황${sh?.[0] ?? co.HD?.y ? ` (${sh?.[0] ?? co.HD?.y})` : ""}`, "보통주 · % · 최대주주·자기주식·소액주주는 사업보고서, 5% 주주는 대량보유 보고(최대주주 계열 제외) — 시점이 달라 합이 100을 넘을 수 있다",
        items, (v) => fmt.pct(v, 2));
    }),
    tsHold: (g, co) => {
      const sh = Object.fromEntries((co.SH || []).map((r) => [r[0], r]));
      const d = rows(co.OY).map((r) => ({ label: String(r.y), end: r.ts_end ?? sh[r.y]?.[2] ?? null, iss: sh[r.y]?.[1] ?? null }))
        .concat((co.SH || []).filter((r) => !rows(co.OY).some((x) => x.y === r[0])).map((r) => ({ label: String(r[0]), end: r[2], iss: r[1] })))
        .sort((a, b) => a.label.localeCompare(b.label)).map((r) => ({ ...r, rt: pct(r.end, r.iss) })).slice(-state.span);
      const man = (v) => (v == null ? "-" : `${fmt.n(v / 1e4, v < 1e5 ? 1 : 0)}만주`);
      card(g, { title: "자기주식 보유 추이", sub: "연말 · 보통주 · 사업보고서", data: d, fmt: man, series: [{ name: "자기주식", key: "end" }],
        empty: "연도별 자기주식 수를 모으는 중입니다." });
    },
    tsMoves: (g, co) => {
      const d = rows(co.OY).map((r) => ({ ...r, label: String(r.y) })).slice(-state.span);
      const man = (v) => (v == null ? "-" : `${fmt.n(v / 1e4, Math.abs(v) < 1e5 ? 1 : 0)}만주`);
      card(g, { title: "자기주식 변동내역", sub: "연간 · 보통주 · 사업보고서 '자기주식 취득 및 처분 현황' · 기초 + 취득 − 처분 − 소각 = 기말", data: d, fmt: man, series: [
        { name: "취득", key: "ts_acq" }, { name: "처분", key: "ts_disp" }, { name: "소각", key: "ts_burn" }],
        empty: "자기주식 취득·처분 현황을 모으는 중입니다(새벽 배치가 최신 해부터 채운다)." });
    },
    tsDecision: (g, co) => later(g, codeJson("own", "D", co.code), (s, o) => {
      const td = (o?.td || []).slice().reverse();
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const days = (a, b) => (new Date(ymd(b)) - new Date(ymd(a))) / 864e5;
      const box = document.createElement("div");
      box.className = "card wide";
      box.innerHTML = `<h3>자사주 거래 진행상황</h3><div class="sub">최근 3년 자기주식 취득·처분·신탁계약 결정 공시 · 진행률 = 지난 날짜 / 예정 기간(실제 체결 수량이 아니다)</div>${td.length ? `<div class="tbl-wrap"><table class="data"><thead><tr>
        <th>결정일</th><th>종류</th><th>예정 주식수</th><th>예정 금액</th><th>기간</th><th>진행</th><th>목적</th></tr></thead><tbody>${td.map(([dt, kind, q, amt, b, e, pp, rno]) => {
          const prog = b && e ? Math.max(0, Math.min(100, (days(b, today) / Math.max(1, days(b, e))) * 100)) : null;
          const st = !b || !e ? "-" : today > e ? "기간 종료" : today < b ? "시작 전" : `진행 중 ${fmt.n(prog)}%`;
          return `<tr><td><a href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${esc(rno)}" target="_blank" rel="noopener">${esc(ymd(dt))}</a></td><td>${esc(kind)}</td>
          <td>${q ? fmt.n(q) : "-"}</td><td>${fmt.eok(amt != null ? amt / 1e8 : null)}</td><td>${b ? esc(ymd(b)) : ""}${e ? " ~ " + esc(ymd(e)) : ""}</td>
          <td class="${st.startsWith("진행") ? "up" : ""}">${st}</td><td>${esc(pp)}</td></tr>`;
        }).join("")}</tbody></table></div>` : `<div class="empty">${o ? "최근 3년 자기주식 취득·처분 결정 공시가 없습니다." : "자사주 결정 공시를 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다)."}</div>`}`;
      s.appendChild(box);
      addCopy(box);
    }),
    targetDist: (g, co) => {
      const tg = (co.TG || []).filter((r) => r[3] > 0);
      const cut = new Date(Date.now() - 183 * 864e5).toISOString().slice(0, 10);
      const by = {};
      for (const r of tg) if (r[0] >= cut) by[r[1]] = r;               // 증권사마다 최근 6개월 마지막 리포트
      const cur = Object.values(by).sort((a, b) => a[3] - b[3]);
      const price = co.snap?.price;
      const d = cur.map((r) => ({ label: r[1].replace(/투자증권|증권|금융투자|투자/g, "") || r[1], goal: r[3], price, up: price ? (r[3] / price - 1) * 100 : null }));
      const avg = cur.length ? cur.reduce((a, r) => a + r[3], 0) / cur.length : null;
      card(g, { title: "목표주가 분포", sub: cur.length ? `최근 6개월 증권사 ${cur.length}곳(곳마다 마지막 리포트) · 원 · 평균 ${fmt.n(avg)}원 · 최고 ${fmt.n(cur[cur.length - 1][3])} · 최저 ${fmt.n(cur[0][3])} · 현재가 대비 평균 ${fmt.pct(price ? (avg / price - 1) * 100 : null)}` : "최근 6개월 증권사 리포트",
        data: d, fmt: fmt.won, series: [{ name: "목표주가", key: "goal" }, { name: "현재가", key: "price", type: "line", color: css("--text") }],
        empty: "최근 6개월 안에 목표주가가 적힌 리포트가 없습니다(네이버 리포트 기준, 수집은 2026-12-14부터 1년치)." });
      const hist = tg.slice(-60).map((r) => ({ label: r[0].slice(2).replace(/-/g, "."), goal: r[3], at: r[4] }));
      card(g, { title: "리포트별 목표주가", sub: "리포트 날짜순 · 원 · 작성일 주가와 함께", data: hist, fmt: fmt.won, series: [
        { name: "목표주가", key: "goal", type: "line" }, { name: "작성일 주가", key: "at", type: "line" }], empty: "목표주가가 적힌 리포트가 없습니다." });
    },
    qEstimate: (g, co) => {
      const act = Object.fromEntries(series(co, "Q", 50).map((r) => [r.key, r]));
      const est = rows(co.N).filter((r) => r.freq === "Q" && r.est);
      for (const r of est) if (!act[r.period]) act[r.period] = { key: r.period, revenue: r.revenue, op: r.op, est: true };
      const years = [...new Set(Object.keys(act).map((k) => k.slice(0, 4)))].sort().slice(-4);
      const estY = new Set(est.map((r) => r.period.slice(0, 4)));
      const d = ["03", "06", "09", "12"].map((m, i) => Object.fromEntries([["label", `${i + 1}분기`], ...years.map((y) => ["y" + y, act[`${y}${m}`]?.revenue ?? null]),
        ...years.map((y) => ["o" + y, act[`${y}${m}`]?.op ?? null])]));
      const nm = (y) => `${y}${estY.has(y) ? "(E 포함)" : ""}`;
      const empty = "분기 실적이 없습니다.";
      card(g, { title: "연도별 분기 매출액", sub: "분기 · 억원 · 실적은 DART, 아직 안 나온 분기는 컨센서스(E)", data: d, empty,
        series: years.map((y, i) => ({ name: nm(y), key: "y" + y, hatch: estY.has(y) && i === years.length - 1 })) });
      card(g, { title: "연도별 분기 영업이익", sub: "분기 · 억원 · 실적은 DART, 아직 안 나온 분기는 컨센서스(E)", data: d, empty,
        series: years.map((y, i) => ({ name: nm(y), key: "o" + y, hatch: estY.has(y) && i === years.length - 1 })) });
    },
  };

  const LAYOUT = {
    summary: [[null, ["news"]], ["재무정보", ["perf", "margin", "balance", "cash"]], ["펀더멘탈", ["roe", "growth", "debt"]], ["밸류에이션", ["band", "per", "pbr"]], ["주주환원", ["dps", "dyield"]], ["주식정보", ["price", "retTable"]], ["컨센서스", ["estimate"]]],
    "finance/is": [[null, ["perf", "margin", "cost", "costRatio", "costGrowth", "nonop", "otherPl", "isTable"]]],
    "finance/bs": [[null, ["assetMix", "assetLayout", "balance", "capVsBook", "eqMix", "borrow", "wc", "nwc", "bsTable"]]],
    "finance/cf": [[null, ["cash", "ccr", "capexDep", "capexRatio", "cfTable"]]],
    "fundamental/profit": [[null, ["roe", "dupont", "roePbr", "margins", "costRatio", "ebitda"]]],
    "fundamental/growth": [[null, ["growth", "growth2", "epsPer"]]],
    "fundamental/stable": [[null, ["debt", "eqRatio", "netcash", "icr"]]],
    "fundamental/eff": [[null, ["turnover", "cycle", "ccr"]]],
    "valuation/band": [[null, ["band", "pbrBand", "psrBand", "porBand", "pdrBand", "pocfrBand", "pfcfrBand"]]],
    "valuation/multiple": [[null, ["per", "pbr", "psr", "evEbitda", "cap", "idxCompare"]]],
    "valuation/pershare": [[null, ["pershare", "pershare2"]]],
    "return/div": [[null, ["dps", "dyield", "fcfPayout", "divTotal", "shret"]]],
    "return/tsr": [[null, ["totalReturn"]]],
    "return/buyback": [[null, ["treasury", "tsHold", "tsMoves", "tsDecision", "sharesTrend", "buyback"]]],
    "return/holder": [[null, ["ownerMix", "holders", "major5", "minority", "sharesTrend"]]],
    stock: [[null, ["price", "retTable", "volume", "foreign"]], ["투자자별 매매", ["investor"]], ["내부자 · 5% 주주", ["insider", "major5"]], [null, ["sharesTrend"]]],
    consensus: [[null, ["estimate", "qEstimate", "targetDist", "surprise", "consHist"]]],
  };

  // ------------------------------------------------------------------ 화면
  function header(co) {
    const u = state.universe.find((x) => x[0] === co.code);                   // 현재가·등락은 낮에도 갱신되는 universe 값이 더 새롭다
    const s = { ...(co.snap || {}), ...(u?.[4] != null ? { price: u[4] } : {}), ...(u?.[5] != null ? { chg: u[5] } : {}) };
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
    const showUnit = !["stock", "valuation", "return"].includes(tab);
    return `<div class="ctrl">
      ${showUnit ? seg("unit", [["TTM", "4분기누적"], ["Q", "분기"], ["Y", "연도"]], state.unit) : ""}
      ${tab !== "sim" ? seg("span", [[10, "10년"], [5, "5년"], [3, "3년"]], state.span) : ""}
      <span class="sp"></span>
      ${seg("view", [["chart", "차트"], ["table", "표"]], state.view)}
    </div>`;
  }

  function business(view, co, sub) {
    if (sub === "emp") return empView(view, co);
    if (sub === "export") {
      if (co.X?.it?.length) return exportCards(view, co);
      return card(section(view, null), { title: "수출실적", data: [], series: [{ key: "x" }],
        empty: "이 종목에 연결된 수출 품목(관세청 HS코드)이 없습니다.\n품목 카탈로그에 관련 종목으로 올라 있는 회사만 나옵니다." });
    }
    if (sub !== "raw") return bizCards(view, co, sub);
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
    bizCards(view, co, sub);
  }

  /** 종목의 사업정보 JSON(biz 탭) — 한 번 읽으면 기억해 둔다 */
  async function bizOf(code) {
    let b = state.bizCache?.get(code);
    if (b === undefined) {
      b = await api("biz", { code });
      (state.bizCache ||= new Map()).set(code, b);
    }
    return b;
  }
  const ymDiff = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + +b.slice(5, 7) - +a.slice(5, 7);       // "2025.12" → "2026.03" = 3
  /** 분기 추이용 — 3년 간격으로 읽은 옛 사업보고서처럼 뒤와 6개월 넘게 떨어진 앞쪽 기간을 뺀다 */
  const recentRun = (ps) => { let i = 0; while (i + 1 < ps.length && ymDiff(ps[i], ps[i + 1]) > 6) i++; return ps.slice(i); };
  /** 보고서마다 하나씩인 값(잔고·가동률)을 단위에 맞춰 고른다 → [[기간, 값|null, 이름표]]. 연도 = 사업보고서 값 + 가장 최근 보고서 */
  function pickReports(obj, acc) {
    const ps = Object.keys(obj || {}).sort(), lab = (p) => `${p.slice(2, 4)}.${p.slice(5, 7)}`;
    if (state.unit !== "Y") return recentRun(ps).slice(-state.span * 4).map((p) => [p, obj[p], lab(p)]);
    const out = [];
    for (const p of ps.filter((x) => +x.slice(5, 7) === acc)) {
      if (out.length) for (let y = +out[out.length - 1][0].slice(0, 4) + 1; y < +p.slice(0, 4); y++) out.push([`${y}${p.slice(4)}`, null, String(y)]);   // 안 읽은 해는 빈 칸
      out.push([p, obj[p], p.slice(0, 4)]);
    }
    const last = ps[ps.length - 1];
    const years = out.slice(-state.span);
    if (last && +last.slice(5, 7) !== acc) years.push([last, obj[last], lab(last)]);
    while (years.length && !years[0][1]) years.shift();
    return years;
  }

  /** 사업정보 — 정기보고서 원문에서 뽑은 부문·지역별 매출, 수주잔고, 가동률, 연구개발비, 자회사 (stkler/biz.py) */
  async function bizCards(view, co, sub) {
    const code = co.code;
    const box = document.createElement("div");
    box.innerHTML = `<div class="loading">사업보고서 내용을 불러오는 중…</div>`;
    view.appendChild(box);
    let b;
    try { b = await bizOf(code); } catch (e) { box.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; return; }
    if (location.hash.split("/")[2] !== "business" || location.hash.split("/")[1] !== code) return;   // 그사이 다른 화면으로 갔다
    box.innerHTML = "";
    const none = (msg) => card(section(box, null), { title: (SUBS.business.find(([k]) => k === sub) || [, ""])[1], data: [], series: [{ key: "x" }], empty: msg });
    if (!b || !Object.keys(b.src || {}).length) {
      if (sub !== "raw") none("사업보고서 내용이 아직 수집되지 않았습니다.\n새벽 배치가 시가총액 큰 종목부터 채웁니다.");
      if (sub === "util") contractCards(section(box, "공급계약"), co);     // 공급계약은 사업보고서와 따로 모은다
      return;
    }
    const per = (p) => `${p.slice(2, 4)}.${p.slice(5, 7)}`;
    const acc = +(co.info?.acc_mt || 12) || 12;
    const capAt = Object.fromEntries(monthlyValuation(co).map((m) => [m.ym, m.cap]));

    // 부문 · 지역 · 연구개발비 — 보고서마다 '그 해 누적' 값 → 분기 / 최근 4분기 / 연간으로 바꾼다
    const toMap = (v) => (Array.isArray(v) ? Object.fromEntries(v) : v && typeof v === "object" ? { v: v.v } : { v });
    const unitSeries = (cum, annual) => {
      const P = Object.keys(cum || {}).sort();
      const C = Object.fromEntries(P.map((p) => [p, toMap(cum[p])]));
      const shift = (p, n) => { let y = +p.slice(0, 4), m = +p.slice(5, 7) - n; while (m <= 0) { m += 12; y--; } return `${y}.${String(m).padStart(2, "0")}`; };
      const k = (p) => Math.floor((((+p.slice(5, 7) - acc - 1) % 12 + 12) % 12) / 3) + 1;     // 회계연도 안의 몇 번째 분기
      const op = (a, b, c) => {                                                               // a + b − c (이름마다)
        if (!a) return null;
        const o = {};
        const kept = (m) => !m || Object.keys(m).every((n) => n in a);                    // 앞 보고서의 이름이 모두 남아 있으면, 새로 생긴 줄은 앞에서 0이었던 것(기타 등)
        const bz = kept(b) ? 0 : undefined, cz = kept(c) ? 0 : undefined;
        for (const n of Object.keys(a)) {
          const x = a[n], y = b ? b[n] ?? bz : 0, z = c ? c[n] ?? cz : 0;
          o[n] = x == null || y == null || z == null ? null : x + (y || 0) - (z || 0);
        }
        return o;
      };
      const out = [];
      if (state.unit === "Y") {
        const Y = { ...(annual || {}) };
        for (const p of P) if (k(p) === 4) Y[p.slice(0, 4)] = C[p];
        const ys = Object.keys(Y).sort(), y1 = +ys[ys.length - 1];
        for (let y = +ys[0]; y < y1; y++) if (!Y[y]) { Y[y] = {}; ys.push(String(y)); }      // 안 읽은 해는 빈 칸
        for (const y of ys.sort()) out.push({ label: y, ym: `${y}${String(acc).padStart(2, "0")}`, v: Y[y] });
        const cut = out.slice(-state.span);
        while (cut.length && !Object.keys(cut[0].v).length) cut.shift();
        return cut;
      }
      for (const p of P) {
        const q = k(p);
        let v;
        if (state.unit === "Q") v = q === 1 ? C[p] : C[shift(p, 3)] ? op(C[p], null, C[shift(p, 3)]) : null;
        else v = q === 4 ? C[p] : C[shift(p, 3 * q)] && C[shift(p, 12)] ? op(C[p], C[shift(p, 3 * q)], C[shift(p, 12)]) : null;
        if (v) out.push({ label: per(p), ym: p.replace(".", ""), v });
      }
      // 4분기 누적의 결산월 값 = 연간 값 — 사업보고서는 3개년을 주므로, 보고서를 안 받은 해도 채운다
      if (state.unit === "TTM") for (const y of Object.keys(annual || {})) {
        const ym = `${y}${String(acc).padStart(2, "0")}`;
        if (!out.some((r) => r.ym === ym)) out.push({ label: `${y.slice(2)}.${String(acc).padStart(2, "0")}`, ym, v: annual[y] });
      }
      out.sort((a, c) => a.ym.localeCompare(c.ym));
      // 4분기 누적인데 빠진 분기가 있으면(옛 해는 사업보고서 연간 값만 있다) 결산월마다 한 점 + 가장 최근 값으로 찍는다.
      // 빈 칸이 듬성듬성 박히지 않고 점 사이가 1년으로 고르다(마지막 한 칸만 더 짧을 수 있다).
      const ye = String(acc).padStart(2, "0");
      const holes = out.some((r, i) => i && addMonths(out[i - 1].ym, 3) < r.ym);
      const yearly = state.unit === "TTM" && holes;
      const step = yearly ? 12 : 3;
      let src = out;
      if (yearly) {
        src = out.filter((r) => r.ym.slice(4) === ye);
        const last = out[out.length - 1];
        if (last && last.ym.slice(4) !== ye) src.push(last);
      }
      // 그래도 빠진 칸은 빈 칸으로 둔다 — 안 그러면 22.12 다음에 바로 25.12가 붙어 시간 축이 거짓말을 한다
      const full = [];
      for (const r of src) {
        if (full.length) for (let nx = addMonths(full[full.length - 1].ym, step); nx < r.ym && (!yearly || nx.slice(4) === ye); nx = addMonths(nx, step))
          full.push({ label: `${nx.slice(2, 4)}.${nx.slice(4)}`, ym: nx, v: {} });
        full.push(r);
      }
      const res = yearly ? full.slice(-(state.span + 1)) : full.slice(-state.span * 4);
      res.yearly = yearly;
      return res;
    };
    const annualSeg = () => {                       // 사업보고서의 다년 값 {연도: {부문: 값}} — 최신 보고서가 이긴다
      const A = {};
      for (const ry of Object.keys(b.seg || {}).sort()) for (const [n, ys] of b.seg[ry]) for (const [y, v] of Object.entries(ys)) (A[y] ||= {})[n] = v;
      return A;
    };
    const uName = (list) => (list?.yearly ? "최근 4분기 누적 · 빈 분기가 있어 결산월마다(+최근)" : unitName());
    const stackCards = (g, title, src, list, total) => {
      if (!list.length) return;
      const last = list[list.length - 1].v;
      const names = Object.keys(last).filter((n) => n !== "합계").sort((a, c) => Math.abs(last[c] || 0) - Math.abs(last[a] || 0));
      const main = names.slice(0, 7), rest = names.slice(7);
      const d = list.map((r) => {
        const o = { label: r.label, ym: r.ym };
        for (const n of main) o[n] = r.v[n] ?? null;
        if (rest.length) o.__etc = rest.reduce((a, n) => a + (r.v[n] || 0), 0);
        const parts = Object.entries(r.v).filter(([n]) => n !== "합계").map(([, x]) => x || 0);
        o.__sum = r.v["합계"] ?? (parts.length ? parts.reduce((a, x) => a + x, 0) : null);
        o.__cap = capAt[r.ym] ?? null;
        return o;
      });
      const keys = [...main, ...(rest.length ? ["__etc"] : [])];
      const ser = keys.map((n) => ({ name: n === "__etc" ? "그 외" : n, key: n, stack: "s" }));
      const lastRow = [...d].reverse().find((r) => keys.some((n) => r[n] != null));
      if (lastRow && keys.length > 1) pieCard(g, `${title} 매출 비중 (${lastRow.label})`, `가장 최근 기간 · 음수(연결조정 등)는 뺐다`,
        keys.map((n) => [n === "__etc" ? "그 외" : n, lastRow[n]]).filter(([, v]) => v > 0));
      card(g, { title: `${title} 매출`, sub: `${uName(list)} · 억원 · ${src}`, data: d, series: ser, wide: true, gaps: true });
      const sh = d.map((r) => {
        const tot = keys.reduce((a, n) => a + Math.max(0, r[n] || 0), 0);
        return Object.fromEntries([["label", r.label], ...keys.map((n) => [n, tot > 0 && r[n] != null ? (Math.max(0, r[n]) / tot) * 100 : null])]);
      });
      if (keys.length > 1) card(g, { title: `${title} 매출 비중`, sub: `${uName(list)} · %`, data: sh, fmt: fmt.pct, max: 100, gaps: true, series: ser.map((s) => ({ ...s })) });
      if (total) card(g, { title: `${title} 매출 합계 vs 시가총액`, sub: `${uName(list)} · 억원 · 시가총액은 기간 말 월말 종가 × 현재 주식수`, data: d, gaps: true, series: [
        { name: "매출 합계", key: "__sum" }, { name: "시가총액", key: "__cap", type: "line", right: true, color: css("--text") }] });
    };

    if (sub === "segment") {
    const g = section(box, null);
    stackCards(g, "사업부문별", "사업보고서 '매출 및 수주상황' · 부문 간 내부거래 포함", unitSeries(b.sq, annualSeg()), true);
    if (!Object.keys(b.sq || {}).length && !Object.keys(b.seg || {}).length) card(g, { title: "사업부문별 매출", data: [], series: [{ key: "x" }], empty: "보고서에서 부문별 매출 표를 찾지 못했습니다." });
    // 부문별 영업이익 — 재무제표 주석의 영업부문 표 [[부문, 매출, 영업이익]] (보고서마다 그 해 누적)
    const oq = b.oq || {}, oneSeg = !!(b.one || {})[Object.values(b.src || {}).sort().pop()];
    const pick = (i) => Object.fromEntries(Object.entries(oq).map(([p, r]) => [p, r.map((x) => [x[0], x[i]])]));
    const ops = unitSeries(pick(2), null), sls = unitSeries(pick(1), null);
    const srcOp = "재무제표 주석 '영업부문' · 매출은 같은 표(부문 간 거래 포함)";
    if (!ops.some((r) => Object.keys(r.v).length)) {
      card(g, { title: "사업부문별 영업이익", data: [], series: [{ key: "x" }], empty: oneSeg
        ? "회사가 '단일부문'으로 공시해 부문별 영업이익이 없습니다.\n사업부문별로는 매출만 나눠 적는 회사입니다."
        : Object.keys(b.src || {}).length && (b.ver || 0) >= 3
        ? "보고서 주석에서 부문별 영업이익 표를 찾지 못했습니다(단일 부문이거나 표 꼴이 다른 회사)."
        : "부문별 영업이익은 사업보고서를 다시 읽는 중입니다(새벽 배치가 시가총액 큰 종목부터)." });
    } else {
      // 최신 부문을 앞에, 조직 개편으로 사라진 옛 부문을 뒤에 — 최신 이름만 그리면 옛 분기의 비중이 부풀려진다
      const last = [...ops].reverse().find((r) => Object.keys(r.v).length).v;
      const peak = {};
      for (const r of ops) for (const [n, v] of Object.entries(r.v)) if (v != null) peak[n] = Math.max(peak[n] || 0, Math.abs(v));
      const names = [...Object.keys(last).sort((a, c) => Math.abs(last[c] || 0) - Math.abs(last[a] || 0)),
        ...Object.keys(peak).filter((n) => !(n in last)).sort((a, c) => peak[c] - peak[a])].slice(0, 8);
      const ser = names.map((n) => ({ name: n, key: n }));
      const d = ops.map((r) => ({ label: r.label, ym: r.ym, ...Object.fromEntries(names.map((n) => [n, r.v[n] ?? null])) }));
      const lastRow = [...d].reverse().find((r) => names.some((n) => r[n] != null));
      if (lastRow) pieCard(g, `사업부문별 영업이익 비중 (${lastRow.label})`, "가장 최근 기간 · 적자 부문은 뺐다",
        names.map((n) => [n, lastRow[n]]).filter(([, v]) => v > 0));
      card(g, { title: "사업부문별 영업이익", sub: `${uName(ops)} · 억원 · ${srcOp}${Object.keys(peak).length > 8 ? " · 부문이 많아 8개만" : ""}`, data: d, gaps: true, series: ser.map((x) => ({ ...x, stack: "s" })) });
      const sh = d.map((r) => {
        const tot = names.reduce((a, n) => a + Math.max(0, r[n] || 0), 0);
        return { label: r.label, ...Object.fromEntries(names.map((n) => [n, tot > 0 && r[n] != null ? (Math.max(0, r[n]) / tot) * 100 : null])) };
      });
      card(g, { title: "사업부문별 영업이익 비중", sub: `${uName(ops)} · % · 흑자 부문끼리`, data: sh, fmt: fmt.pct, max: 100, gaps: true, series: ser.map((x) => ({ ...x, stack: "s" })) });
      const mg = ops.map((r, i) => {
        const sv = sls.find((x) => x.ym === r.ym)?.v || {};
        return { label: r.label, ...Object.fromEntries(names.map((n) => [n, r.v[n] != null && sv[n] > 0 ? (r.v[n] / sv[n]) * 100 : null])) };
      });
      card(g, { title: "사업부문별 영업이익률", sub: `${uName(ops)} · % · 부문 영업이익 / 부문 매출`, data: mg, fmt: fmt.pct, gaps: true, series: ser.map((x) => ({ ...x, type: "line" })) });
    }

    }
    if (sub === "region") {
    const g2 = section(box, null);
    const gq = state.unit === "Y" ? b.gq : Object.fromEntries(recentRun(Object.keys(b.gq || {}).sort()).map((p) => [p, b.gq[p]]));
    const reg = unitSeries(gq, null);
    if (reg.length) stackCards(g2, "지역별", "재무제표 주석의 지역별 정보", reg, true);
    else card(g2, { title: "지역별 매출", data: [], series: [{ key: "x" }], empty: "보고서 주석에서 지역별 매출 표를 찾지 못했습니다(지역 구분을 공시하지 않는 회사도 많다)." });

    }

    // 수주잔고 · 가동률
    const blAll = pickReports(b.bl, acc), utAll = pickReports(b.ut, acc);
    const bl = blAll.filter(([, x]) => x), ut = utAll.filter(([, x]) => x);
    const when = state.unit === "Y" ? "연말(사업보고서)+최근" : "보고서마다";
    if (sub === "util" && !bl.length && !ut.length) none("보고서에서 수주잔고·가동률 표를 찾지 못했습니다(수주산업·제조업이 아니면 대개 없다).");
    if (sub === "util" && (bl.length || ut.length)) {
      const g3 = section(box, null);
      if (bl.length) {
        card(g3, { title: "수주잔고", sub: `${when} · 정기보고서 '수주상황' 표의 기말 잔고 합계 · 억원`, data: blAll.map(([p, x, label]) => ({ label, v: x?.total ?? null, cap: capAt[p.replace(".", "")] ?? null })), gaps: true,
          series: [{ name: "수주잔고", key: "v" }, { name: "시가총액", key: "cap", type: "line", right: true, color: css("--text") }] });
        const [lp, lx] = bl[bl.length - 1];
        if (lx.items?.length) {
          const el = document.createElement("div");
          el.className = "card";
          el.innerHTML = `<h3>수주잔고 내역</h3><div class="sub">${per(lp)} 보고서 · 단위 ${esc(lx.unit || "")} → 억원</div>
            <div class="tbl-wrap"><table class="data"><tbody>${lx.items.map(([n, v]) => `<tr><td>${esc(n)}</td><td>${fmt.eok(v)}</td></tr>`).join("")}
            <tr><td><b>합계</b></td><td><b>${fmt.eok(lx.total)}</b></td></tr></tbody></table></div>`;
          g3.appendChild(el);
        }
      }
      const segBl = bl.filter(([, x]) => x.items?.length >= 2);
      if (segBl.length) {                        // 부문(품목)별 수주잔고 — 마지막 보고서의 큰 6개, 나머지는 기타
        const names = segBl[segBl.length - 1][1].items.slice().sort((a, c) => c[1] - a[1]).map((r) => r[0]);
        const top = names.slice(0, 6);
        const d = segBl.map(([, x, label]) => {
          const o = { label };
          let rest = 0;
          for (const [n, v] of x.items) { const i = top.indexOf(n); if (i >= 0) o["b" + i] = v; else rest += v || 0; }
          o.etc = rest || null;
          return o;
        });
        card(g3, { title: "부문별 수주잔고 추이", sub: `${when} · 정기보고서 '수주상황' 표의 품목·부문별 기말 잔고 · 억원 · 이름이 보고서마다 바뀌면 끊겨 보인다`, data: d,
          series: [...top.map((n, i) => ({ name: n, key: "b" + i, stack: "b" })), ...(names.length > 6 ? [{ name: "기타", key: "etc", stack: "b" }] : [])] });
        const [lp2, lx2] = segBl[segBl.length - 1];
        pieCard(g3, `부문별 수주잔고 비중 (${per(lp2)})`, "억원 · 마지막 보고서", lx2.items.filter(([, v]) => v > 0));
      }
    }
    if (sub === "util") contractCards(section(box, sub === "util" && (bl.length || ut.length) ? "공급계약" : null), co);
    if (sub === "util" && (bl.length || ut.length)) {
      const g3 = box.querySelector(".grid");
      if (ut.length) {
        const lastRows = ut[ut.length - 1][1].rows || [];
        const labs = lastRows.map((r) => r[0]).slice(0, 8);
        const d = utAll.map(([, x, label]) => Object.fromEntries([["label", label], ...labs.map((l, i) => ["u" + i, (x?.rows || []).find((r) => r[0] === l)?.[1] ?? null]),
          ["tot", x?.total ?? null]]));
        const ser = labs.map((l, i) => ({ name: l === "-" ? "전체" : l, key: "u" + i, type: "line" }));
        if (!labs.length) ser.push({ name: "평균", key: "tot", type: "line" });
        card(g3, { title: "부문별 가동률", sub: `${when} · 정기보고서 '생산설비' 표 · % · 대개 그 해 누적 · 세로축은 값 범위에 맞춤`, data: d, gaps: true, fmt: fmt.pct, scale: true, series: ser });
      }
    }

    // 연구개발비
    const rdY = Object.fromEntries(Object.entries(b.rdy || {}).map(([y, v]) => [y, { v }]));
    const rd = unitSeries(b.rq, rdY);
    if (sub === "rnd" && !rd.length) none("보고서에서 연구개발비를 찾지 못했습니다.");
    if (sub === "rnd" && rd.length) {
      const g4 = section(box, null);
      const rev = Object.fromEntries(series(co, state.unit, 50).map((r) => [state.unit === "Y" ? `${r.y}${String(acc).padStart(2, "0")}` : r.key, r.revenue]));
      const ratio = Object.fromEntries(Object.entries(b.rq || {}).map(([p, x]) => [p.replace(".", ""), x.r]));
      const d = rd.map((r) => ({ label: r.label, v: r.v.v, r: rev[r.ym] > 0 && r.v.v != null ? (r.v.v / rev[r.ym]) * 100 : state.unit !== "Q" ? ratio[r.ym] ?? null : null }));
      card(g4, { title: "연구개발비 · 매출액 대비", sub: `${uName(rd)} · 억원 · 사업보고서 '연구개발활동'`, data: d, gaps: true, series: [
        { name: "연구개발비", key: "v" }, { name: "매출액 대비", key: "r", type: "line", right: true, fmt: fmt.pct }] });
    }

    // 자회사
    const subs = b.subs?.r || [];
    if (sub === "subs" && !subs.length) none("타법인 출자 현황이 아직 없습니다(최근 사업보고서를 읽은 뒤 채운다).");
    if (sub === "subs" && subs.length) {
      const g5 = section(box, null);
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>타법인 출자 현황</h3><div class="sub">${esc(b.subs.y)} 사업보고서 · 장부가 큰 순 · 억원 (총자산·순이익은 피출자 법인의 최근 사업연도)</div>
        <div class="tbl-wrap"><table class="data"><thead><tr><th>법인명</th><th>지분율</th><th>장부가</th><th>출자 목적</th><th>총자산</th><th>순이익</th></tr></thead>
        <tbody>${subs.map(([n, r, bv, pur, ta, np]) => `<tr><td>${esc(n)}</td><td>${fmt.pct(r, 1)}</td><td>${fmt.eok(bv)}</td><td>${esc(pur || "")}</td><td>${fmt.eok(ta)}</td>
          <td class="${np > 0 ? "up" : np < 0 ? "down" : ""}">${fmt.eok(np)}</td></tr>`).join("")}</tbody></table></div>`;
      g5.appendChild(el);
    }

    // 최근 보고서의 관련 표 원본
    if (sub === "raw" && b.ov?.t) {
      const el = document.createElement("div");
      el.className = "card wide";
      el.innerHTML = `<h3>사업의 개요</h3><div class="sub">${per(b.ov.p)} 보고서 '사업의 내용 › 사업의 개요' 본문(표 제외, 앞부분)</div>
        ${b.ov.t.split("\n").map((t) => `<p class="desc">${esc(t)}</p>`).join("")}`;
      section(box, null).appendChild(el);
    }
    if (sub === "raw" && b.T?.t?.length) {
      const g6 = section(box, null);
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
      g6.appendChild(el);
    }
  }

  /** 수출실적 — 관세청 품목별 수출(국가 전체). co.X = {m:[YYYYMM], fx:[원/달러], it:[[품목, 테마, 백만달러[], 톤[], [HS코드…]]]} (HS코드는 v1.29부터 — 옛 사본엔 없다) */
  /** 공급계약 — 단일판매ㆍ공급계약체결 공시 원문에서 뽑은 금액·상대·기간 (dart_own) */
  function contractCards(g, co) {
    later(g, codeJson("own", "D", co.code), (s, o) => {
      const ct = (o?.ct || []).slice().reverse();
      const none = o ? "최근 3년 단일판매ㆍ공급계약 공시가 없습니다." : "공급계약 공시를 모으는 중입니다(새벽 배치가 시가총액 큰 종목부터 채운다).";
      // 정정 공시는 먼저 낸 같은 계약(같은 상대 + 같은 이름이나 시작일)을 대신한다 — 그대로 더하면 두 번 센다
      const flat = (x) => String(x || "").replace(/\s/g, "");
      const cs = [];
      for (const r of (o?.ct || []).slice().sort((a, b) => (d8(a[0]) < d8(b[0]) ? -1 : 1))) {
        if (r[8]) {
          let k = cs.length - 1;
          while (k >= 0 && !(flat(cs[k][3]) === flat(r[3]) && (flat(cs[k][2]) === flat(r[2]) || (cs[k][6] && cs[k][6] === r[6])))) k--;
          if (k >= 0) cs.splice(k, 1);
        }
        if (r[4] > 0) cs.push(r);
      }
      const qOf = (t) => `${t.slice(0, 4)}${String(Math.ceil(+t.slice(4, 6) / 3) * 3).padStart(2, "0")}`;
      const qRun = (a, b) => { const x = []; for (let q = a; q <= b && x.length < 60; q = addMonths(q, 3)) x.push(q); return x; };
      const qLab = (q) => `${q.slice(2, 4)}.${q.slice(4)}`;
      const nowQ = qOf(new Date().toISOString().slice(0, 10).replace(/-/g, ""));
      const byQ = {};
      for (const r of cs) { const q = (byQ[qOf(d8(r[0]))] ||= { v: 0, n: 0 }); q.v += r[4]; q.n++; }
      const q0 = Object.keys(byQ).sort()[0];
      card(s, { title: "공급계약 금액 · 건수", sub: "공시일 분기 · 억원 · 단일판매ㆍ공급계약체결 공시(정정된 계약은 마지막 공시만)", empty: none,
        data: q0 ? qRun(q0, nowQ).map((q) => ({ label: qLab(q), v: byQ[q]?.v || 0, n: byQ[q]?.n || 0 })) : [],
        series: [{ name: "계약금액", key: "v" }, { name: "건수", key: "n", type: "line", right: true, int: true, fmt: (v) => (v == null ? "-" : `${fmt.n(v)}건`) }] });
      if (cs.length) {
        const who = {};
        for (const r of cs) { const n = String(r[3] || "").trim() || "미공개"; who[n] = (who[n] || 0) + r[4]; }
        const top = Object.entries(who).sort((a, b) => b[1] - a[1]);
        pieCard(s, "계약상대별 금액 비중", `최근 공급계약 공시 ${cs.length}건 · 억원`, [...top.slice(0, 6), ...(top.length > 6 ? [["그 외", top.slice(6).reduce((a, r) => a + r[1], 0)]] : [])].map(([n, v]) => [n.length > 16 ? `${n.slice(0, 15)}…` : n, v]));
        card(s, { title: "계약별 금액 · 매출액 대비", sub: "공시일순 최근 12건 · 억원 · 매출액 대비는 회사가 공시한 최근 사업연도 매출 기준",
          data: cs.slice(-12).map((r) => ({ label: ymd(r[0]).slice(2), v: r[4], p: r[5] })),
          series: [{ name: "계약금액", key: "v" }, { name: "매출액 대비", key: "p", type: "line", right: true, fmt: (v) => fmt.pct(v) }] });
        // 계약 기간에 고르게 나눈 분기별 금액 — 지난 분기와 앞으로 남은 분기
        const dt = (t) => Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8)) / 864e5;
        const spr = {};
        let used = 0;
        for (const r of cs) {
          const a = d8(r[6]), b = d8(r[7]);
          if (a.length !== 8 || b.length !== 8 || b <= a) continue;
          used++;
          const A = dt(a), B = dt(b) + 1;
          for (const q of qRun(qOf(a), qOf(b))) {
            const s0 = dt(`${addMonths(q, -2)}01`), e0 = dt(`${addMonths(q, 1)}01`);
            spr[q] = (spr[q] || 0) + (r[4] * Math.max(0, Math.min(B, e0) - Math.max(A, s0))) / (B - A);
          }
        }
        const qs = Object.keys(spr).sort();
        if (qs.length > 1) card(s, { title: "공급계약 기간별 배분(어림)", sub: `계약금액을 계약 기간에 고르게 나눈 분기별 금액 · 억원 · 기간이 적힌 ${used}건 · 실제 매출 인식과 다를 수 있다`,
          data: qRun(qs[0], qs[qs.length - 1]).map((q) => ({ label: qLab(q), a: q <= nowQ ? spr[q] || 0 : null, b: q > nowQ ? spr[q] || 0 : null })),
          series: [{ name: "지난 분기·이번 분기", key: "a", stack: "x", color: css("--s1") }, { name: "앞으로", key: "b", stack: "x", color: css("--s1"), hatch: true }] });
      }
      const box = document.createElement("div");
      box.className = "card wide";
      box.innerHTML = `<h3>공급계약 공시</h3><div class="sub">최근 ${ct.length}건 · 매출액 대비는 회사가 공시한 최근 사업연도 매출 기준</div>${ct.length ? `<div class="tbl-wrap"><table class="data"><thead><tr>
        <th>공시일</th><th>계약명</th><th>상대</th><th>계약금액</th><th>매출액 대비</th><th>기간</th></tr></thead><tbody>${ct.map(([dt, rno, nm, party, amt, ratio, b, e, fix]) => `<tr>
        <td><a href="https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${esc(rno)}" target="_blank" rel="noopener">${esc(ymd(dt))}</a>${fix ? ' <span class="tag">정정</span>' : ""}</td>
        <td class="l">${esc(nm)}</td><td class="l">${esc(party)}</td><td>${fmt.eok(amt)}</td><td>${fmt.pct(ratio, 2)}</td><td>${b ? esc(ymd(b)) : ""}${e ? " ~ " + esc(ymd(e)) : ""}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty">${none}</div>`}`;
      s.appendChild(box);
      addCopy(box);
    });
  }

  function exportCards(box, co) {
    const X = co.X;
    if (!X?.it?.length) return;
    const g = section(box, "수출 실적");
    const capAt = Object.fromEntries(monthlyValuation(co).map((m) => [m.ym, m.cap]));
    const M = X.m, at = Object.fromEntries(M.map((m, i) => [m, i]));
    const usd = (v) => (v == null || isNaN(v) ? "-" : `$${fmt.n(v, v < 10 ? 2 : v < 100 ? 1 : 0)}`);
    const won = (it, i) => (X.fx[i] ? (it[2][i] * X.fx[i]) / 100 : null);          // 백만달러 × 원/달러 → 억원
    const prev = (m, n) => { let y = +m.slice(0, 4), k = +m.slice(4) - n; while (k <= 0) { k += 12; y--; } return `${y}${String(k).padStart(2, "0")}`; };
    const back = (e, n) => { const o = []; for (let j = n - 1; j >= 0; j--) { const i = at[prev(e, j)]; if (i == null) return null; o.push(i); } return o; };
    const periods = [];
    for (const m of M) {
      const mo = +m.slice(4);
      if (state.unit === "Y" ? mo !== 12 : mo % 3) continue;
      const idx = back(m, state.unit === "Q" ? 3 : 12);
      if (idx) periods.push({ label: state.unit === "Y" ? m.slice(0, 4) : `${m.slice(2, 4)}.${m.slice(4)}`, ym: m, idx });
    }
    const span = periods.slice(state.unit === "Y" ? -state.span : -state.span * 4);
    const src = "관세청 품목별 수출입실적 · 국가 전체 해당 품목(HS) 수출 — 이 회사만의 실적이 아니다";
    const ser = X.it.map((it, i) => ({ name: it[0], key: "i" + i, stack: "s" }));
    const d = span.map((p) => {
      const o = { label: p.label };
      let tot = 0, ok = true;
      X.it.forEach((it, k) => {
        const v = p.idx.reduce((a, i) => (a == null || won(it, i) == null ? null : a + won(it, i)), 0);
        o["i" + k] = v;
        if (v == null) ok = false; else tot += v;
      });
      o.sum = ok ? tot : null;
      o.cap = capAt[p.ym] ?? null;
      return o;
    });
    const note = "관련 종목 연결은 품목 카탈로그 기준 · 원화는 월평균 원/달러로 환산";
    card(g, { title: "관련 품목 수출금액", sub: `${unitName()} · 억원 · ${src}`, data: d, series: ser, wide: true, note });
    card(g, { title: "수출금액 합계 vs 시가총액", sub: `${unitName()} · 억원 · 시가총액은 기간 말 월말 종가 × 현재 주식수`, data: d, series: [
      { name: "수출금액 합계", key: "sum" }, { name: "시가총액", key: "cap", type: "line", right: true, color: css("--text") }] });
    // 품목 ↔ HS코드 표 — 여러 코드를 합친 품목은 모두 적는다
    const hsf = (h) => (/^\d{10}$/.test(h) ? `${h.slice(0, 4)}.${h.slice(4, 6)}-${h.slice(6)}` : h);
    const hsOf = (it) => (it[4] || []).map(hsf);
    if (X.it.some((it) => it[4]?.length)) {
      const lm = M[M.length - 1], a = back(lm, 12), b0 = back(prev(lm, 12), 12);
      const S1 = (it, idx, j) => (idx ? idx.reduce((u, i) => u + (it[j][i] || 0), 0) : null);
      const hb = document.createElement("div");
      hb.className = "card wide";
      hb.innerHTML = `<h3>관련 품목과 HS코드</h3><div class="sub">최근 12개월(~${esc(lm.slice(0, 4))}.${esc(lm.slice(4))}) 국가 전체 수출 · 코드가 여럿인 품목은 모두 더한 값 · 전년 대비는 달러 기준</div>
        <div class="tbl-wrap"><table class="data"><thead><tr><th>품목</th><th>HS코드</th><th>분류</th><th>수출금액</th><th>전년 대비</th><th>수출단가</th></tr></thead><tbody>${X.it.map((it) => {
          const u = S1(it, a, 2), p = S1(it, b0, 2), k = S1(it, a, 3);
          const w = a && a.every((i) => won(it, i) != null) ? a.reduce((t, i) => t + won(it, i), 0) : null;
          const g1 = u != null && p > 0 ? (u / p - 1) * 100 : null;
          return `<tr><td>${esc(it[0])}</td><td class="l">${hsOf(it).map(esc).join("<br>") || "-"}</td><td class="l">${esc(it[1])}</td><td>${fmt.eok(w)}</td><td class="${g1 > 0 ? "up" : g1 < 0 ? "down" : ""}">${fmt.pct(g1)}</td><td>${k > 0 ? usd((u * 1000) / k) + "/kg" : "-"}</td></tr>`;
        }).join("")}</tbody></table></div>`;
      g.appendChild(hb);
      addCopy(hb);
    }
    const last24 = M.slice(-24).map((m) => {
      const i = at[m], o = { label: `${m.slice(2, 4)}.${m.slice(4)}` };
      X.it.forEach((it, k) => { o["i" + k] = won(it, i); });
      return o;
    });
    card(g, { title: "월별 수출금액 (최근 24개월)", sub: "월 · 억원 · 관세청 확정치(1~2개월 늦게 나온다)", data: last24, series: ser });
    const wt = span.map((p) => {
      const o = { label: p.label };
      X.it.forEach((it, k) => { o["i" + k] = p.idx.reduce((a, i) => a + (it[3][i] || 0), 0) || null; });
      return o;
    });
    card(g, { title: "관련 품목 수출중량", sub: `${unitName()} · 톤`, data: wt, fmt: (v) => (v == null ? "-" : `${fmt.n(v)}톤`), series: ser });
    const yoy = M.slice(-36).map((m) => {                // 최근 12개월 합의 전년 대비 — 금액·중량·단가
      const a = back(m, 12), b0 = back(prev(m, 12), 12);
      if (!a || !b0) return null;
      const S = (idx, j) => X.it.reduce((t, it) => t + idx.reduce((u, i) => u + (it[j][i] || 0), 0), 0);
      const ua = S(a, 2), ub = S(b0, 2), ka = S(a, 3), kb = S(b0, 3);
      const g2 = (x, y) => (y > 0 ? (x / y - 1) * 100 : null);
      return { label: `${m.slice(2, 4)}.${m.slice(4)}`, u: g2(ua, ub), k: g2(ka, kb), p: kb > 0 && ka > 0 ? g2(ua / ka, ub / kb) : null };
    }).filter(Boolean);
    card(g, { title: "수출 전년 대비 증감률", sub: "월 · 최근 12개월 합계 기준 · 달러 금액 · 중량 · 단가(금액 ÷ 중량)", data: yoy, fmt: fmt.pct, series: [
      { name: "금액", key: "u", type: "line" }, { name: "중량", key: "k", type: "line" }, { name: "단가", key: "p", type: "line" }] });
    // 주가와 견주기 — 좌우 축, 지수(첫 값 = 100), 증감률
    const closeAt = Object.fromEntries((co.P || []).map((r) => [r[0], r[1]]));
    card(g, { title: "수출금액 vs 주가", sub: `${unitName()} · 수출금액 합계 억원 · 주가는 기간 말 월말 종가(원)`, data: d.map((r, i) => ({ ...r, c: closeAt[span[i].ym] ?? null })), series: [
      { name: "수출금액 합계", key: "sum" }, { name: "주가", key: "c", type: "line", right: true, fmt: fmt.won, color: css("--text") }] });
    const tot = (idx, j) => X.it.reduce((t, it) => t + idx.reduce((u, i) => u + (it[j][i] || 0), 0), 0);
    const raw = span.map((p) => { const u = tot(p.idx, 2), k = tot(p.idx, 3); return { label: p.label, u, k, p: k > 0 ? u / k : null, c: closeAt[p.ym] ?? null }; });
    const base = Object.fromEntries(["u", "k", "p", "c"].map((key) => [key, raw.find((r) => r[key] > 0)?.[key]]));
    const ix = raw.map((r) => ({ label: r.label, ...Object.fromEntries(["u", "k", "p", "c"].map((key) => [key, base[key] && r[key] > 0 ? (r[key] / base[key]) * 100 : null])) }));
    card(g, { title: "수출 금액 · 중량 · 단가 vs 주가", sub: `${unitName()} · 보이는 기간 첫 값 = 100 · 달러 기준 · 주가는 기간 말 월말 종가`, data: ix, fmt: (v) => fmt.n(v), series: [
      { name: "수출금액", key: "u", type: "line" }, { name: "수출중량", key: "k", type: "line" }, { name: "수출단가", key: "p", type: "line" },
      { name: "주가", key: "c", type: "line", color: css("--text") }] });
    const yoyP = yoy.map((r) => {
      const ym = `20${r.label.slice(0, 2)}${r.label.slice(3)}`, a = closeAt[ym], b = closeAt[prev(ym, 12)];
      return { ...r, c: a && b ? (a / b - 1) * 100 : null };
    });
    card(g, { title: "수출 증감률 vs 주가 증감률", sub: "월 · 전년 대비 % · 수출은 최근 12개월 합계(달러), 주가는 월말 종가", data: yoyP, fmt: fmt.pct, series: [
      { name: "수출금액", key: "u", type: "line" }, { name: "수출단가", key: "p", type: "line" }, { name: "주가", key: "c", type: "line", color: css("--text") }] });
    X.it.slice(0, 6).forEach((it) => {
      const pd = span.map((p) => {
        const u = p.idx.reduce((a, i) => a + it[2][i], 0), t = p.idx.reduce((a, i) => a + it[3][i], 0);
        return { label: p.label, v: t > 0 ? (u * 1000) / t : null };
      });
      card(g, { title: `${it[0]} 수출단가`, sub: `${unitName()} · 달러/kg (수출금액 ÷ 중량) · ${it[1]}${it[4]?.length ? ` · HS ${hsOf(it).join(", ")}` : ""}`, data: pd, fmt: usd, scale: true, series: [{ name: "수출단가", key: "v", type: "line" }] });
    });
  }

  /** 임원 보수 — DART '이사·감사 전체 보수지급금액'(사업보고서) */
  function execPay(g, co) {
    const sal = Object.fromEntries((co.E || []).map((r) => [r[0], r[3]]));
    const d = rows(co.OY).map((r) => ({ label: String(r.y), tot: r.exec_total != null ? r.exec_total / 1e8 : null,
      avg: r.exec_avg != null ? r.exec_avg / 1e4 : null, emp: sal[r.y] ?? null })).map((r) => ({ ...r, mul: r.avg && r.emp ? r.avg / r.emp : null })).slice(-state.span);
    const none = "임원 보수 현황을 모으는 중입니다(새벽 배치가 최신 해부터 채운다).";
    const man = (v) => (v == null ? "-" : `${fmt.n(v)}만원`);
    card(g, { title: "임원 보수 총액", sub: "연간 · 억원 · 이사·감사 전체(사외이사·감사위원 포함)", data: d, series: [{ name: "보수 총액", key: "tot" }], empty: none });
    card(g, { title: "임원 평균 보수 vs 직원 평균 급여", sub: "연간 · 만원 · 이사·감사 1인 평균", data: d, fmt: man, auto: true, series: [
      { name: "임원 1인 평균", key: "avg" }, { name: "직원 평균", key: "emp" }], empty: none });
  }

  /** 임직원 — 연도: DART 직원 현황(사업보고서) / 분기·4분기누적: 정기보고서 원문의 직원 표(biz 탭 em) */
  async function empView(view, co) {
    const g = section(view, null);
    if (state.unit === "Y") return empCards(g, co);
    g.innerHTML = `<div class="loading">정기보고서의 직원 현황을 불러오는 중…</div>`;
    let b = null;
    try { b = await bizOf(co.code); } catch (e) { if (e instanceof AuthError) return logout(e.message, e.noAccess); }
    if (!g.isConnected) return;                       // 그사이 다른 화면으로 갔다
    g.innerHTML = "";
    const em = b?.em || {}, ps = recentRun(Object.keys(em).sort());
    if (ps.length < 2) {
      const n = document.createElement("div");
      n.className = "card wide";
      n.innerHTML = `<div class="sub">${(b?.ver || 0) >= 8 ? "정기보고서에서 분기별 직원 표를 찾지 못해 연간 값을 보여 줍니다." : "분기별 직원 수는 정기보고서를 다시 읽는 중입니다(새벽 배치가 시가총액 큰 종목부터). 그때까지 연간 값을 보여 줍니다."}</div>`;
      g.appendChild(n);
      return empCards(g, co);
    }
    const ttm = state.unit === "TTM", acc = +(co.info?.acc_mt || 12) || 12;
    const step = ps.filter((p, i) => i && ymDiff(ps[i - 1], p) === 3).length * 2 >= ps.length - 1 ? 3 : 6;      // 1·3분기 보고서엔 직원 표를 안 싣는 회사가 많다 → 반기마다
    const back = (p, n) => { const m = +p.slice(0, 4) * 12 + +p.slice(5, 7) - 1 - n; return `${Math.floor(m / 12)}.${String((m % 12) + 1).padStart(2, "0")}`; };
    const all = [];
    for (let p = ps[ps.length - 1]; p >= ps[0]; p = back(p, step)) all.unshift(p);
    const fin = Object.fromEntries(series(co, state.unit, 50).map((r) => [r.key, r]));
    const d = all.slice(-state.span * (12 / step)).map((p) => {
      const [n, f, pay, avg] = em[p] || [], r = fin[p.replace(".", "")] || {};
      const k = ((+p.slice(5, 7) - acc + 12) % 12) || 12;                          // 그 해 몇 달 누적인가
      const y0 = em[back(p, k)]?.[2], p0 = em[back(p, 12)]?.[2];
      const t = k === 12 ? pay : pay != null && y0 != null && p0 != null ? pay + y0 - p0 : null;      // 최근 4분기 급여 = 올해 누적 + 작년 − 작년 같은 누적
      const tot = ttm ? t : pay;
      return { label: `${p.slice(2, 4)}.${p.slice(5, 7)}`, n, m: n != null && f != null ? n - f : null, f, tot: tot ?? null,
        avg: ttm ? (t != null && n ? Math.round((t * 1e4) / n) : null) : avg ?? null,
        rpe: n && r.revenue != null ? (r.revenue * 100) / n : null, ope: n && r.op != null ? (r.op * 100) / n : null,
        totR: ttm && t != null && r.revenue > 0 ? (t / r.revenue) * 100 : null };
    });
    const ppl = (v) => (v == null ? "-" : `${fmt.n(v)}명`), man = (v) => (v == null ? "-" : `${fmt.n(v)}만원`), mw = (v) => (v == null ? "-" : `${fmt.n(v)}백만원`);
    const at = step === 3 ? "분기 말" : "반기 말(1·3분기 보고서에는 직원 표가 없다)", u = ttm ? "최근 4분기" : "분기";
    const pu = ttm ? "최근 4분기" : "그 해 1월부터 누적".replace("1월", `${(acc % 12) + 1}월`);
    card(g, { title: "직원 수", sub: `${at} · 정기보고서`, data: d, fmt: ppl, gaps: true, series: [{ name: "직원 수", key: "n" }] });
    card(g, { title: "남녀 직원 수", sub: `${at} · 명`, data: d, fmt: ppl, gaps: true, series: [{ name: "남성", key: "m", stack: "p" }, { name: "여성", key: "f", stack: "p" }] });
    card(g, { title: "직원 1인당 매출액", sub: `${u} 매출 ÷ 기말 직원 수 · 백만원`, data: d, fmt: mw, gaps: true, series: [{ name: "1인당 매출액", key: "rpe" }] });
    card(g, { title: "직원 1인당 영업이익", sub: `${u} 영업이익 ÷ 기말 직원 수 · 백만원`, data: d, fmt: mw, gaps: true, series: [{ name: "1인당 영업이익", key: "ope" }] });
    card(g, { title: "급여 총액", sub: `${pu} · 억원 · 회사가 적은 값`, data: d, gaps: true, series: [{ name: "급여 총액", key: "tot" }] });
    card(g, { title: "직원 평균 급여", sub: `${pu} · 만원${ttm ? " · 급여 총액 ÷ 기말 직원 수" : " · 회사가 적은 값"}`, data: d, fmt: man, gaps: true, series: [{ name: "평균 급여", key: "avg" }] });
    if (ttm) card(g, { title: "매출액 대비 급여 총액", sub: "최근 4분기 · %", data: d, fmt: fmt.pct, gaps: true, series: [{ name: "급여 / 매출", key: "totR", type: "line" }] });
    const ex = (co.E || []).map(([y, , , , x]) => ({ label: String(y), ex: x }));
    if (ex.length) card(g, { title: "임원 수", sub: "연말 · 사업보고서 임원 현황", data: ex, fmt: ppl, series: [{ name: "임원", key: "ex" }] });
    execPay(g, co);
  }

  function empCards(g, co) {
    const E = (co.E || []).map(([y, emp, f, sal, ex]) => ({ y, emp, f, sal, ex }));
    if (!E.length) { card(g, { title: "임직원", data: [], series: [{ key: "x" }], empty: "직원 현황(DART)이 아직 없습니다. 새벽 배치가 채웁니다." }); return execPay(g, co); }
    const rev = Object.fromEntries(yearly(co, 50).map((r) => [r.y, r.revenue]));
    const d = E.map((r) => ({ label: String(r.y), emp: r.emp, fr: r.emp && r.f != null ? (r.f / r.emp) * 100 : null, sal: r.sal,
      rpe: r.emp && rev[r.y] != null ? (rev[r.y] * 100) / r.emp : null, ex: r.ex }));
    const ppl = (v) => (v == null ? "-" : `${fmt.n(v)}명`);
    card(g, { title: "직원 수", sub: "연말 · 사업보고서", data: d, fmt: ppl, series: [{ name: "직원 수", key: "emp" }] });
    card(g, { title: "직원 평균 급여", sub: "연간 · 만원", data: d, fmt: (v) => (v == null ? "-" : `${fmt.n(v)}만원`), series: [{ name: "평균 급여", key: "sal", type: "line" }] });
    card(g, { title: "직원 1인당 매출액", sub: "연간 · 백만원", data: d, fmt: (v) => (v == null ? "-" : `${fmt.n(v)}백만원`), series: [{ name: "1인당 매출액", key: "rpe" }] });
    const op = Object.fromEntries(yearly(co, 50).map((r) => [r.y, r]));
    const d2 = E.map((r) => {
      const y = op[r.y] || {}, tot = r.emp && r.sal ? (r.emp * r.sal) / 10000 : null;   // 명 × 만원 → 억원
      return { label: String(r.y), m: r.emp != null && r.f != null ? r.emp - r.f : null, f: r.f, tot, totR: pct(tot, y.revenue),
        ope: r.emp && y.op != null ? (y.op * 100) / r.emp : null, sga: r.emp && y.sga != null ? (y.sga * 100) / r.emp : null, ex: r.ex };
    });
    const mw = (v) => (v == null ? "-" : `${fmt.n(v)}백만원`);
    card(g, { title: "남녀 직원 수", sub: "연말 · 명", data: d2, fmt: ppl, series: [{ name: "남성", key: "m", stack: "p" }, { name: "여성", key: "f", stack: "p" }] });
    card(g, { title: "급여 총액", sub: "연간 · 억원 · 직원 수 × 평균 급여(근사)", data: d2, series: [{ name: "급여 총액", key: "tot" }] });
    card(g, { title: "매출액 대비 급여 총액", sub: "연간 · %", data: d2, fmt: fmt.pct, series: [{ name: "급여 / 매출", key: "totR", type: "line" }] });
    card(g, { title: "직원 1인당 영업이익", sub: "연간 · 백만원", data: d2, fmt: mw, series: [{ name: "1인당 영업이익", key: "ope" }] });
    card(g, { title: "직원 1인당 판관비", sub: "연간 · 백만원", data: d2, fmt: mw, series: [{ name: "1인당 판관비", key: "sga" }], empty: FULL_EMPTY });
    card(g, { title: "임원 수", sub: "연말 · 사업보고서 임원 현황", data: d2, fmt: ppl, series: [{ name: "임원", key: "ex" }] });
    execPay(g, co);
  }

  async function showCompany(code, tab, sub) {
    if (tab === "sim") { tab = "valuation"; sub = "sim"; }          // 옛 주소 #/{코드}/sim
    const subs = SUBS[tab];
    if (subs && !subs.some(([k]) => k === sub)) sub = subs[0][0];
    const view = $("#view");
    disposeCharts();
    view.innerHTML = `<div class="loading">기업 데이터를 불러오는 중…</div>`;
    netDraw();
    if (CFG.API_URL !== "local") {                 // 이 탭에서 쓸 종목별 JSON을 기업 데이터와 함께 받기 시작한다(차례로 기다리지 않게)
      if (tab === "stock") { codeJson("flow_s", "C", code).catch(() => {}); codeJson("own", "D", code).catch(() => {}); }
      if (tab === "return" || (tab === "business" && sub === "util")) codeJson("own", "D", code).catch(() => {});
    }
    // 분기 전체 재무제표(현금흐름·매출원가·재고 등) — 재무를 쓰는 탭에서 분기·4분기 누적을 볼 때만
    const fq = state.unit !== "Y" && sub !== "sim" && ["summary", "finance", "fundamental", "valuation", "return"].includes(tab) ? codeJson("fin_q", "D", code).catch(() => null) : null;
    const here = location.hash;
    let co = state.cache.get(code);
    if (!co) {
      try { co = await api("company", { code }); } catch (e) { if (e instanceof AuthError) return logout(e.message, e.noAccess); view.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; return; }
      if (!co) { view.innerHTML = `<div class="loading">아직 수집되지 않은 종목입니다. 다음 새벽 배치 후 다시 확인해 주세요.</div>`; return; }
      state.cache.set(code, co);
    }
    if (fq && !co.Q0) {
      const F = await fq;
      if (location.hash !== here) return;        // 기다리는 사이 다른 화면으로 갔다
      withFq(co, F);
    }
    pushRecent(co);
    $("#updated").textContent = co.updated ? `데이터 기준 ${co.updated}` : "";
    view.innerHTML = header(co) +
      `<div class="tabs">${TABS.map(([k, t]) => `<a class="tab ${k === tab ? "on" : ""}" href="#/${code}/${k}">${t}</a>`).join("")}</div>` +
      (subs ? `<div class="subtabs">${subs.map(([k, t]) => `<a class="${k === sub ? "on" : ""}" href="#/${code}/${tab}/${k}">${t}</a>`).join("")}</div>` : "") +
      controls(sub === "sim" ? "sim" : tab);
    showOnTab();
    if (tab === "business") return business(view, co, sub);
    if (sub === "sim") {                       // 가치평가(밴드) — docs/valuation.js
      return window.STK_VAL(view, co, { fmt, esc, css, LS, echarts: EC, rows, charts: state.charts,
        viewMode: () => state.view, rerender: () => showCompany(code, tab, sub) });
    }
    for (const [title, keys] of LAYOUT[subs ? `${tab}/${sub}` : tab] || LAYOUT.summary) {
      const g = section(view, title);
      keys.forEach((k) => CARDS[k](g, co));
    }
  }

  function showHome(watchOnly) {
    disposeCharts();
    $("#updated").textContent = "";
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === (watchOnly ? "watch" : "home")));
    if (watchOnly) return showWatch();
    const list = state.universe.slice(0, 50);
    $("#view").innerHTML = `<div class="home">
      <div class="hgrid" id="hTop"><div class="loading">시장 요약을 불러오는 중…</div></div>
      <div class="hgrid2"><section class="card" id="hNews"><h3>공시 소식</h3><div class="muted small">불러오는 중…</div></section>
        <section class="card" id="hSec"><h3>업종 등락 (1일)</h3><div class="muted small">불러오는 중…</div></section></div>
      <h2>시가총액 상위</h2>
      ${list.length ? `<div class="list">${list.map(([c, n, m, cap]) =>
        `<a href="#/${c}/summary"><span class="muted">${c}</span><b>${esc(n)}</b><span class="muted">${esc(m)}</span><span style="text-align:right">${fmt.eok(cap)}</span></a>`).join("")}</div>`
        : `<p class="muted">종목 목록이 비어 있습니다. 배치를 먼저 돌려 주세요.</p>`}
    </div>`;
    homeExtras().catch(() => {});
  }

  /** 홈 위쪽 — 지수 · 시장심리 · 공시 소식(주요·전체·관심기업) · 업종 상위/하위 (인사이트 탭 데이터를 그대로 쓴다) */
  async function homeExtras() {
    const alive = () => !location.hash.split("/")[1] && $("#hTop");
    const ud = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
    const sg = (v, d = 2) => (v == null ? "-" : `${v > 0 ? "+" : ""}${fmt.n(v, d)}%`);
    const [mk, sec] = await Promise.all([api("insight", { tab: "market" }).catch(() => []), api("insight", { tab: "sector" }).catch(() => [])]);
    if (!alive()) return;
    const m = (mk || []).filter((r) => r.date).sort((a, b) => (String(a.date) < String(b.date) ? -1 : 1));
    const lastOf = (k) => m.filter((r) => r[k] != null);
    const idx = (k, name) => {
      const x = lastOf(k), r = x[x.length - 1], p = x[x.length - 2];
      if (!r) return "";
      const ch = p ? (r[k] / p[k] - 1) * 100 : null;
      return `<div class="card hstat"><div class="muted small">${name}</div><b>${fmt.n(r[k], 2)}</b><span class="${ud(ch)}">${sg(ch)}</span><div class="muted small">${esc(String(r.date))}</div></div>`;
    };
    const fg = lastOf("fg"), f0 = fg[fg.length - 1], at = (n) => fg[fg.length - 1 - n]?.fg;
    const word = (v) => (v == null ? "" : v < 20 ? "극단적 공포" : v < 40 ? "공포" : v <= 60 ? "중립" : v <= 80 ? "탐욕" : "극단적 탐욕");
    $("#hTop").innerHTML = idx("kospi", "코스피") + idx("kosdaq", "코스닥") + idx("usdkrw", "원/달러") +
      (f0 ? `<a class="card hstat" href="#/insight/market"><div class="muted small">시장심리 지수</div><b>${fmt.n(f0.fg)}</b><span>${word(f0.fg)}</span>
        <div class="muted small">1주 전 ${fmt.n(at(5))} · 1달 전 ${fmt.n(at(21))}</div></a>` : "");
    const ss = (sec || []).filter((r) => r.chg != null).sort((a, b) => b.chg - a.chg);
    const row = (r) => `<a href="#/insight/sector"><span>${esc(r.name)}</span><span class="${ud(r.chg)}">${sg(r.chg)}</span></a>`;
    $("#hSec").innerHTML = `<h3>업종 등락 (1일)</h3>${ss.length ? `<div class="hcols"><div><div class="muted small">상위</div>${ss.slice(0, 5).map(row).join("")}</div>
      <div><div class="muted small">하위</div>${ss.slice(-5).reverse().map(row).join("")}</div></div>` : `<div class="muted small">업종 데이터가 없습니다.</div>`}`;
    const watch = new Set(LS.get("watch", []));
    const [dis, res] = await Promise.all([api("insight", { tab: "disclosure" }).catch(() => []), api("insight", { tab: "research" }).catch(() => [])]);
    if (!alive()) return;
    const cap = new Map(state.universe.map((u) => [u[0], u[3] || 0]));
    const D = (dis || []).map((r) => ({ d: String(r.date), no: String(r.rcept_no), code: r.code, cat: r.cat, k: r.cat || "공시", name: r.name, t: r.title,
      u: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.rcept_no}` }));
    const R = (res || []).filter((r) => watch.has(r.code)).map((r) => ({ d: String(r.date), no: "", k: "리포트", name: r.name, t: `${r.title} · ${r.broker || ""}`,
      u: `https://m.stock.naver.com/research/${r.kind}/${r.id}` }));
    const MAJOR = new Set(["실적", "주주가치", "계약·투자", "자본구조", "투자위험"]);      // insight.js IMPORTANT와 같다
    const byDay = (f) => (a, b) => (a.d !== b.d ? (a.d < b.d ? 1 : -1) : f(a, b));
    const newest = byDay((a, b) => (a.no < b.no ? 1 : -1));
    const LISTS = {                              // 하루 수백 건이라 기본은 주요 분류만, 같은 날은 시가총액 큰 순
      major: ["주요", D.filter((r) => MAJOR.has(r.cat)).sort(byDay((a, b) => (cap.get(b.code) || 0) - (cap.get(a.code) || 0))), "주요 공시가 없습니다."],
      all: ["전체", D.slice().sort(newest), "공시가 없습니다."],
      watch: ["관심기업", [...D.filter((r) => watch.has(r.code)), ...R].sort(newest),
        watch.size ? "최근 30일 공시·90일 리포트 중 관심기업 소식이 없습니다." : "종목 화면에서 ★를 눌러 관심기업을 추가하면 공시·리포트가 여기에 모입니다."],
    };
    const box = $("#hNews");
    const draw = () => {
      const on = LISTS[LS.get("home:news", "major")] ? LS.get("home:news", "major") : "major";
      const [, xs, none] = LISTS[on], d0 = xs[0]?.d;
      box.innerHTML = `<h3>공시 소식 <span class="seg hseg">${Object.entries(LISTS).map(([k, v]) => `<button type="button" data-k="${k}" class="${k === on ? "on" : ""}">${v[0]}</button>`).join("")}</span></h3>
        <div class="muted small hsub">${d0 ? `${esc(mmdd(d0))} ${fmt.n(xs.filter((x) => x.d === d0).length)}건${on === "major" ? " · 실적·주주가치·계약·자본구조·투자위험, 시가총액 큰 순" : ""}` : ""}<a href="#/insight/disclosure">모두 보기 →</a></div>
        ${xs.length ? `<div class="hnews">${xs.slice(0, 100).map((x) =>
          `<a href="${esc(x.u)}" target="_blank" rel="noopener"><span class="muted small">${esc(mmdd(x.d))}</span><span class="tag">${esc(x.k)}</span><b>${esc(x.name || "")}</b><span>${esc(x.t)}</span></a>`).join("")}</div>`
          : `<div class="muted small">${none}</div>`}`;
      box.querySelector(".hseg").onclick = (e) => { const b = e.target.closest("button"); if (b) { LS.set("home:news", b.dataset.k); draw(); } };
    };
    draw();
  }

  /** 관심기업 — 지표 표 + 매수/매도 희망가(이 브라우저에만 저장) */
  async function showWatch() {
    const watch = LS.get("watch", []);
    const view = $("#view");
    if (!watch.length) { view.innerHTML = `<div class="home"><h2>관심기업</h2><p class="muted">종목 화면에서 ★를 눌러 추가하세요.</p></div>`; return; }
    view.innerHTML = `<div class="home"><h2>관심기업</h2><div class="loading">지표를 불러오는 중…</div></div>`;
    let scr = [];
    try { scr = (await api("screen")) || []; } catch { /* 표 없이 목록만 */ }
    if (location.hash.split("/")[1] !== "watch") return;
    const by = Object.fromEntries(scr.map((r) => [r.code, r]));
    const uni = Object.fromEntries(state.universe.map((u) => [u[0], u]));
    const wish = LS.get("wish", {});
    const COLS = [["price", "현재가", (v) => fmt.n(v)], ["chg", "등락", (v) => fmt.pct(v, 2)], ["mktcap", "시가총액", fmt.eok], ["roe", "ROE", fmt.pct],
      ["opm", "영업이익률", fmt.pct], ["npm", "순이익률", fmt.pct], ["rev_g", "매출 성장", fmt.pct], ["op_g", "영업이익 성장", fmt.pct],
      ["per", "PER", (v) => fmt.n(v, 1)], ["fper", "fPER", (v) => fmt.n(v, 1)], ["pbr", "PBR", (v) => fmt.n(v, 2)], ["dps", "DPS", (v) => fmt.n(v)], ["dyield", "배당수익률", fmt.pct]];
    const gap = (w, p) => (w > 0 && p > 0 ? (w / p - 1) * 100 : null);
    const ud = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
    const draw = () => {
      const rowsH = watch.map((c) => {
        const r = by[c] || {}, u = uni[c] || [], w = wish[c] || {}, price = r.price ?? u[3];
        return `<tr data-c="${c}"><td class="l"><a href="#/${c}/summary"><b>${esc(r.name || u[1] || c)}</b></a> <span class="muted small">${c}</span></td>
          ${COLS.map(([k, , f]) => `<td class="${k === "chg" ? ud(r[k]) : ""}">${r[k] == null && !(k === "price" && price) ? "-" : f(k === "price" ? price : r[k])}</td>`).join("")}
          <td><input class="wish" data-k="buy" value="${w.buy ?? ""}" placeholder="-"></td><td class="${ud(gap(w.buy, price))}">${fmt.pct(gap(w.buy, price))}</td>
          <td><input class="wish" data-k="sell" value="${w.sell ?? ""}" placeholder="-"></td><td class="${ud(gap(w.sell, price))}">${fmt.pct(gap(w.sell, price))}</td></tr>`;
      }).join("");
      view.innerHTML = `<div class="home"><h2>관심기업 <span class="muted small">${watch.length}개 · 희망가는 이 브라우저에만 저장</span></h2>
        <section class="card wide" style="padding:0"><h3 style="padding:14px 16px 0">지표</h3><div class="tbl-wrap" style="max-height:none"><table class="data scr-t"><thead><tr><th class="l">기업</th>
        ${COLS.map(([, n]) => `<th>${n}</th>`).join("")}<th>매수 희망가</th><th>괴리</th><th>매도 희망가</th><th>괴리</th></tr></thead><tbody>${rowsH}</tbody></table></div></section></div>`;
      addCopy($(".card", view));
    };
    draw();
    view.onchange = (e) => {                     // onchange 하나만 — 다른 화면으로 가면 아래에서 지운다
      const i = e.target.closest?.("input.wish");
      if (!i) return;
      const c = i.closest("tr").dataset.c, v = +String(i.value).replace(/[^0-9.]/g, "") || null;
      (wish[c] ||= {})[i.dataset.k] = v;
      LS.set("wish", wish);
      draw();
    };
  }

  // 탭을 오래 열어 두어도 새벽 배치 값이 보이게 — 10분 지난 메모리는 버리고 기기 사본을 먼저 그린 뒤 시트를 다시 확인한다
  let memAt = Date.now();
  function dropOldMemory() {
    if (Date.now() - memAt < 600000) return;
    memAt = Date.now();
    state.cache.clear();
    state.bizCache = state.rowCache = state.screen = null;
  }

  function route() {
    dropOldMemory();
    $("#view").onchange = null;
    $("#view").onclick = null;
    const [, code, tab, sub] = location.hash.split("/");
    const navKey = code === "insight" ? `insight/${tab || "feed"}`
      : code === "watch" || Object.hasOwn(EMBED, code || "") || window.STK_PAGES?.[code] ? code : !code ? "home" : "";
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("on", a.dataset.nav === navKey));
    if (Object.hasOwn(EMBED, code || "")) return showEmbed(code, tab);
    if (window.STK_PAGES?.[code]) return showPage(code, tab);
    if (code === "watch") return showHome(true);
    if (/^[0-9A-Z]{6}$/.test(code || "")) return showCompany(code, TABS.some(([k]) => k === tab) || tab === "sim" ? tab : "summary", sub);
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
    const ctx = { view: $("#view"), api, fmt, esc, LS, sub, css, echarts: EC, charts: state.charts,
      card, pieCard, section, rows, yearly, series, monthlyValuation, addCopy, universe: () => state.universe, viewMode: () => state.view,
      onAuth: (e) => (e instanceof AuthError ? (logout(e.message, e.noAccess), true) : false) };
    Promise.resolve(window.STK_PAGES[name](ctx)).then(showOnTab).catch((e) => { if (!ctx.onAuth(e)) $("#view").innerHTML = `<div class="loading err">${esc(e.message)}</div>`; });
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
    const now = Object.fromEntries(state.universe.map((u) => [u[0], u[5]]));      // 본 시점이 아니라 지금 등락으로
    const r = LS.get("recent", []).map((x) => (now[x.code] != null ? { ...x, chg: now[x.code] } : x));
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
