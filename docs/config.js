// 배포 설정 — 비밀값이 아니다(공개돼도 된다). 실제 차단은 Apps Script가 users 탭으로 한다.
window.STK_CONFIG = {
  // Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID (웹 애플리케이션)
  GOOGLE_CLIENT_ID: "",
  // Apps Script 웹앱 배포 URL (https://script.google.com/macros/s/.../exec)
  API_URL: "",
};

// 로컬 개발: http://localhost:8000/?local 로 열면 로그인 없이 docs/local/*.json을 읽는다
// (python tools/export_local.py 로 local_db → docs/local 생성. docs/local은 커밋하지 않는다)
if (location.search.includes("local") && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  window.STK_CONFIG.API_URL = "local";
}
