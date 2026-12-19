/* 데이터 점검(ETC) — 코스피·코스닥 종목마다 데이터가 시트에 들어왔는지 센다. 시트의 코드·날짜 열만 읽고(사본 없이 늘 새로) 화면에서 계산한다.
   탭을 더하거나 이름·열 순서를 바꾸면(stkler/store.py SCHEMA) SETS·LATEST의 범위도 같이 고칠 것. 시트에서 같은 값을 세어 보려면 sheet.yml mode=check. */
(() => {
  const MK = ["KOSPI", "KOSDAQ"], KO = { KOSPI: "코스피", KOSDAQ: "코스닥" };
  const FRESH_H = 30;                  // 매일 새로 받는 탭은 이 시간보다 오래되면 '갱신 늦음'
  const ENOUGH = 0.97;                 // 신규 상장·스팩처럼 원래 자료가 없는 종목이 있어 100%를 바라지 않는다
  // who: 대상(all 전 종목 | dart 고유번호가 있는 종목), at: 갱신 시각 열, year: 연도 열, daily: 매일 다시 받음, empty: 'DART에 자료 없음'으로 확인된 목록(meta 키)
  const SETS = [
    { g: "매일 받는 것", k: "universe", n: "현재가 · 등락", range: "universe!A:I", who: "all", val: 3, at: 8, daily: true },
    { g: "매일 받는 것", k: "snapshot", n: "종목 요약 (PER · 외국인 등)", range: "snapshot!A:U", who: "all", at: 20, daily: true },
    { g: "매일 받는 것", k: "naver_fin", n: "요약재무", range: "naver_fin_c!A:A", who: "all" },
    { g: "매일 받는 것", k: "price_m", n: "월별 주가", range: "price_m_c!A:A", who: "all" },
    { g: "매일 받는 것", k: "flow_s", n: "투자자별 매매", range: "flow_s!A:B", who: "all", at: 1, daily: true },
    { g: "매일 받는 것", k: "company", n: "기업 화면용 묶음", range: "company!A:B", who: "all", at: 1, daily: true },
    { g: "매일 받는 것", k: "screen", n: "스크리너 지표", range: "screen!A:A", who: "all" },
    { g: "DART (밤마다 나눠 받음)", k: "dart_q", n: "분기 재무", range: "dart_q_c!A:A", who: "dart" },
    { g: "DART (밤마다 나눠 받음)", k: "fin_q", n: "분기 전체 재무제표", range: "fin_q!A:B", who: "dart", at: 1 },
    { g: "DART (밤마다 나눠 받음)", k: "dart_y", n: "연간 재무제표", range: "dart_y_c!A:A", who: "dart", empty: "dart_full_empty", tail: ":f" },
    { g: "DART (밤마다 나눠 받음)", k: "dividend", n: "배당", range: "dividend!A:B", who: "dart", year: 1, empty: "dart_full_empty", tail: ":d" },
    { g: "DART (밤마다 나눠 받음)", k: "biz", n: "사업정보 (부문 · 수주 등)", range: "biz!A:B", who: "dart", at: 1 },
    { g: "DART (밤마다 나눠 받음)", k: "employee", n: "직원 · 임원 수", range: "employee!A:B", who: "dart", year: 1, empty: "dart_emp_empty" },
    { g: "DART (밤마다 나눠 받음)", k: "shares_y", n: "주식수 · 최대주주", range: "shares_y!A:B", who: "dart", year: 1, empty: "dart_holder_empty" },
    { g: "DART (밤마다 나눠 받음)", k: "own_y", n: "임원 보수 · 자사주 · 소액주주", range: "own_y!A:B", who: "dart", year: 1, empty: "own_y_empty" },
    { g: "DART (밤마다 나눠 받음)", k: "own", n: "5% 주주 · 내부자 · 공급계약", range: "own!A:B", who: "dart", at: 1 },
  ];
  // 시장 전체 데이터: 마지막 날짜만 본다. pick(줄) → 날짜(없으면 건너뜀). days: 평일 기준 며칠까지 정상으로 볼지
  const LATEST = [
    { n: "공시", range: "disclosure!A:E", pick: (r, m) => r[4] === m && r[0], mk: true },
    { n: "증권사 리포트", range: "research!A:A", pick: (r) => r[0] },
    { n: "뉴스", range: "news!A:A", pick: (r) => r[0] },
  ];
  const pad = (c) => String(c ?? "").padStart(6, "0");
  const ymd = (v) => String(v ?? "").replace(/\D/g, "").slice(0, 8);
  const dot = (d) => (d ? `${d.slice(4, 6)}.${d.slice(6, 8)}` : "-");
  const kst = (d = new Date()) => new Date(d.getTime() + (540 + d.getTimezoneOffset()) * 60000);      // 어디서 열어도 한국 시각
  const ymdOf = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  /** 지금쯤 들어와 있어야 할 마지막 거래일 — 평일 17시 전이면 앞 평일. 공휴일은 모른다. */
  function lastTradeDay() {
    const d = kst();
    if (d.getHours() < 17) d.setDate(d.getDate() - 1);
    while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() - 1);
    return ymdOf(d);
  }
  // 지난 시간. 날짜만 있는 값(company 탭)은 그날 낮 12시로 본다
  const ageH = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d)(?: (\d\d):(\d\d))?/.exec(s || ""); return m ? (kst() - new Date(+m[1], m[2] - 1, +m[3], +(m[4] ?? 12), +(m[5] || 0))) / 3600000 : null; };

  // 받아야 할 최신 사업연도 — batch.py의 _latest_fy와 같다(4월 15일부터 지난해 것)
  const latestFy = () => { const d = kst(); return d.getFullYear() - (d.getMonth() * 100 + d.getDate() >= 315 ? 1 : 2); };
  /** meta 탭 → {키: Set('005930:2025' | 연간 재무 ':f' · 배당 ':d'가 붙는다)} — 그 해 보고서를 불러 봤지만 자료가 없던 것. (긴 값은 key#1, key#2 …로 나뉘어 있다) */
  function emptyCodes(rows) {
    const p = {};
    for (const [k, v] of rows) {
      const m = /^(\w+_empty)(?:#(\d+))?$/.exec(String(k));
      if (m) (p[m[1]] ||= [])[+(m[2] || 0)] = String(v ?? "");
    }
    return Object.fromEntries(Object.entries(p).map(([k, a]) => {
      try { return [k, new Set(JSON.parse(a.join("")))]; } catch { return [k, new Set()]; }
    }));
  }

  window.STK_PAGES = window.STK_PAGES || {};
  window.STK_PAGES.datacheck = async ({ view, api, esc, fmt, onAuth }) => {
    view.innerHTML = `<div class="ins fmap"><h2>데이터 점검</h2><div class="loading">시트에서 종목 목록을 세는 중…</div></div>`;
    const root = view.firstElementChild;
    const fails = [];
    const get = async (range) => {
      try { return (await api("cols", { range })) || []; }
      catch (e) { if (onAuth(e)) throw new Error("다시 로그인해 주세요."); fails.push(range); return null; }      // 한 탭이 실패해도 나머지는 보여 준다
    };
    const [setRows, latRows, mkt, meta] = await Promise.all([Promise.all(SETS.map((s) => get(s.range))), Promise.all(LATEST.map((s) => get(s.range))), get("market!A:H"), get("meta!A:B")]);
    if (!root.isConnected) return;                   // 세는 사이 다른 화면으로 옮겼다
    const body = (rows) => (rows || []).slice(1).filter((r) => r[0] !== "" && r[0] != null);
    const uni = body(setRows[0]).map((r) => ({ c: pad(r[0]), n: r[1], m: r[2], cap: +r[5] || 0, dart: !!r[6] })).sort((a, b) => b.cap - a.cap);
    if (!uni.length) { root.innerHTML = `<h2>데이터 점검</h2><div class="empty">종목 목록(universe)을 읽지 못했습니다. 잠시 뒤 다시 열어 주세요.</div>`; return; }
    const none = emptyCodes(body(meta)), FY = latestFy();
    const isNone = (s, u) => !!none[s.empty]?.has(`${u.c}:${FY}${s.tail || ""}`);
    const sets = SETS.map((s, i) => {
      const by = new Map();                          // 코드 → {at, y}
      for (const r of body(setRows[i])) {
        if (s.val != null && (r[s.val] === "" || r[s.val] == null)) continue;
        const c = pad(r[0]), o = by.get(c) || {};
        if (s.at != null) o.at = String(r[s.at] ?? "");
        if (s.year != null) o.y = Math.max(o.y || 0, +r[s.year] || 0);
        by.set(c, o);
      }
      const all = [...by.values()];
      const at = s.at != null ? all.reduce((a, o) => (o.at > a ? o.at : a), "") : "";
      const fy = s.year != null ? Math.max(0, ...all.map((o) => o.y)) : 0;
      const res = Object.fromEntries(MK.map((m) => {
        const tgt = uni.filter((u) => u.m === m && (s.who === "all" || u.dart));
        const miss = tgt.filter((u) => !by.has(u.c)), ex = miss.filter((u) => isNone(s, u));
        const have = tgt.length - miss.length, old = s.daily ? tgt.filter((u) => by.has(u.c) && !(ageH(by.get(u.c).at) <= FRESH_H)).length : 0;
        const need = tgt.length - ex.length;
        const st = !setRows[i] ? ["읽기 실패", "bad"] : !need ? ["대상 없음", "no"]
          : have / need < ENOUGH ? (s.who === "dart" ? ["채우는 중", "part"] : ["빠짐 있음", "bad"])
          : old / need > 1 - ENOUGH ? ["갱신 늦음", "bad"] : ["정상", "ok"];
        return [m, { tgt: tgt.length, have, old, ex, miss: miss.filter((u) => !ex.includes(u)), st, fyN: fy ? tgt.filter((u) => by.get(u.c)?.y === fy).length : 0 }];
      }));
      return { ...s, by, at, fy, res };
    });

    // 시장 카드: 지수·종목 수·현재가·공시
    const want = lastTradeDay(), ICON = { ok: "✓", part: "◐", bad: "!", no: "–" };
    const mark = ([t, c]) => `<span class="dc-st ${c}">${ICON[c]} ${t}</span>`;
    const late = (d) => (!d ? ["없음", "bad"] : d >= want ? ["정상", "ok"] : ["확인 필요", "bad"]);
    const mrows = body(mkt).map((r) => ({ d: ymd(r[0]), KOSPI: r[1], KOSDAQ: r[2] })).sort((a, b) => (a.d < b.d ? -1 : 1));
    const lastOf = (rows, f) => (rows || []).slice(1).reduce((a, r) => { const d = ymd(f(r) || ""); return d > a ? d : a; }, "");
    const line = (n, v, st) => `<dt>${n}</dt><dd>${v} ${st ? mark(st) : ""}</dd>`;
    const bad = [];
    const mcard = (m) => {
      const ix = mrows.filter((r) => r[m] !== "" && r[m] != null).pop(), px = sets[0].res[m], disc = lastOf(latRows[0], (r) => LATEST[0].pick(r, m));
      const nDisc = (latRows[0] || []).filter((r) => r[4] === m && ymd(r[0]) === disc).length;
      const a = late(ix?.d), b = late(disc);
      if (a[1] === "bad") bad.push(`${KO[m]} 지수`);
      if (b[1] === "bad") bad.push(`${KO[m]} 공시`);
      return `<section class="card"><h3>${KO[m]}</h3><dl class="kv dc-kv">
        ${line("지수", ix ? `${fmt.n(ix[m], 2)} <span class="muted">(${dot(ix.d)})</span>` : "-", a)}
        ${line("현재가", `${fmt.n(px.have)} / ${fmt.n(px.tgt)}종목`, px.st)}
        ${line("공시", disc ? `${dot(disc)} · ${fmt.n(nDisc)}건` : "-", b)}</dl></section>`;
    };
    const cards = MK.map(mcard).join("");
    sets.forEach((s) => MK.forEach((m) => { if (s.res[m].st[1] === "bad") bad.push(`${KO[m]} ${s.n}`); }));
    const run = String(body(meta).find((r) => r[0] === "last_run")?.[1] || "").replace(/"/g, "");
    const groups = [...new Set(SETS.map((s) => s.g))];
    const cell = (x) => `<div class="fm-bar"><i class="ok" style="flex:${x.have}"></i><i style="flex:${x.tgt - x.have}"${x.tgt > x.have ? "" : " hidden"}></i></div>
      <div class="dc-n"><b>${fmt.n(x.have)}</b> / ${fmt.n(x.tgt)} <span class="muted">${x.tgt ? `${Math.floor((x.have / x.tgt) * 100)}%` : ""}</span></div>${mark(x.st)}`;
    root.innerHTML = `<h2>데이터 점검</h2>
      <p class="muted small">코스피·코스닥 종목마다 데이터가 시트에 들어왔는지 방금 세었습니다 · 마지막 배치 ${esc(run || "-")} · <button type="button" class="fm-btn" id="dc-again">다시 세기</button></p>
      <div class="dc-sum ${bad.length ? "bad" : "ok"}">${bad.length ? `! 확인할 것 ${bad.length}개: ${esc(bad.slice(0, 6).join(", "))}${bad.length > 6 ? " 외" : ""}` : "✓ 매일 받는 데이터는 모두 들어왔습니다"}</div>
      ${fails.length ? `<p class="small err">읽지 못한 탭: ${esc(fails.map((f) => f.split("!")[0]).join(", "))} — 잠시 뒤 '다시 세기'를 눌러 주세요.</p>` : ""}
      <div class="dc-cards">${cards}</div>
      <section class="card"><h3>종목 하나 확인</h3>
        <input class="psearch inline" id="dc-q" type="search" placeholder="종목명·코드" aria-label="확인할 종목"><div id="dc-one"></div></section>
      ${groups.map((g) => `<section class="card"><h3>${esc(g)}</h3><table class="fm-t dc-t"><thead><tr><th>데이터</th><th>코스피</th><th>코스닥</th></tr></thead><tbody>
        ${sets.filter((s) => s.g === g).map((s) => `<tr><td>${esc(s.n)}
            ${s.at ? `<div class="muted small">최근 갱신 ${esc(s.at.slice(5))}</div>` : s.fy ? `<div class="muted small">${s.fy}년분 ${fmt.n(s.res.KOSPI.fyN + s.res.KOSDAQ.fyN)}종목</div>` : ""}
            <button type="button" class="fm-btn" data-miss="${s.k}" aria-expanded="false">없는 종목 ${fmt.n(MK.reduce((a, m) => a + s.res[m].miss.length, 0))}</button></td>
          ${MK.map((m) => `<td>${cell(s.res[m])}${s.res[m].old && s.res[m].st[0] === "갱신 늦음" ? `<div class="muted small">옛 값 ${fmt.n(s.res[m].old)}종목</div>` : ""}</td>`).join("")}</tr>`).join("")}
      </tbody></table></section>`).join("")}
      <section class="card"><h3>시장 전체 데이터</h3><dl class="kv dc-kv">${LATEST.slice(1).map((s, i) => { const d = lastOf(latRows[i + 1], s.pick); return line(s.n, dot(d), late(d)); }).join("")}</dl></section>
      <p class="muted small">요약재무·월별 주가·분기 재무·연간 재무제표는 자료가 있는지만 보고, 최근 달·분기까지 다 찼는지는 보지 않습니다.
        DART 항목은 고유번호가 없는 우선주 등 ${fmt.n(uni.filter((u) => !u.dart).length)}종목을 대상에서 뺐습니다. 신규 상장·스팩처럼 원래 자료가 없는 종목이 있어 ${ENOUGH * 100}% 이상이면 정상으로 봅니다.
        지수·공시는 ${dot(want)}까지 들어와야 정상으로 보며, 공휴일은 구분하지 못해 '확인 필요'로 나올 수 있습니다.</p>`;

    root.querySelector("#dc-again").onclick = () => window.STK_PAGES.datacheck({ view, api, esc, fmt, onAuth }).catch((e) => { view.innerHTML = `<div class="loading err">${esc(e.message)}</div>`; });
    root.addEventListener("click", (e) => {
      const b = e.target.closest("[data-miss]");
      if (!b) return;
      const tr = b.closest("tr"), open = b.getAttribute("aria-expanded") === "true";
      b.setAttribute("aria-expanded", String(!open));
      if (open) { tr.nextElementSibling.remove(); return; }
      const s = sets.find((x) => x.k === b.dataset.miss);
      tr.insertAdjacentHTML("afterend", `<tr class="dc-miss"><td colspan="3">${MK.map((m) => {
        const x = s.res[m];
        return `<div><b>${KO[m]} ${fmt.n(x.miss.length)}종목</b>${x.ex.length ? ` <span class="muted small">· DART에 ${FY}년 자료가 없는 것으로 확인된 ${fmt.n(x.ex.length)}종목은 뺌</span>` : ""}
          <p>${x.miss.slice(0, 60).map((u) => `<a href="#/${u.c}">${esc(u.n)}</a>`).join(" · ") || `<span class="muted">없음</span>`}${x.miss.length > 60 ? ` <span class="muted">외 ${fmt.n(x.miss.length - 60)} (시가총액 큰 순)</span>` : ""}</p></div>`;
      }).join("")}</td></tr>`);
    });
    root.querySelector("#dc-q").oninput = (e) => {
      const q = e.target.value.trim().toLowerCase(), out = root.querySelector("#dc-one");
      const u = q && (uni.find((x) => x.c.toLowerCase() === q || String(x.n).toLowerCase() === q) || uni.find((x) => String(x.n).toLowerCase().includes(q) || x.c.toLowerCase().startsWith(q)));
      out.innerHTML = !q ? "" : !u ? `<p class="muted small">맞는 종목이 없습니다.</p>` : `<p><a href="#/${u.c}"><b>${esc(u.n)}</b></a> <span class="muted small">${u.c} · ${KO[u.m] || esc(u.m)}</span></p>
        <div class="dc-chips">${sets.map((s) => {
          const o = s.by.get(u.c), na = s.who === "dart" && !u.dart;
          const st = na ? ["대상 아님", "no"] : o ? [o.at ? o.at.slice(5, 10) : o.y ? `${o.y}년분까지` : "있음", s.daily && !(ageH(o.at) <= FRESH_H) ? "bad" : "ok"] : isNone(s, u) ? ["DART에 없음", "no"] : ["없음", s.who === "dart" ? "part" : "bad"];
          return `<div><span>${esc(s.n)}</span>${mark(st)}</div>`;
        }).join("")}</div>`;
    };
  };
})();
