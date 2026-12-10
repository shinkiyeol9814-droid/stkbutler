# StkButler

종목을 검색하면 **사업정보 · 재무정보 · 펀더멘탈 · 밸류에이션 · 주주환원 · 주식정보 · 컨센서스**를 차트로 보여 주는 개인용 기업분석 사이트.
허용된 구글 계정만 들어올 수 있다.

```
 새벽 03:00 KST  GitHub Actions ──▶ 네이버 금융(시세·컨센서스·월봉)  ─┐
                  (batch.py)   ──▶ DART OpenAPI(10년 재무·배당·개요) ─┴─▶ 구글시트(비공개, DB)
                                                                              │
 브라우저 ── GitHub Pages(docs/, 코드만 공개) ── 구글 로그인 ID토큰 ──▶ Apps Script 웹앱
                                                                   (users 탭 허용 목록 확인 후 데이터 응답)
```

- 리포는 **공개**지만 데이터는 리포에 없다. 데이터는 비공개 구글시트에만 있고, Apps Script가 로그인·허용 목록을 확인한 뒤에만 내려준다.
- 과거 재무는 바뀌지 않으므로 배치는 **없는 것만** 받는다. 첫 백필(DART 하루 20,000회 한도)은 2~3일에 나뉘어 채워지고, 그 뒤로는 몇 분이면 끝난다.

## 처음 설정 (한 번만)

| # | 할 일 | 어디서 |
|---|---|---|
| 1 | **DART 인증키** 발급 (무료) | https://opendart.fss.or.kr → 인증키 신청 |
| 2 | **구글시트** 새로 만들기 → URL의 `/d/<SHEET_ID>/` 복사 | Google Drive |
| 3 | **GCP 프로젝트** 만들고 *Google Sheets API* 사용 설정 | https://console.cloud.google.com |
| 4 | **서비스 계정** 만들기 → 키(JSON) 다운로드 → 시트를 그 서비스 계정 이메일에 **편집자**로 공유 | GCP → IAM → 서비스 계정 |
| 5 | **OAuth 클라이언트 ID**(웹 애플리케이션) 만들기. 승인된 JavaScript 원본: `https://shinkiyeol9814-droid.github.io`, `http://localhost:8000` | GCP → API 및 서비스 → 사용자 인증 정보 (동의 화면은 '외부'·테스트 모드면 충분) |
| 6 | 시트에서 **확장 프로그램 → Apps Script** → `apps_script/Code.gs`, `appsscript.json` 내용 붙여넣기 → 프로젝트 설정의 스크립트 속성 `CLIENT_ID` = 5번 ID → **배포 → 웹 앱**(실행: 나, 액세스: 모든 사용자) → URL 복사 | Apps Script |
| 7 | `docs/config.js`에 `GOOGLE_CLIENT_ID`(5번), `API_URL`(6번) 넣고 커밋 | 이 리포 |
| 8 | 리포 **Settings → Secrets → Actions**에 `GCP_SA_JSON`(4번 JSON 전체), `SHEET_ID`(2번), `DART_API_KEY`(1번) | GitHub |
| 9 | 시트 `users` 탭에 허용할 사람 추가: `email` · `name` · `active(Y)` | 구글시트 |
| 10 | **Actions → Nightly batch → Run workflow** 로 첫 실행 | GitHub |

`users` 탭은 첫 배치 때 자동으로 만들어진다(없으면 직접 만들어도 된다). 사람 추가·차단은 5분 안에 반영된다.

## 시트 구조

| 탭 | 내용 | 갱신 |
|---|---|---|
| users | 허용 이메일 | 수동 |
| universe | 종목 목록(코스피·코스닥, 시총순) + DART 고유번호 | 매일 전체 |
| snapshot | 현재가·PER·PBR·EPS·BPS·추정PER·배당·외국인·목표주가·투자의견 | 매일 전체 |
| naver_fin | 네이버 요약재무(연간 3~4년+추정, 분기 5개+추정) | 매일 전체 |
| price_m | 월봉 종가·외국인 보유율 (2015~) | 지난달까지 빠진 달만 추가 |
| dart_q | 분기 주요계정(매출·영업이익·순이익·자산·부채·자본…) | 새 분기만 추가 |
| dart_y | 연간 전체 재무제표(매출원가·판관비·지배순이익·현금흐름·CAPEX·배당금 지급·자사주 매입) | 새 연도만 추가 |
| dividend | 주당배당금·배당성향·배당수익률·배당총액 | 새 연도만 추가 |
| company_info | 대표·설립일·홈페이지·주소·업종코드·발행/자기주식수·사업 설명 | 없는 종목만 |
| consensus_hist | 추정치·목표주가 월별 기록 | 매달 1회 추가 |
| company | 화면용 종목별 JSON 묶음(위 탭에서 파생) | 매일 다시 만듦 |
| meta | 배치 진행 상태 | 자동 |

예상 크기: 전 종목 10년 기준 약 600만 셀(구글시트 한도 1,000만 셀).

## 로컬에서 시험

```powershell
pip install -r requirements.txt
$env:DART_API_KEY = "<키>"   # 없으면 네이버 데이터만
python batch.py --codes 005930,000660 --steps all     # local_db/*.csv 에 저장 (STORE 기본값 local)
python tools/export_local.py                          # docs/local/*.json
python -m http.server 8000 --directory docs           # http://localhost:8000/?local
```

`local_db/`, `docs/local/`은 커밋하지 않는다.
