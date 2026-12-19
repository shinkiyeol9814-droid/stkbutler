# AGENTS.md

AI 코딩 에이전트(Claude Code 등)를 위한 프로젝트 가이드. 코드를 고치기 전에 이 파일부터 읽을 것.
설정 절차·시트 탭 목록은 README.md에 있다. 이 파일은 "왜 이렇게 만들었나"와 "건드리면 깨지는 것"을 적는다.

---

## 프로젝트 개요

상장사를 검색하면 사업·재무·펀더멘탈·밸류에이션·주주환원·주식·컨센서스를 차트로 보여 주고, 스크리너·인사이트를
함께 제공하는 개인용 기업분석 사이트. 2026-12-10에 새로 만들었다. 시중 기업분석 서비스와 비슷한 기능을 목표로 하지만
**화면 디자인·코드·문구는 독자적으로 작성**한다(다른 서비스의 코드·로고·문구·브랜딩·이름을 가져오지 말 것).
- **이름: Stkler(스티클러)** — 2026-12-14 StkButler에서 바꿨다(다른 서비스 이름과 겹치지 않게). 파이썬 패키지도 `butler/` → `stkler/`.
  바꿀 수 없는 ID는 옛 이름 그대로 둔다: GCP 프로젝트 ID `stkbutler`, 서비스 계정 `stkbutler-batch@…`, OAuth 클라이언트 `stkbutler-web`.
  브라우저 저장 키 접두어 `stk:`는 새 이름에도 맞아 그대로 쓴다(사용자 저장값 유지).

- 사이트: https://shinkiyeol9814-droid.github.io/stkler/
- 리포: `shinkiyeol9814-droid/stkler` (**공개**)
- 데이터: 비공개 구글시트 `Stkler_DB` (ID는 `docs/config.js` — 공개돼도 되는 값. 접근은 시트 공유가 막는다)
- 자매 프로젝트: `D:\Claude\kosdaq-surge` (거래대금 급증·투신·종합 수급). 나중에 합칠 수 있게 Python 3.12·requests,
  GitHub Actions + Pages 구조를 맞췄다. 그 화면은 이 앱 안에 iframe으로 들어온다(아래 '수급·급증').

```
 새벽 03:00 KST  nightly.yml ─▶ 네이버(시세·요약재무·월봉·컨센서스) + DART(10년 재무·배당·직원) ─┐
 평일 낮 4회     insight.yml ─▶ DART 공시 + 네이버 리포트·뉴스·업종·지수·경제지표             ─┴▶ 구글시트
                                         (서비스 계정으로 쓰기)                                    ▲
 브라우저 ─ GitHub Pages(docs/) ─ 구글 로그인(spreadsheets.readonly 토큰) ─ Sheets API로 직접 읽기 ─┘
```

| 환경 | 버전 |
|---|---|
| GitHub Actions | Python 3.12 (워크플로에 고정) |
| 로컬 | Python 3.13 |
| 프런트엔드 | 빌드 도구 없음. 순수 HTML/CSS/JS + ECharts 5.5.1(CDN) + Pretendard(CDN) |

의존성은 `requests`, `gspread`(+`google-auth`)뿐이다. 무거운 라이브러리(pandas 등)를 들이지 말 것.

---

## ⚠️ 절대 하지 말 것

- **비밀값·데이터 커밋 금지.** DART 키, 서비스 계정 JSON, 수집 데이터(`local_db/`, `docs/local/`)는 공개 리포에 올리지 않는다.
  예외는 `docs/status.json`(배치 실행 시각·건수) 하나 — 60일 무커밋이면 GitHub이 예약 워크플로를 멈추므로 살려 두는 용도.
- **Apps Script를 다시 쓰지 말 것.** 사용자 회사망에서 `script.google.com`이 막혀 있다(TLS 단계에서 끊김). 그래서 프런트가
  Sheets API를 직접 읽는 구조로 바꿨다.
- **시크릿을 PowerShell 파이프로 넣지 말 것.** UTF-8 BOM이 붙어 첫 배치가 "Unexpected UTF-8 BOM"으로 죽었다.
  `printf '%s' "$값" | gh secret set 이름` 으로 넣는다. 코드도 방어한다(`store._env`, `dart.key`가 BOM을 벗긴다).
- 사용자를 대신해 OAuth 동의·결제·계정 설정을 바꾸지 말 것. 구글 클라우드 설정 변경은 사용자 확인 뒤에만.

---

## 색·차트 규칙

| 상태 | 색 |
|---|---|
| 상승 / 양수 | 빨강 `--up` (다크 `#ef5350`, 라이트 `#e5484d`) |
| 하락 / 음수 | 파랑 `--down` (다크 `#4a8ff0`, 라이트 `#1d6fd8`) |

- **다크가 기본.** `:root`가 다크, `:root[data-theme="light"]`가 라이트. 사용자가 고른 값은 localStorage `stk:theme`.
  `index.html` 머리의 인라인 스크립트가 첫 그림 전에 테마를 정한다(깜빡임 방지).
- 색은 CSS 변수로만. 차트는 그릴 때 `getComputedStyle`로 변수를 읽으므로 테마를 바꾸면 `route()`로 다시 그린다.
- 계열 색 `--s1..--s8`은 고정 순서(파랑·주황·청록·노랑·분홍·초록·보라·빨강). 다크 값은 다크 배경 `#161a20`에서
  색각 이상 구분·대비 검증을 통과한 단계다. 임의로 바꾸지 말 것.
- **크기가 크게 다른 값은 좌우 축으로 나눈다**(2026-12-19 사용자 요청 — 예전 'y축 하나' 규칙을 바꿨다). `card()`의 series에 `right: true`(단위가 다르면 `fmt`도),
  또는 카드에 `auto: true`(가장 큰 계열의 1/4도 안 되는 계열을 오른쪽 선으로). 범례에 (좌)·(우)가 붙고, 음수가 있으면 두 축의 0을 같은 높이에 맞춘다(`axisPair`).
  크기 비교가 뜻인 그래프(밴드, 기업비교, 투자자별 순매수, 목표주가 vs 현재가, 실제 vs 예상)는 한 축에 둔다.
- 모든 차트 카드에 표 보기 전환이 있다(색만으로 구분되지 않게).

---

## 파일 구조

| 경로 | 역할 |
|---|---|
| `batch.py` | 배치 진입점. `--steps all\|a,b` `--codes 005930,...`. 단계별 try/except — 한 단계가 죽어도 다음 단계(특히 build)는 돈다 |
| `stkler/naver.py` | 네이버 공개 API: 시총순 목록, 종목 요약(integration), 요약재무, 월봉. `pmap`(스레드 8) |
| `stkler/dart.py` | DART OpenAPI: 고유번호, 다중회사 주요계정, 전체 재무제표, 배당, 기업개요, 주식수, 직원·임원. 호출 수 `CALLS` |
| `stkler/store.py` | 저장소. `SCHEMA`(탭 → 헤더), `LocalStore`(local_db/*.csv) / `SheetStore`(gspread), `Meta`(진행 상태) |
| `stkler/build.py` | 원본 탭 → 종목별 JSON(`company` 탭) + 스크리너 표(`screen`) + 투자신호(`signal`) |
| `stkler/screen.py` | 스크리너 지표 계산. **`COLS`가 screen 탭 헤더** |
| `stkler/signals.py` | 투자신호 규칙 |
| `stkler/trade.py` · `stkler/trade_items.py` | 관세청 품목별 수출(data.go.kr, `DATA_GO_KR_KEY`) · HS코드 ↔ 관련 종목 카탈로그(사용자의 stockapp2에서 옮김) |
| `stkler/biz.py` | 사업정보: 정기보고서 원문(document.xml)에서 부문별 매출·수주잔고·가동률·관련 표. 수주잔고·가동률 해석은 사용자의 Stockapp `dart_fin.py`를 옮김 |
| `stkler/insight.py` | 공시·리포트·뉴스·업종·지수·환율·경제지표 수집, 시장심리 지수 계산 |
| `tools/probe_biz.py` | 사업정보 수집 시험(`probe.yml`, 시트에 안 씀) — 결과 JSON을 docs/local에 두면 화면 확인 |
| `tools/probe_fq.py` | 분기 전체 재무제표 시험(`probe.yml` mode=fq). mode=local은 종목 몇 개의 docs/local 묶음을 아티팩트로 만든다(DART까지 채워진 로컬 미리보기) |
| `tools/export_local.py` | local_db → docs/local/*.json (로그인 없는 로컬 미리보기용) |
| `docs/index.html` | 로그인 화면 + 앱 틀(사이드바 메뉴 3묶음) |
| `docs/app.js` | 데이터 계층(Sheets API), 로그인(GIS 토큰), 라우터, 기업 화면(탭·카드·차트), 검색, 테마, 버전 이력 |
| `docs/screener.js` | 스크리너 화면 — `window.STK_PAGES.screener` |
| `docs/insight.js` | 인사이트 화면 — `window.STK_PAGES.insight` |
| `docs/compare.js` · `docs/portfolio.js` | 기업비교(`#/compare/{코드,…}`, 최대 5개 — localStorage `stk:cmp`) · 포트폴리오(`#/portfolio`, 보유 수량·평단 — localStorage `stk:pf`, 시세는 screen 탭) |
| `tools/probe_own.py` | 주주·자사주·공급계약 수집 시험(`probe.yml` 입력 `mode=own`/`own-raw`, `dump`=계정 이름 정규식) |
| `docs/featuremap.js` | ETC > 기능맵(`#/featuremap`, 임시) — 비교 서비스 이름은 'B사'로만 적는다(공개 리포). 기능을 더하면 `ROWS`의 상태도 고칠 것. 메모는 localStorage `stk:fmap:memo`, 사용자가 '메모 복사' 글을 붙여 넣으면 그 요청대로 구현 |
| `docs/datacheck.js` | ETC > 데이터 점검(`#/datacheck`) — 탭마다 코드·날짜 열만 읽어(`api("cols")`, 사본 없음) 코스피·코스닥별로 들어온 종목 수·빠진 종목을 센다. 탭·열 순서를 바꾸면 `SETS`의 범위도 고칠 것. 대조는 `sheet.yml` mode=check(집계 수만 찍는다) |
| `docs/valuation.js` | 종목 화면 '가치평가' 탭(`#/{코드}/sim`) — `window.STK_VAL`. Stkapp 가치평가 시뮬레이터를 옮긴 것 |
| `docs/changelog.json` | 앱의 '버전 이력'(사이드바 위 버전 단추). **아래 '버전 이력 규칙' 참고** |
| `docs/config.js` | OAuth 클라이언트 ID·시트 ID(공개 값). `?local` 로컬 모드, `?surge=local` |
| `docs/privacy.html` | 개인정보처리방침 — OAuth 앱 '게시' 상태에 필요(지우지 말 것) |
| `.github/workflows/nightly.yml` | 매일 03:00 KST 전 단계 + Heartbeat(status.json 커밋) |
| `.github/workflows/insight.yml` | 평일 KST 08:30·12:30·16:30·19:30 인사이트 단계 + universe(현재가·등락을 낮에도 갱신) |
| `.github/workflows/scheduler.yml` | cron-job.org의 `tick`을 받아 KST 시각으로 nightly·insight를 깨운다 |

---

## 접근 제어 (서버 없음)

- **접근 = 데이터 시트의 공유 목록.** 프런트는 로그인한 사용자의 `spreadsheets.readonly` 토큰으로 시트를 읽고,
  공유받지 않은 계정은 구글이 403을 낸다. 앱은 이를 `AuthError(noAccess)`로 받아 **접근 요청하기**(시트 URL을 열어
  구글 기본 '액세스 요청') 단추와 **다른 계정으로 로그인**을 보여 준다. 관리자는 요청 메일에서 뷰어로 공유만 하면 된다.
- OAuth 앱은 **게시(프로덕션)** 상태. 테스트 사용자 등록이 필요 없다. 구글 심사를 받지 않아 첫 로그인에 '확인되지 않은 앱'
  경고가 뜨고, 사용자 한도는 **평생 100명**(재설정 불가). 민감 범위(spreadsheets.readonly)라 심사 없이 한도가 풀리지 않는다.
  게시에는 홈페이지·개인정보처리방침 URL이 필요해 `docs/privacy.html`을 둔다.
- 토큰은 sessionStorage `stk:token`(탭을 닫으면 사라짐). 401 → 다시 로그인, 403/404 → 접근 요청 화면.
  단 403 본문이 scope 부족(`ACCESS_TOKEN_SCOPE_INSUFFICIENT`)이면 동의 화면에서 Sheets 항목을 체크하지 않은 것 →
  체크 안내(`SCOPE_MSG`)를 보이고 다음 로그인은 `prompt: "consent"`. 접근 요청 링크는 `?authuser=로그인한 이메일`로 연다.
- **로그아웃에서 `google.accounts.oauth2.revoke`를 부르지 말 것.** 동의가 취소돼 매번 동의 화면을 다시 거친다.
- 종목 목록(universe)은 localStorage `stk:universe`에 두고 로그인 직후 먼저 그린다(직접 로그아웃·권한 없음이면 지움).
- 배치는 서비스 계정(`stkbutler-batch@stkbutler.iam.gserviceaccount.com`, 시트 편집자)으로 쓴다.

---

## 배치 단계와 시각

`batch.py --steps all` 순서: universe → snapshot → prices → flow → dart_q → biz → dart_fq → dart_full → dart_holder(최신 해) → dart_emp → dart_holder_old(지난 해) → disclosure → dart_own
→ research(+target) → news → sector → market → export → build. (biz는 dart_q 다음 — 자기 몫 `BIZ_CALLS`(8,000회)를 먼저 쓴다. 새 보고서는 전날 공시 탭에서 찾는다)

| 단계 | 하는 일 | 증분 규칙 |
|---|---|---|
| universe | 코스피·코스닥 시총순 목록(ETF·ETN 제외, 우선주 포함) + DART 고유번호 | 매일 전체 교체. 평일 낮 insight에서도 다시 받는다 — 상단 칩·최근 본 종목·종목 머리글의 현재가·등락이 이 값(지수와 시점을 맞추려고, 2026-12-14) |
| snapshot | 종목 요약·요약재무(연간·분기·추정) | 매일 전체(8스레드, 약 2.5분) |
| prices | 월봉 | 없는 종목은 2015년부터, 있으면 지난달까지 빠진 달만 |
| dart_q | 분기 주요계정(100개사 한 번에) | 없는 (종목, 분기)만. 제출 기한 + 60일 지난 분기는 `meta.dart_q_done`에 넣고 건너뜀 |
| dart_full | 사업보고서 전체 재무제표·배당·기업개요·주식수 | 앵커 연도(fy, fy−3, …)만 부른다 — 한 번에 3개년이 온다. 시총 큰 순 |
| dart_fq | 1~3분기 보고서의 전체 재무제표 → `fin_q` (code, updated, have, json) — json `{"2026.3": {항목: 억원}}`, **손익·현금흐름은 그 해 누적**, 재무상태는 분기말 | (종목, 분기)당 1회. dart_q에 있는 분기만, 최근 `FQ_YEARS`(5)년. 상위 300사 2년 → 나머지 2년·상위 3년째 → … 하루 `FQ_CALLS`(3,000)·`FQ_MINUTES`(40). `--codes`면 이미 받은 분기도 다시 |
| dart_emp | 직원·임원 현황(최근 네 해) | 없는 것만. 남은 DART 몫으로 |
| dart_holder | 연도별 주식수(stockTotqySttus)·최대주주+특수관계인 지분율(hyslrSttus) → `shares_y`, 최신 해 주주 목록 → `holder`(종목마다 최신 해만) | (종목, 연도)당 2회. 최신 해는 dart_emp보다 먼저(2026-12-15 — 뒤에 두니 몫이 안 남아 0건이었다), 지난 해(`HOLDER_YEARS` 6)는 `dart_holder_old`로 dart_emp 뒤에. 없는 건 `meta.dart_holder_empty` |
| flow | 종목별 투자자(외국인·기관·개인) 일별 순매수 최근 120거래일(네이버 `/api/stock/{코드}/trend`, 한 번에 60일·`bizdate`로 앞 페이지) → `flow_s` (code, updated, json) | 매일 통째로 다시(약 5,200회, 몇 분) |
| dart_own | 연도별 임원 보수(hmvAuditAllSttus)·자기주식 취득/처분/소각(tesstkAcqsDspsSttus)·소액주주(mrhlSttus) → `own_y`. 종목별 이력 5% 대량보유(majorstock)·임원 소유보고(elestock)·자사주 결정(tsstkAqDecsn/DpDecsn/AqTrctrCnsDecsn, 3년)·공급계약(공시 원문, 최근 10건) → `own` (code, updated, parts, json) | 순서: 공시 탭에 새로 뜬 것(그 종목·그 묶음만) → 시총 상위 `OWN_TOP`(300)의 최신 해 own_y·이력 → 나머지의 최신 해·이력(parts가 4개 안 된 종목) → 지난 해(6년). 몫 `OWN_CALLS`(3,000) — 앞 단계가 DART_BUDGET을 다 써도 이만큼은 쓰고, `OWN_HARD`(18,500)는 넘지 않는다 |
| disclosure | 상장사 공시(코스피 Y·코스닥 K) | 마지막 날짜 하루 전부터 다시 받아 합침. 30일 보관 |
| biz | 사업정보(정기보고서 원문) → `biz` 탭 (code, updated, lvl, src, json) | 1단계(목록+최근 보고서 5건+최신·3년 전 사업보고서 — 분기·4분기 누적 계산용) 전 종목 → 2단계(최근 13건 = 12개 분기, +6·9년 전). 단 시총 상위 `BIZ_TOP2`(300)사는 1단계가 덜 끝나도 2단계를 먼저(2026-12-16 — 1단계만으로는 분기 추이가 4개뿐). 해석이 바뀌면 `biz.VER`을 올린다(낮은 판은 다시 읽음 — 3: 부문 영업이익, 4: 사업의 개요 본문 `ov`, 2026-12-14, 5: 기간별 % 가동률 표, 2026-12-15, 6: 부문 영업이익 XBRL 표·누적·이름 맞추기, 2026-12-16, 9: 소계·지역 검산, 2026-12-19). 읽은 판은 src 열 끝에 `v6.1`(`biz.MARK` = VER.FIX)처럼 적고, 2단계까지 끝난 종목도 판이 낮으면 통째로 다시 읽는다. 이미 받은 종목은 공시 탭의 새 정기보고서만. `BIZ_MINUTES`(150 — 2026-12-17 90에서 늘림, 하룻밤 약 200사. `DART_MINUTES` 240·nightly timeout 330분과 한 묶음)·`BIZ_WORKERS`(12)·`BIZ_CALLS`(8,000 — 2026-12-13 늘림, 하룻밤 약 1,050사) |
| research / news | 증권사 리포트 / 증시 주요 뉴스 | 합쳐서 90일 / 3일 보관 |
| target (research 안) | 기업 리포트 상세(`/api/research/company/{id}`)의 의견·목표가·작성일 주가 → `target` | 새 리포트만. 처음엔 목록을 40쪽씩 거슬러 1년 전까지(`meta.target_page`/`target_back`). 1년 보관 |
| sector | 네이버 업종 79개 + 소속 종목, 기간 수익률 | 매번 교체 |
| market | 코스피·코스닥·원/달러 일별, 시장 폭, 외국인, 시장심리 | 첫 실행 2015년부터, 이후 최근 40일만 다시 받아 합침 |
| export | 관세청 품목별 수출(HS 10자리 × 월, 달러·kg) → `export` 탭 | 처음 2017년부터(카탈로그에 새로 넣은 코드도), 이후 최근 13개월만 다시 받아 합침. 1년 이내 창으로 호출(HS당 1회/일). 연결이 5번 연달아 안 되면 그날은 건너뛴다(`trade.GIVE_UP`) |
| build | company·screen·signal | 매번 다시 만든다(`--codes`면 그 종목 줄만 `upsert`, signal은 전체 실행 때만) |

- **DART 한도:** 하루 20,000회. 배치 몫은 `DART_BUDGET`(기본 15,000) — 낮 인사이트(공시 목록 수십 회) 몫을 남긴다.
  status 020이면 `RateLimited` → 그날은 멈추고 다음 날 이어서. 첫 백필은 2~3일 밤에 나뉜다.
- 두 워크플로는 concurrency 그룹 **`sheet-writer`** 를 공유한다(동시에 시트를 쓰지 않게). 새 워크플로도 같은 그룹을 쓸 것.
- nightly는 timeout 330분. 사업정보 백필 중엔 4시간쯤(07시 무렵 끝). 평소(백필 뒤)는 15~30분.
- **DART는 동시에 `DART_WORKERS`(기본 8)개씩 부른다.** 첫 백필 실측(2026-12-11): 다중회사 주요계정이 한 번에 평균 **25초**
  (496회에 12,208초). 하나씩 기다리면 210분이 호출 몇백 번에 끝난다. 스레드마다 세션(`dart._session`), 호출 수는 잠금으로 센다.
  너무 늘리면 DART가 IP를 막을 수 있으니 올릴 땐 조금씩.
- **meta 값은 셀 한도(5만 자)를 넘으면 `key#1`, `key#2` … 여러 줄로 나눠 저장한다(`Meta.PART`).** 2026-12-12 `dart_full_empty`가
  5만 자를 넘어 meta 저장이 터졌고, 그 예외가 main 밖으로 나가 dart_emp~build가 모두 건너뛰어졌다(등락 0%·옛 시세가 남음).
  main의 저장은 `save_meta()`로 감싸 실패해도 다음 단계가 돈다.
- **fv=3(2026-12-14):** 지분법손익·기타수익/비용·투자부동산·관계기업투자·영업권·매입채무를 더했다. 다시 받을 연도가 많아 **밤마다 종목당 기준 연도 하나만** 올린다(`step_dart_full`의 `upgraded`) — 최근 연도부터 며칠에 걸쳐 채워진다.
- **전체 재무제표 계정 ID(`dart.FULL_IDS`)는 실측으로 맞췄다(2026-12-12, probe.yml의 `dump` 입력으로 계정 ID를 찍어 볼 수 있다).** 설비투자는 `…PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities`(전엔 틀린 ID라 FCF가 늘 비었다), 자사주는 `dart_AcquisitionOfTreasuryShares`. 표준코드가 없는 재무상태표 줄은 이름으로(`FULL_NAMES`). 감가상각비는 대부분 주석에만 있어 EBITDA는 일부 회사만. 항목을 늘리면 `FULL_VER`을 올린다 — dart_y의 fv가 낮은 줄은 다시 받고 (종목, 연도)마다 마지막 줄만 남긴다.
- **DART 주요계정 이름은 보고서마다 다르다:** 사업보고서 '당기순이익(손실)', 분기·반기는 '분기순이익(손실)'·'반기순이익(손실)'.
  `dart._acct`가 공백·'(손실)'을 지우고 분기/반기를 당기로 맞춘다. 이걸 못 읽어 분기 np가 통째로 비었었다(PER·ROE·순이익률 공백).
  고친 뒤 첫 실행에 `meta.dart_q_np_fix`로 끝난 분기 표시를 지우고 np가 빈 줄만 다시 받는다(다시 받으면 마지막 줄만 남기게 정리).
- **dart_q는 최신 분기부터, `DART_Q_MINUTES`(기본 60분)까지만.** 첫 백필 때 dart_q(47개 분기 × 100사 묶음)만 2시간 넘게 걸려
  DART 시간 상한(210분) 안에 dart_full이 거의 못 돌았다(2026-12-11). 남은 오래된 분기는 다음 날 이어 받는다.
- **진행 로그:** DART 단계는 `log()`로 `[경과 h:mm · DART 누적 호출]`을 붙여 분기마다·500회 저장마다 찍는다
  (Actions 로그에서 어디까지 왔는지 보인다).
- **중간 반영:** dart_full 도중 `BUILD_MINUTES`(기본 20분)마다, 그사이 DART 연간 재무를 받은 종목만 build해
  company·screen의 그 줄만 바꾼다(`SheetStore.upsert`) — 백필 중에도 받은 종목부터 앱에 뜬다. 바뀌지 않는 탭(price_m 등)은
  `_BUILD_CACHE`에 한 번만 읽는다. 투자신호(signal)는 마지막 전체 build에서만 만든다.
- **탭 전체 교체(`replace`)는 지우지 않고 덮어쓴 뒤 남는 아래 줄만 지운다** — 먼저 지우면 그 사이 앱이 빈 탭을 읽는다.

### ⚠️ 시각은 cron-job.org가 정한다 (`scheduler.yml`, 2026-12-11)
GitHub 자체 `schedule`은 믿을 수 없다 — 2026-12-10 18:00 UTC(03:00 KST) 새벽 배치가 **아예 발화하지 않았다**
(자매 프로젝트 Stkapp에서도 7~10시간 지연을 실측). 그래서:
- cron-job.org 잡 **`stkler_tick`** 하나가 매일 KST 시 {3, 8, 12, 16, 19} × 분 {0, 30}에
  `POST https://api.github.com/repos/shinkiyeol9814-droid/stkler/dispatches` 본문 `{"event_type": "tick"}`을 보낸다.
  (Stkapp에서 안 쓰게 된 `run_surge_batch` 잡을 이름·주소를 바꿔 재활용.) 토큰은 fine-grained, Contents: Read and write,
  **cron-job.org에만** 있다 — 리포·시크릿에 넣지 말 것.
- `scheduler.yml`이 KST 시각을 보고 ±15분 안의 칸만 실행: 매일 03:00 → nightly, 평일 08:30·12:30·16:30·19:30 → insight.
  나머지 tick은 아무것도 안 한다. 시험은 수동 실행 입력 `at`(예: `4 08:30` = 목요일 08:30).
- 각 워크플로의 `schedule`은 tick이 끊겼을 때를 위한 **예비**로 남겼다. nightly 예비는 그날(KST) 이미 돌았으면
  (`docs/status.json`의 `last_run`) 건너뛴다. insight는 두 번 돌아도 합치기만 하므로 막지 않는다.

---

## 데이터 규칙

- 금액 단위: 시트 원본은 DART=원, 네이버 요약재무=억원. 화면용(`company` JSON, `screen`)은 모두 **억원**.
  예외: 주가·주당 값은 원, 평균급여는 만원.
- 분기 손익은 보고서 값 그대로(1~3분기 = 3개월). **4분기 = 연간 − 3분기 누적**(`build.quarters`, 누적값 `*_cum` 우선).
- 분기 전체 재무제표(fin_q)는 **화면이 합친다**(app.js `withFq`): 이번 누적 − 앞 분기 누적, 4분기 = 연간 − 3분기 누적. build·screen은 쓰지 않는다.
  손익계산서는 `thstrm_add_amount`가 누적(`thstrm_amount`는 3개월), 현금흐름표는 `thstrm_amount`가 누적이다(6종목 54개 보고서에서 주요계정 누적과 대조).
  재무 카드는 `fin(co, 항목들)`로 고른 단위의 값을 받는다 — 분기 값이 없으면 연간으로 대신하고 `.u`에 적힌다. 1년 치로 재는 지표(회전율·ROE)는 `finT`.
  밸류에이션 밴드는 예전 분기 값(`co.Q0`)으로 계산한다.
- 연간은 전체 재무제표(dart_y)가 주요계정(dart_q 4분기)보다 우선. 연결(CFS) 우선, 없으면 별도(OFS).
- 12월 결산이 아닌 회사는 분기 라벨이 실제 회계 분기와 어긋난다(알려진 한계).
- `company` 탭: 종목당 한 행 `(code, updated, json)`. 표는 `{k:[열...], d:[[...]]}` 꼴. **셀 한도 50,000자** —
  넘치면 사업 설명과 컨센서스 이력부터 줄인다(`MAX_CELL`).
- 시트 전체 한도 1,000만 셀이지만 **칸 수가 많으면 구글이 파일을 여는 데 오래 걸린다** — 620만 칸일 때 몇 분 쉰 뒤 첫 읽기 11~14초.
  그래서 2026-12-15에 `price_m`·`dart_q`·`dart_y`(여기까지 132만 칸)와 `naver_fin`을 종목당 한 줄로 묶어 84만 칸으로 줄였다 — 132만 칸일 때 40분·7분 쉰 뒤 첫 읽기 4.6초·3.7초, 84만 칸일 때 4.4초·4.5초로 같았다 — 칸을 더 줄여도 이득이 없다(누가 앱을 열어 두면 깨어 있어 0.5초로 나오니 잴 때 30분 넘게 쉴 것)(`store.PACKED`, 실제 탭 이름 `{탭}_c`,
  열 code·json). 코드는 예전처럼 `st.read("price_m")`로 dict 목록을 주고받는다. append는 줄을 덧붙이고, 12,000줄을 넘으면 다시 모은다.
  묶은 탭엔 upsert·read_cols·read_where를 못 쓴다. SCHEMA 열은 끝에만 더할 것(json이 순서로 저장된다). 줄이 많아질 새 탭은 PACKED에 넣을 것.
  도구: `sheet.yml`(수동) → `tools/pack_sheet.py` list(칸 수)·pack(대조 뒤 교체)·drop(빈 탭)·probe(응답 시간).
- 종목코드는 시트에서 숫자로 읽힐 수 있다 → 프런트는 `pad()`로 6자리를 맞춘다. 코드 열은 문자열로 다룰 것.

### 수출실적 (`export` 탭, 2026-12-12)
- 관세청 '품목별 수출입실적(GW)' `apis.data.go.kr/1220000/Itemtrade/getItemtradeList`. 키는 data.go.kr 계정 키(stockapp2와 같음).
  조회 기간 1년 이내만, 응답의 집계 행(hsCode "-", year "총계")은 버린다(안 버리면 2배), 초당 한도 → 429면 쉬었다 다시.
- **국가 전체 품목 통계다 — 회사 실적이 아니다.** 화면에도 그렇게 적는다. 품목 ↔ 종목은 `trade_items.py`의 '관련 종목' 이름이
  종목명과 정확히 같을 때만 붙는다. build가 company JSON의 `X`({m, fx, it:[[품목, 테마, 백만달러[], 톤[], [HS코드…]]]}, 최근 96개월·8품목)로 넣고,
  화면이 월평균 원/달러로 억원 환산·달력 분기/4분기 누적/연도로 묶는다. 단가 = 금액 ÷ 중량(달러/kg).

### 사업정보 (`biz` 탭, 2026-12-12)
- 원문 한 건이 DART에서 **30초 안팎**(압축 400KB, 펼치면 6~10MB) — 그래서 단계로 나눠 시총 큰 순으로 며칠에 걸쳐 채운다.
  원문은 저장하지 않고 뽑은 것만 종목당 한 줄 JSON(≤49,000자, 넘치면 원문 표부터 줄임). src 열에 읽은 접수번호 — 같은 원문은 다시 받지 않는다.
- 배치는 큰 json 열을 통째로 읽지 않는다: `read_cols("biz", 4)`로 앞 열만, 바꿀 종목만 `read_where`.
- 부문별 매출: 사업보고서 '매출 및 수주상황'(없으면 '주요 제품')에서 기간 열(제N기·연도·당기/전기)이 2개 이상인 첫 표.
  **이번 누적 열은 `_pick_cur`로 고른다** — 첫 열이 아니라 가장 나중 제N기·연도(로보티즈는 왼쪽이 옛 해), 그 안에서 누적 우선. '제 28(당) 기' 표기도 기간이다.
  묶음마다 합계 줄이 있으면 합계 줄만, 수출·내수로만 갈리면 품목까지 합친다. 한 보고서에 같은 이름이 두 번 나오면 안 된다(화면이 이름으로 묶는다).
  제N기는 보고서 연도부터 거꾸로 매긴다. 부문 간 내부거래 포함(회사가 그렇게 적는다). 영업이익은 이 장에 없어 아직 없다.
- 지역별 매출(`regions`, v7): 지역이 줄인 표(`_reg_rows`)와 열인 표(`_reg_cols`, 공시 서식) 둘 다. 매출·수익이 표에 적힌 것만(비유동자산 표를 읽은 적이 있다),
  이름은 국내·해외로 맞추고 '해외' = 상세 지역 합이면 해외를 뺀다. **검산: 지역 합 = 부문 표의 합계**(2026-12-19, 8종목에서 대조 — 현대차는 부문 표에 금융이 없어 다르다).
  해석을 고칠 땐 `probe.yml` `deep=1`로 원문을 받아 로컬에서 다시 읽어 볼 것.
- 직원 현황(`em`, v8): 정기보고서 '직원 등 현황' 표(`biz.staff`) — [수, 여성, 급여 총액 억, 1인 평균 만원], 급여는 그 해 누적. 1·3분기 보고서엔 안 싣는 회사가 많아(삼성전자·현대차) 화면이 반기 간격으로 바꾼다.
  연도 보기는 예전처럼 company `E`(empSttus API). API를 분기로 더 부르지 않으려고 이미 받는 원문에서 뽑는다.
- **소계 빼기(v9, 2026-12-19):** 한 묶음에만 소계가 있으면(RFHIC: 제품 › 품목들·소계) 소계를 버리고 품목을 남긴다. 그래도 부문 합이 합계보다 2% 넘게 크면
  `_drop_sums`가 앞뒤 줄의 합과 같은 줄을 소계로 보고 뺀다(대한전선). 품목이 하나뿐이면 한 줄이라도 쓴다(한미반도체).
  지역 합이 부문 합계와 ±30%를 넘게 다르면 3% 안으로 맞는 표를 다시 찾고, 0.5~1.6배 밖이면 버린다. 국내와 '기타'뿐이면 기타 = 해외.
- `one`: 보고부문이 단일부문이라고 적은 보고서 → 부문별 영업이익이 없는 이유를 화면에 적는다(로보티즈·GST·클래시스·레인보우로보틱스).
- `bl`·`ut`·`gq`·`em`은 13건을 넘어도 옛 사업보고서(3년 간격) 값을 남긴다(`_KEEP_ANNUAL`, 연도 보기용). 분기 추이를 그릴 땐 화면이 `recentRun`으로 뗀다.
- 수주잔고: '기초' 열을 잡으면 추이가 일직선 → 기말 열. 합계 행 오타는 개별 합으로 대신(Stockapp에서 겪은 것들).
- 가동률: 머리에 '가동률'이 있는 표(삼성전자형)는 그 열을 읽는다. 머리에 없고 기간 열(제N기·연도)마다 %가 적힌 표(HS효성첨단소재형)는
  바로 앞 글에 '가동률'이 있거나 단위가 %이고 조금 앞 글에 '가동률'이 있을 때만, 이번 보고서 기간 열을 읽는다(`biz._util_by_period`, v5).
  시트에서 이 꼴로 빈 종목 수는 `sheet.yml` mode=util.
- 부문별 영업이익(`oq`, v3): '사업의 내용'에는 없어 **연결재무제표 주석의 영업부문 표**를 읽는다(`biz.seg_profit`). 꼴이 둘 —
  부문이 열(행에 매출·영업이익)이거나 부문이 행(열에 매출·영업이익). 당기·누적 열만, 합계·조정·내부 열은 버린다.
  부문 이름은 머리 칸에서 '부문'·'보고부문'·날짜를 뺀 첫 칸. 단일 부문 회사(예: SK하이닉스)는 표가 없다.
  **2023년 말부터의 XBRL 표**는 머리가 3~7줄이고 바깥 축 이름('기업 전체 총계'·'부문의 합계')이 겹겹이 붙는다 — `_AXIS`가 건너뛰고, 합계 열은 가장 안쪽 머리 칸으로 가린다.
  3개월/누적은 열(LG전자)이나 표(삼성전자 3분기)로 나뉜다 → 늘 누적. 매출은 총매출(부문 간 거래 포함) 우선 — 순매출은 일부 보고서에만 있어 섞으면 이익률이 틀어진다(현대차).
  이름이 바뀐 부문은 `_align`이 최신 이름으로 잇는다. 보고서는 13건을 보관해야(`merge(keep=13)`) 12개 분기가 나온다. 네이버처럼 부문 영업이익을 공시하지 않는 회사도 있다.
  **원문이 없는 보고서(2026-12-17):** `document.xml`이 상태 014를 주는 보고서가 있다 — [첨부정정]본(원래 보고서엔 있음)과 드물게 정정 없는 보고서(한화에어로 2026.03).
  `report_list`가 먼저 낸 접수번호를 `alt`에 두고 `parse_report`가 차례로 읽는다. 모두 없으면 `fnlttXbrl.xml`(공식 API)에서 부문 매출·영업이익만(`xbrl_segments`, 결과에 `part` — 먼저 둔 다른 값은 지우지 않는다).
  못 받은 것만 다시 찾게 하려면 `biz.FIX`를 올린다(읽은 보고서는 다시 안 받음). DART 홈페이지 뷰어(`dsaf001/main.do`·`report/viewer.do`)는 robots.txt가 막으니 쓰지 말 것.
  고칠 땐 probe.yml `deep=1`로 원문 13건을 아티팩트로 받아 로컬에서 `seg_profit`을 돌려 볼 것(DART는 한 건에 30초).
  probe.yml 입력 `seg=1`로 못 찾은 보고서의 표를 찍어 볼 수 있다.

### 스크리너 (`screen` 탭)
- **키 이름은 세 곳이 같아야 한다:** `stkler/screen.py`의 `COLS`·`row()`, `docs/screener.js`의 `M`. 하나만 바꾸면 필터가 조용히 빈다.
- TTM = 최근 4개 분기 합(DART). DART가 없으면 네이버 분기 4개, 그것도 없으면 네이버 최근 연간. 성장률은 1년 전 TTM과 비교.
- 기간 수익률은 **월말 종가** 대비 현재가(일봉을 저장하지 않는다). 1주 수익률이 없는 이유.
- 값이 없는 종목은 그 필터에서 빠진다(화면에 안내 문구).
- 필터 상태·내 필터는 localStorage(`scr:*`). 서버에 저장하지 않는다.

### 투자신호 (`stkler/signals.py`)
- **숫자로 확인되는 사실만.** "~할 수 있는가?" 같은 전망·해석·매수 권유 문구를 넣지 말 것(화면에도 '권유 아님' 안내).
- company JSON `CH`(컨센서스 이력)는 `[날짜, 기간, 영업이익, EPS, 목표가, 매출]` — 매출은 2026-12-14 끝에 붙였다. 앞 열 순서를 바꾸면 signals.py·화면이 깨진다.
  `SH`는 `[연도, 발행, 자기, 유통, 최대주주 지분율%]`, `HD`는 `{y, d:[[이름, 관계, 주식수, 지분율%]]}`.
  `P`는 `[월, 종가, 외국인 지분율, 거래량]`(거래량은 2026-12-14 끝에 붙임), `OY`는 own_y 표(임원 보수 원·자기주식 주·소액주주),
  `TG`는 `[[날짜, 증권사, 의견, 목표가, 작성일 주가]]`(최근 80건). naver_fin Q의 추정 행은 WiseReport 분기 컨센서스(frq=1, 추정 3분기).
- **own 탭 JSON**(화면이 종목 하나씩 읽는다, app.js `codeJson`): `mj [[YYYYMMDD, 보고자, 주식수, 지분율%, 증감%p, 사유]]`,
  `el [[YYYYMMDD, 보고자, 직위, 증감 주수, 보유 주수, 비율%]]`(최근 200건 — 거래 단가는 API에 없어 화면은 월말 종가로 금액을 어림),
  `td [[YYYYMMDD, 취득|처분|신탁계약, 주식수, 금액원, 시작, 종료, 목적, 접수번호]]`, `ct [[YYYYMMDD, 접수번호, 계약명, 상대, 억원, 매출액 대비%, 시작, 종료, 정정]]`.
  공급계약은 `biz.contract`가 공시 원문 표에서 읽는다(계약금액·매출액대비·계약상대·시작일·종료일).
- 서프라이즈는 같은 분기의 마지막 컨센서스(consensus_hist, 주 1회·올해와 내년 추정·2년 보관 — 2026-12-12 월 1회에서 바꿈) 영업이익과 실제 값의 차이 ±10% 이상.

### 시장심리 지수 (`insight.fear_greed`)
- 독자 지표(외부 지수를 베끼지 않는다). 구성 7개를 각각 최근 252거래일 백분위로 바꿔 평균, 3개 이상 있을 때만 값.
  모멘텀(코스피÷125일 평균), 가격 강도(52주 범위 내 위치), 변동성(20일, 역), 원/달러 20일 변화(역),
  상승 종목 비율(10일 평균), 52주 고가 근처 − 저가 근처 종목 비율, 외국인 10일 순매수.
- 시장 폭·신고가·외국인은 그날 스냅샷으로만 만들 수 있어 **운영 시작일부터 쌓인다**(과거 백필 불가).

### 공시 분류 (`insight.CATS`)
- 보고서명 키워드로 분류, **위에서부터 먼저 맞는 것**(투자위험 → IR → 실적 → 주주가치 → 자본구조 → 계약·투자 → 지분·이슈 → 기타).
  순서를 바꾸면 결과가 바뀐다. 예: '기한의이익상실'은 투자위험이 먼저 잡아야 한다.

---

## 외부 API에서 알아낸 것 (바꾸기 전에 읽을 것)

**네이버** (키 없음, 미국 러너에서도 동작)
- 시총순 목록 `m.stock.naver.com/api/stocks/marketValue/{KOSPI|KOSDAQ}?page&pageSize=100` — pageSize 100이 상한.
  받는 사이 순위가 바뀌어 경계 종목이 빠지므로 **두 번 받아 합친다**. `stockEndType == "stock"`만.
- 종목 요약 `/api/stock/{code}/integration` — totalInfos(PER·EPS·추정PER·PBR·배당·외국인·52주), consensusInfo(목표가·의견 1~5).
- 요약재무 `/api/stock/{code}/finance/{annual|quarter}` — 행 제목으로 찾는다(`FIN_ROWS`). 금액은 억원.
- 월봉 `api.stock.naver.com/chart/domestic/item/{code}/month?startDateTime&endDateTime`.
- 지수 일봉 `api.stock.naver.com/chart/domestic/index/{KOSPI|KOSDAQ}/day` — 2015년부터 한 번에 온다.
- 원/달러 `api.stock.naver.com/marketindex/exchange/FX_USDKRW/prices?page&pageSize=60` (페이지당 60일).
- 경제지표 묶음 `m.stock.naver.com/front-api/marketIndex/majors` (환율·국채·국내금리·기준금리·에너지·금속·해운).
- 업종 `m.stock.naver.com/api/stocks/industry` (79개) / `.../industry/{no}` (소속 종목).
- 리포트 `m.stock.naver.com/api/research/{company|industry}?page&pageSize=50`, 링크 `m.stock.naver.com/research/{kind}/{id}`.
- 뉴스 `m.stock.naver.com/front-api/news/category?category=mainnews&page&pageSize=20`
  (`/api/news/mainnews`는 HTML 오류 페이지를 준다). 링크 `n.news.naver.com/mnews/article/{officeId}/{articleId}`.
- 외국인 순매수(오늘만) `m.stock.naver.com/api/index/KOSPI/trend`.
- WiseReport(encparam) 스크래핑은 하지 않는다(자동화 정책상 막혔고, 10년 재무는 DART로 충분).
- **예외 — 컨센서스 3개년:** 네이버 모바일 API는 추정을 올해 한 해만 준다. 사용자의 Stockapp 가치평가가 쓰던
  `comp.wisereport.co.kr/company/ajax/c1050001_data.aspx?flag=2&cmp_cd={코드}&finGubun=MAIN&frq=0&sDT={YYYYMMDD}`
  (Referer `…/c1050001.aspx?cmp_cd=`, encparam 불필요)가 실적 4년 + 추정 3년을 억원으로 준다(`naver.consensus`).
  snapshot에서 목표주가가 있는 종목만 부르고, 연간 추정 행(naver_fin est)을 이것으로 바꾼다. NP는 지배순이익.
  consensus_hist에는 올해·내년 추정만 넣는다(셀 한도).

**DART** (`opendart.fss.or.kr`, 키 `DART_API_KEY`)
- status `000` 정상, `013` 데이터 없음(→ 빈 목록), `020` 한도 초과(→ `RateLimited`).
- `fnlttMultiAcnt`는 100개사를 한 번에 — 전 종목·분기 1개에 약 28회.
- `fnlttSinglAcntAll`(사업보고서)은 당기·전기·전전기 3개년을 준다 → 앵커 연도만 부른다.
- `list.json`은 corp_code 없이 부르면 **검색 기간 3개월 한도**. page_count 최대 100.
- `empSttus`(직원), `exctvSttus`(임원)는 사업보고서(11011) 기준. 최근 네 해(2026-12-12 두 해에서 늘림).

---

## 화면 (`docs/`)

- 라우팅은 해시: `#/` 홈, `#/watch`, `#/{코드}/{탭}/{하위}`(탭: summary·business·finance·fundamental·valuation·return·stock·consensus, 하위 탭은 app.js `SUBS` — 가치평가는 `valuation/sim`, 주주현황은 `return/holder`, 옛 `#/{코드}/sim`도 받는다), `#/screener`, `#/insight/{feed|disclosure|research|news|signal|sector|market}`,
  `#/surge` `#/flow` `#/inst`(수급·급증). 사이드바 `data-nav`와 `route()`의 `navKey`가 맞아야 현재 메뉴가 강조된다.
- 새 화면은 별도 파일에서 `window.STK_PAGES.이름 = async (ctx) => {}`로 등록하고 `index.html`에 스크립트를 넣는다.
  `ctx = {view, api, fmt, esc, LS, sub, css, echarts, charts, onAuth}`. 차트는 `ctx.charts`에 넣어야 화면 전환 때 정리된다.
- **로딩(v1.25):** 시트(당시 620만 칸)는 읽지 않으면 잠든다 — 2026-12-15 실측: 깨어 있으면 첫 바이트 0.2~0.4초, 4분 쉰 뒤엔 11~14초(1분은 괜찮음).
  범위 크기·동시 요청 수·batchGet은 차이가 없었다. 그래서 `copyFirst()`가 IndexedDB `stkler`(7일, 로그아웃·권한 없음이면 지움)의 사본을 먼저 그리고
  뒤에서 조용히(`quiet`, 진행률에 안 올림) 받아 달라졌으면 `redraw()`한다. 보는 동안은 `keepWarm()`이 1분마다 한 칸을 읽는다(마지막 조작 뒤 30분까지).
  사본이 없는 첫 읽기는 시트 칸 수를 줄여 4~5초가 됐다(아래 '데이터 규칙'). company 등 JSON 꼴을 바꿀 땐 옛 사본이 잠깐 그려질 수 있음을 생각할 것.
- **차트는 `EC.init`으로 만든다**(app.js, 별도 화면은 `ctx.echarts`가 이것): `legend.top: 0`이면 범례를 차트 밖 HTML(`.lgd`)로 그려 겹치지 않게 하고,
  ResizeObserver로 폭 변화에 맞춘다. 좁은 화면 규칙은 style.css 맨 끝 블록(860px) — 새 격자는 `minmax(min(Npx, 100%), 1fr)`로.
- **진행률·행 지도(v1.21):** `sheets()`는 본문을 조각마다 세며 읽어(`readCounted`) 위쪽 `#netbar`와 화면의 모든 `.loading`에 막대·%를 붙인다.
  분모는 지난번 크기(localStorage `stk:sz`, 키 = 탭!열 꼴), 처음엔 `NET_GUESS`. 종목별 탭(company·own·flow_s·biz)의 코드→행 지도는
  localStorage `stk:rows:{탭}`(3일)에 두고 `A{행}:{열}{행}`을 읽어 A열이 그 종목인지 확인한다 — 다르면 지도를 새로 받는다(`rowCell`).
  콘솔에서 `STK_DEBUG = true`면 읽기마다 걸린 ms·KB를 찍는다.
- 데이터 읽기는 `api(action)` 한 곳으로: `universe`, `company`, `screen`(세션 1회), `insight`(탭별 10분 캐시).
- 로컬 미리보기: `?local`이면 로그인 없이 `docs/local/*.json`을 읽는다(인사이트는 `insight_{탭}.json`).
- **수급·급증:** kosdaq-surge 페이지를 iframe으로 띄운다 — `…/kosdaq-surge/?embed=1&theme=dark|light#{flow|inst}`.
  kosdaq-surge 쪽이 `embed`면 머리글·화면 탭을 숨기고 `theme`로 테마를 맞춘다. 데이터는 그 리포 JSON 그대로 두고
  시트로 옮기지 않는다(공개 시세 데이터이고 하루 4번 갱신이라 시트보다 낫다). 같은 github.io 출처라 CORS 문제 없음.
- 종목 메모 기능은 사용자 요청으로 뺐다(2026-12-10). 다시 넣지 말 것. 기능맵의 메모(2026-12-15 사용자 요청)는 별개다 — 구현 요청을 적는 곳.
- 늦게 오는 데이터(own·flow_s)를 쓰는 카드는 `later(g, promise, draw)`로 자리를 먼저 만든다(격자 순서 유지). 별도 화면 ctx에는 `card·pieCard·section·yearly·monthlyValuation·universe()`도 들어 있다.
- **홈·관심기업·종목 소식(v1.17)** 은 새 데이터 없이 인사이트 탭(market·sector·disclosure·research·signal)과 screen을 다시 쓴다.
  관심기업 매수/매도 희망가는 localStorage `stk:wish`. 카드의 '복사' 단추는 `el._tsv()`(차트 카드) 또는 카드 안 표를 탭 구분 텍스트로 복사한다 —
  새 카드 함수를 만들면 `addCopy(el)`를 부를 것. 밴드는 `bandCard()` 하나로 그린다(PDR·POCFR·PFCFR은 연간 값을 다음 해 4월부터 반영).
- **가치평가(밴드) 탭** (`valuation.js`, 2026-12-11): 사용자가 Stkapp에서 쓰던 '가치평가 시뮬레이터'를 옮겼다(그쪽 코드는 사용자 것이라 로직을 그대로 따른다).
  - 평가방식 PER(지배순이익)·POR(영업이익)·PBR(지배자본)·PEG(순이익 × 전년 대비 성장률%) × 목표배수 → 올해·+1·+2년 목표가.
  - 밴드 = 보이는 기간 월말 배수 중 5~95% 구간의 최소~최대 4단계, 평균, 현재. 연도 지표는 12/28에 찍고 직선으로 잇는다.
    지표가 처음 양수인 해 앞은 자른다(앞을 평평하게 복사하면 밴드가 거짓말을 한다). 주가 축은 주가·목표·평균·현재 선에 맞춘다.
  - 연도: DART 연간 우선, 없으면 네이버. 추정은 컨센서스 3개년(올해~+2년, 아래 WiseReport 컨센서스). 커버리지가 없는 종목만 빈 줄을 만들어 사용자가 채운다.
    고친 값은 localStorage `stk:val:est:{코드}`(서버 저장 없음). 평가방식·배수·기간도 localStorage `stk:val:*`.
  - 주가는 월봉(일봉을 저장하지 않는다) + 현재가. **EV/EBITDA는 뺐다** — 감가상각비·순차입금이 시트에 없다.

---

## 버전 이력 규칙

- 앱 사이드바 위의 `vX.Y` 단추가 `docs/changelog.json`을 연다. 새 버전이 나오면 단추에 빨간 점(localStorage `stk:ver-seen`).
- **기능·화면을 바꾸면 커밋 전에 맨 위에 새 버전을 추가할 것** — `{ "v": "1.6", "d": "YYYY-MM-DD", "items": ["…"] }`, 최신이 처음.
  작은 수정은 부 버전(1.5 → 1.6), 큰 개편은 주 버전. 사용자 입장의 변화를 한국어 한두 문장으로. 내부 리팩터링·데이터만 바뀐 건 넣지 않는다.

---

## 로컬 실행

```powershell
pip install -r requirements.txt
python batch.py --codes 005930,000660 --steps universe,snapshot,prices,build   # local_db/*.csv (STORE 기본 local)
python tools/export_local.py                                                   # docs/local/*.json
python -m http.server 8000 --directory docs                                    # http://localhost:8000/?local
```

- DART 키는 GitHub 시크릿에만 있다. 로컬에서 DART 단계를 돌리려면 `$env:DART_API_KEY`를 직접 넣는다.
  공시(disclosure) 같은 DART 단계는 Actions에서 확인한다(`gh workflow run insight.yml`).
- `local_db/`, `docs/local/`은 커밋하지 않는다(.gitignore).
- 파일은 LF로 쓴다(Python은 `newline="\n"`).
- 브라우저 캐시 때문에 고친 JS가 안 보이면 `?r=숫자`를 붙여 연다.
- **배포 자동 반영(app.js '새 배포 자동 반영'):** Pages는 모든 파일을 10분 캐시하고 배포마다 Last-Modified가 바뀐다.
  `HEAD index.html`(no-store)의 시각이 `document.lastModified`보다 새로우면 페이지가 쓰는 같은 출처 파일을
  `fetch(cache:"reload")`로 다시 받아 캐시를 갈아 끼우고 새로고침한다. 열 때·탭으로 돌아올 때는 자동, 보는 중엔 10분마다
  확인해 '지금 적용' 안내. 되풀이 방지 `sessionStorage stk:updated-to`. 새 JS/CSS 파일은 index.html의 태그로 넣어야 대상에 든다.

---

## 확인할 곳

- 실행 기록: https://github.com/shinkiyeol9814-droid/stkler/actions — 단계마다 "단계: 건수"와 걸린 초가 찍힌다.
  `!! 단계 실패:`가 있으면 그 단계만 실패한 것(다음 단계는 돌았다).
- `docs/status.json`: 마지막 새벽 배치 시각과 요약.
- `python tools/check_night.py [--sheet] [--date YYYY-MM-DD]`: 새벽 배치 점검(읽기만, gh 로그인 필요). 단계 누락·실패·종목 수 부족·수출 호출 실패·낮 갱신·사이트를 보고 '판정'을 찍는다.
  사용자 PC의 Claude 예약 작업 `stkler-batch-check`가 매일 아침 부른다. 단계를 더하면 `STEPS`도 고칠 것.
- GCP 콘솔(프로젝트 `stkbutler`) → Google 인증 플랫폼: 게시 상태·사용자 수(100명 한도).
- Pages 설정: Settings → Pages (main `/docs`).
