# AGENTS.md

AI 코딩 에이전트용 메모. 설정·구조는 README.md 참고.

- **공개 리포.** 비밀값(DART 키, 서비스계정 JSON, 시트 ID)·수집 데이터를 커밋하지 말 것. 데이터는 구글시트에만 둔다.
  `docs/status.json`(배치 실행 시각·건수)만 예외 — 예약 워크플로가 60일 무커밋으로 멈추지 않게 하는 용도.
- 화면 디자인·코드는 독자적으로 작성한다. 참고한 상용 서비스(butler.works)의 코드·로고·문구·브랜딩을 가져오지 말 것.
- 색: 상승 빨강 `--up`, 하락 파랑 `--down` (한국 관례). 차트는 축 하나만(단위가 다른 값은 카드를 나눈다).
- 프런트엔드는 빌드 도구 없는 순수 HTML/CSS/JS + ECharts(CDN). 데이터는 로그인한 사용자의 읽기 전용 토큰으로 Sheets API를 직접 읽는다(company 탭 A열로 행을 찾고 C열 JSON 한 칸). 회사망에서 script.google.com이 막혀 Apps Script는 쓰지 않는다.
- 금액 단위: 시트 원본은 DART=원, 네이버=억원. 화면용 묶음(company 탭)은 모두 억원.
- 분기 손익은 보고서 값 그대로(1~3분기 = 3개월), 4분기 = 연간 − 3분기 누적(butler/build.py).
- 12월 결산이 아닌 회사는 분기 라벨이 실제 회계 분기와 어긋난다(알려진 한계).
- 자매 프로젝트: `kosdaq-surge`(같은 계정, 공개). 나중에 합칠 수 있게 Python 3.12·requests 기반, GitHub Actions + Pages 구조를 맞췄다.
- 화면 구성: app.js(라우터·기업 화면) + screener.js·insight.js(`window.STK_PAGES`에 등록). 스크리너 지표 키는 butler/screen.py COLS와 screener.js의 M이 같아야 한다.
- 수급·급증 메뉴는 kosdaq-surge 페이지를 iframe(`?embed=1&theme=dark|light`)으로 띄운다. 그 데이터를 시트로 옮기지 않는다.
- 투자신호는 숫자로 확인되는 사실만(butler/signals.py). 전망·권유 문구를 넣지 않는다.
- 새벽 배치(nightly.yml)와 낮 인사이트(insight.yml)는 concurrency 그룹 `sheet-writer`로 한 번에 하나만 시트를 쓴다.
