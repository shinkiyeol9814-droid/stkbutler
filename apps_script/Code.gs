/**
 * StkButler 데이터 API — 구글시트에 붙은(컨테이너 바인딩) Apps Script 웹앱.
 *
 * 화면(GitHub Pages)이 구글 로그인으로 받은 ID 토큰을 보내면
 *   1) 구글에 토큰을 확인하고(발급 대상 = 우리 OAuth 클라이언트 ID인지)
 *   2) users 탭에 등록되고 active인 이메일인지 본 뒤에만
 * 데이터를 돌려준다. 시트 자체는 비공개로 둔다.
 *
 * 설정: 프로젝트 설정 → 스크립트 속성 → CLIENT_ID = <OAuth 웹 클라이언트 ID>
 * 배포: 배포 → 새 배포 → 웹 앱 / 실행: 나 / 액세스: 모든 사용자
 */

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents || '{}');
    var user = verify_(req.token);
    switch (req.action) {
      case 'me':       out = { ok: true, user: user }; break;
      case 'universe': out = { ok: true, data: universe_() }; break;
      case 'company':  out = { ok: true, data: company_(String(req.code || '')) }; break;
      case 'meta':     out = { ok: true, data: meta_() }; break;
      default:         out = { ok: false, error: 'unknown action' };
    }
  } catch (err) {
    out = { ok: false, error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('StkButler API').setMimeType(ContentService.MimeType.TEXT);
}

// ------------------------------------------------------------------ 인증
function verify_(token) {
  if (!token) throw new Error('auth: no token');
  var cache = CacheService.getScriptCache();
  var ck = 'tok:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  var hit = cache.get(ck);
  if (hit) return JSON.parse(hit);

  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
                              { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('auth: invalid token');
  var t = JSON.parse(res.getContentText());
  var clientId = PropertiesService.getScriptProperties().getProperty('CLIENT_ID');
  if (t.aud !== clientId) throw new Error('auth: wrong audience');
  if (String(t.email_verified) !== 'true') throw new Error('auth: email not verified');
  if (Number(t.exp) * 1000 < Date.now()) throw new Error('auth: expired');

  var email = String(t.email).toLowerCase();
  var allowed = allowedUsers_();
  if (!allowed[email]) throw new Error('auth: not allowed (' + email + ')');

  var user = { email: email, name: allowed[email].name || t.name || email };
  var ttl = Math.max(60, Math.min(3000, Number(t.exp) - Math.floor(Date.now() / 1000) - 30));
  cache.put(ck, JSON.stringify(user), ttl);
  return user;
}

function allowedUsers_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('users');
  if (hit) return JSON.parse(hit);
  var vals = sheet_('users').getDataRange().getValues();
  var out = {};
  for (var i = 1; i < vals.length; i++) {
    var email = String(vals[i][0] || '').trim().toLowerCase();
    var active = String(vals[i][2] || '').trim().toUpperCase();
    if (email && (active === 'Y' || active === 'TRUE' || active === '1')) out[email] = { name: vals[i][1] };
  }
  cache.put('users', JSON.stringify(out), 300);   // 사용자 추가·차단은 5분 안에 반영
  return out;
}

// ------------------------------------------------------------------ 데이터
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('sheet not found: ' + name);
  return sh;
}

/** 검색용 종목 목록 [[code, name, market, mktcap(억원)], ...] — 시총순. 6시간 캐시. */
function universe_() {
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get('uni:n') || 0);
  if (n) {
    var parts = cache.getAll(range_(n).map(function (i) { return 'uni:' + i; }));
    var s = range_(n).map(function (i) { return parts['uni:' + i] || ''; }).join('');
    if (s) return JSON.parse(s);
  }
  var vals = sheet_('universe').getDataRange().getValues();
  var h = vals[0], ci = h.indexOf('code'), ni = h.indexOf('name'), mi = h.indexOf('market'), ki = h.indexOf('mktcap');
  var rows = [];
  for (var i = 1; i < vals.length; i++) {
    if (!vals[i][ci]) continue;
    rows.push([String(vals[i][ci]).padStart(6, '0'), vals[i][ni], vals[i][mi], Math.round(Number(vals[i][ki] || 0) / 1e8)]);
  }
  var str = JSON.stringify(rows), size = 90000, chunks = {};
  var cnt = Math.ceil(str.length / size);
  for (var j = 0; j < cnt; j++) chunks['uni:' + j] = str.substr(j * size, size);
  chunks['uni:n'] = String(cnt);
  cache.putAll(chunks, 21600);
  return rows;
}

function range_(n) { var a = []; for (var i = 0; i < n; i++) a.push(i); return a; }

/** 종목 묶음 JSON(문자열 그대로) — company 탭에서 code 한 행. */
function company_(code) {
  if (!/^[0-9A-Z]{6}$/.test(code)) throw new Error('bad code');
  var sh = sheet_('company');
  var cell = sh.getRange('A:A').createTextFinder(code).matchEntireCell(true).findNext();
  if (!cell) {          // 시트가 숫자로 저장해 앞자리 0이 빠진 경우
    cell = sh.getRange('A:A').createTextFinder(String(Number(code))).matchEntireCell(true).findNext();
  }
  if (!cell) return null;
  return JSON.parse(sh.getRange(cell.getRow(), 3).getValue());
}

function meta_() {
  var vals = sheet_('meta').getDataRange().getValues(), out = {};
  for (var i = 1; i < vals.length; i++) if (vals[i][0] === 'last_run') out.last_run = JSON.parse(vals[i][1]);
  return out;
}
