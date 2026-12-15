// 배포 설정 — 비밀값이 아니다(공개돼도 된다).
// 실제 접근 제어는 구글이 한다: 데이터 시트에 '뷰어'로 공유된 계정만 Sheets API로 읽을 수 있다.
window.STK_CONFIG = {
  // Google Cloud 프로젝트 stkbutler → OAuth 클라이언트 'stkbutler-web'
  GOOGLE_CLIENT_ID: "564360495264-alfmol6esk5l7jst999mrirrv7em5d63.apps.googleusercontent.com",
  // 데이터 구글시트 ID (docs.google.com/spreadsheets/d/<이 부분>/edit)
  SHEET_ID: "1Tr4rqxK_NXzPxQA257FwqL053rIiRJITvw1kEsc6Pz4",
  // 화면용 시트 ID — 앱이 읽는 탭만 있는 작은 시트. 비우면 위 시트를 읽는다(리포 변수 VIEW_SHEET_ID와 같이 바꿀 것)
  VIEW_SHEET_ID: "",
};

// 로컬 개발: http://localhost:8000/?local 로 열면 로그인 없이 docs/local/*.json을 읽는다
// (python tools/export_local.py 로 local_db → docs/local 생성. docs/local은 커밋하지 않는다)
if (location.search.includes("local") && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  window.STK_CONFIG.API_URL = "local";
  if (location.search.includes("surge=local")) window.STK_CONFIG.SURGE_URL = "http://localhost:8011/";   // kosdaq-surge/docs를 8011에 띄운 경우
}
