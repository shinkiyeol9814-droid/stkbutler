# StkButler

종목을 검색하면 **사업정보 · 재무정보 · 펀더멘탈 · 밸류에이션 · 주주환원 · 주식정보 · 컨센서스**를 차트로 보여 주는 개인용 기업분석 사이트.
데이터 시트를 공유받은 구글 계정만 볼 수 있다. 기본 다크 모드(사이드바 아래에서 라이트 전환).

좌측 메뉴
- **기업 분석**: 홈(시총 상위) · 관심기업 · **스크리너**(8개 분류 약 65개 필터, 필터 묶음 저장, CSV) · 최근 본 종목
- **인사이트**: 피드 · 공시·IR(DART, 분류별) · 리포트(기업·산업) · 뉴스 · 투자신호(규칙 기반 사실) · 업종 · 시장(시장심리 지수·경제지표)
- **수급 · 급증**: [kosdaq-surge](https://github.com/shinkiyeol9814-droid/kosdaq-surge) 화면을 임베드(`?embed=1&theme=`). 데이터는 그 리포 JSON 그대로

```
 새벽 03:00 KST  GitHub Actions ──▶ 네이버 금융(시세·컨센서스·월봉)  ─┐
                  (batch.py)   ──▶ DART OpenAPI(10년 재무·배당·개요) ─┴─▶ 구글시트(비공개, DB)
                                       서비스 계정으로 쓰기                      ▲
 브라우저 ── GitHub Pages(docs/, 코드만 공개) ── 구글 로그인(읽기 전용 토큰) ──┘ Sheets API로 직접 읽기
```

- 리포는 **공개**지만 데이터는 리포에 없다. 데이터는 비공개 구글시트에만 있다.
- **접근 제어 = 시트 공유 목록.** 시트에 *뷰어*로 공유된 구글 계정만 읽을 수 있다(구글이 막는다). 서버가 없다.
  - 회사망에서 script.google.com이 막혀 있어 Apps Script 웹앱 방식은 쓰지 않는다.
- 과거 재무는 바뀌지 않으므로 배치는 **없는 것만** 받는다. 첫 백필(DART 하루 20,000회 한도)은 2~3일에 나뉘어 채워지고, 그 뒤로는 몇 분이면 끝난다.

## 설정 현황

| 항목 | 값 / 상태 |
|---|---|
| 데이터 시트 | `StkButler_DB` (ID는 `docs/config.js`) |
| GCP 프로젝트 | `stkbutler` — Google Sheets API 사용 |
| 배치용 서비스 계정 | `stkbutler-batch@stkbutler.iam.gserviceaccount.com` (시트 편집자) |
| 로그인용 OAuth 클라이언트 | `stkbutler-web` (승인된 원본: github.io, localhost:8000) — 동의 화면 *게시됨*, 개인정보처리방침 `docs/privacy.html` |
| GitHub 시크릿 | `GCP_SA_JSON`, `SHEET_ID`, `DART_API_KEY`(직접 발급 후 등록), `DATA_GO_KR_KEY`(data.go.kr 관세청 품목별 수출입실적 — 없으면 수출 단계만 건너뜀) |
| 정기 실행 | cron-job.org 잡 `stkbutler_tick` → `repository_dispatch`(tick) → `scheduler.yml` (아래) |

## 정기 실행 (cron-job.org)

GitHub 자체 예약 실행은 몇 시간씩 늦거나 빠진다(2026-12-10 새벽 배치가 발화하지 않음). 그래서 cron-job.org가 깨운다.

| 항목 | 값 |
|---|---|
| URL · 방식 | `POST https://api.github.com/repos/shinkiyeol9814-droid/stkbutler/dispatches` |
| 본문 | `{"event_type": "tick"}` |
| 헤더 | `Accept: application/vnd.github+json`, `Authorization: Bearer <fine-grained 토큰, Contents: Read and write>` |
| 일정 | 매일, Asia/Seoul, 시 3·8·12·16·19 × 분 0·30 |

`scheduler.yml`이 시각을 보고 매일 03:00 → 새벽 배치(nightly), 평일 08:30·12:30·16:30·19:30 → 인사이트만 실행한다.
나머지 tick은 아무것도 하지 않는다. 토큰은 cron-job.org에만 둔다.

## 사용자 추가 (요청 → 승인)

1. 새 사용자가 사이트에서 구글 로그인 → "접근 권한이 없습니다"와 함께 **접근 요청하기** 버튼이 보인다.
2. 버튼이 데이터 시트를 열고, 사용자가 구글 기본 기능인 **액세스 요청**을 누른다.
3. 시트 소유자에게 요청 메일이 온다 → 메일에서 **뷰어**로 공유하면 끝. 사용자는 새로고침하면 바로 쓴다.

차단은 시트 공유에서 그 사람을 빼면 된다. 직접 추가하려면 시트 **공유 → 뷰어**로 이메일을 넣는다.
로그인 앱은 *게시(프로덕션)* 상태라 테스트 사용자 등록이 필요 없다. 구글 심사를 받지 않은 앱이라 첫 로그인 때
'확인되지 않은 앱' 경고가 나오고(고급 → 계속), 이용자는 최대 100명이다.

## DART 인증키

https://opendart.fss.or.kr → 인증키 신청(무료) → 리포 Settings → Secrets → Actions에 `DART_API_KEY`.
없으면 배치는 네이버 데이터만 채운다(재무 3~4년).

## 시트 구조

| 탭 | 내용 | 갱신 |
|---|---|---|
| universe | 종목 목록(코스피·코스닥, 시총순) + DART 고유번호 | 매일 전체 |
| snapshot | 현재가·PER·PBR·EPS·BPS·추정PER·배당·외국인·목표주가·투자의견 | 매일 전체 |
| naver_fin | 네이버 요약재무(연간 3~4년+추정, 분기 5개+추정) | 매일 전체 |
| price_m | 월봉 종가·외국인 보유율 (2015~) | 지난달까지 빠진 달만 추가 |
| dart_q | 분기 주요계정(매출·영업이익·순이익·자산·부채·자본…) | 새 분기만 추가 |
| dart_y | 연간 전체 재무제표(매출원가·판관비·지배순이익·현금흐름·CAPEX·배당금 지급·자사주 매입) | 새 연도만 추가 |
| dividend | 주당배당금·배당성향·배당수익률·배당총액 | 새 연도만 추가 |
| company_info | 대표·설립일·홈페이지·주소·업종코드·발행/자기주식수·사업 설명 | 없는 종목만 |
| consensus_hist | 추정치·목표주가 주별 기록 | 매주 1회 추가, 2년 보관 |
| employee | DART 직원·임원 현황(최근 네 해) | 없는 것만 |
| company | 화면용 종목별 JSON 묶음(위 탭에서 파생) | 매일 다시 만듦 |
| export | 관세청 품목별 수출(HS 10자리 × 월, 달러·kg) — 관련 종목 화면의 '수출 실적' | 최근 13개월만 다시 받음 |
| biz | 사업정보(정기보고서 원문에서 뽑은 부문별 매출·수주잔고·가동률·표), 종목당 한 줄 | 새 정기보고서만 추가 |
| screen | 스크리너 지표(종목당 한 행: TTM 손익·성장률·밸류·배당·수익률·컨센서스·직원·업종) | 매일 다시 만듦 |
| signal | 투자신호(분기 최대 이익·흑자전환·서프라이즈·연속 증배·신고가 근접 등) | 매일 다시 만듦 |
| disclosure | 상장사 공시 최근 30일 + 분류 | 새벽 + 평일 낮 4회(insight.yml) |
| research · news | 증권사 리포트 90일 · 주요 뉴스 3일 | 〃 |
| sector · industry | 네이버 업종 수익률 · 종목→업종 | 〃 |
| market · econ | 코스피·코스닥·환율 일별 + 시장심리 지수(독자 계산) · 경제지표 현재값 | 〃 |
| meta | 배치 진행 상태 | 자동 |

예상 크기: 전 종목 10년 기준 약 650만 셀(구글시트 한도 1,000만 셀). price_m이 가장 크다.

시장심리 지수: 모멘텀(코스피÷125일 평균)·가격 강도(52주 범위 내 위치)·변동성(역)·원/달러 20일 변화(역)·상승 종목 비율·
신고가−신저가 종목 비율·외국인 10일 순매수를 각각 최근 1년 백분위로 바꿔 평균한다. 시장 폭·외국인은 운영 시작일부터 쌓인다.

## 로컬에서 시험

```powershell
pip install -r requirements.txt
$env:DART_API_KEY = "<키>"   # 없으면 네이버 데이터만
python batch.py --codes 005930,000660 --steps all     # local_db/*.csv 에 저장 (STORE 기본값 local)
python tools/export_local.py                          # docs/local/*.json
python -m http.server 8000 --directory docs           # http://localhost:8000/?local
```

`local_db/`, `docs/local/`은 커밋하지 않는다.
