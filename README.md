# StkButler

종목을 검색하면 **사업정보 · 재무정보 · 펀더멘탈 · 밸류에이션 · 주주환원 · 주식정보 · 컨센서스**를 차트로 보여 주는 개인용 기업분석 사이트.
데이터 시트를 공유받은 구글 계정만 볼 수 있다.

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
| 로그인용 OAuth 클라이언트 | `stkbutler-web` (승인된 원본: github.io, localhost:8000) — 동의 화면 *테스트 중* |
| GitHub 시크릿 | `GCP_SA_JSON`, `SHEET_ID`, `DART_API_KEY`(직접 발급 후 등록) |

## 사용자 추가 (두 군데)

1. 구글시트 **공유 → 뷰어**로 그 사람의 구글 계정 추가
2. GCP 콘솔 → Google 인증 플랫폼 → **대상 → 테스트 사용자**에 같은 이메일 추가
   (동의 화면이 '테스트 중'인 동안만 필요. 최대 100명.)

차단은 1번에서 공유를 빼면 된다. 처음 로그인하면 '확인되지 않은 앱' 경고가 나오는데, 우리 앱이므로 *계속*을 누르면 된다.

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
