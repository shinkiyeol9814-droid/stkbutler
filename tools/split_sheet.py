"""화면용 시트 나누기 — split.yml이 부른다.

copy  : 원본 시트의 화면용 탭(store.VIEW_TABS)을 새 시트로 복사하고 다시 읽어 대조한다. 원본은 건드리지 않는다.
        새 시트에 이미 내용이 있는 탭은 건너뛴다. --force면 덮어쓴다(앱이 이미 새 시트를 쓰고 있으면 거부).
probe : 두 시트를 쉬게 한 뒤 첫 응답까지 걸린 시간을 잰다(읽기만).
"""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from stkler.store import SCHEMA, VIEW_TABS, _col, _env  # noqa: E402

PAUSE = 1.1        # 분당 60회 한도


def trim(rows):
    """구글은 줄 끝·표 끝의 빈칸을 빼고 준다 → 대조할 때 맞춘다."""
    out = []
    for r in rows:
        r = list(r)
        while r and r[-1] in ("", None):
            r.pop()
        out.append(r)
    while out and not out[-1]:
        out.pop()
    return out


def read(w, step):
    out = []
    for i in range(1, w.row_count + 1, step):
        j = min(i + step - 1, w.row_count)
        got = w.get(f"A{i}:{_col(w.col_count)}{j}", value_render_option="UNFORMATTED_VALUE")
        got = [list(r) for r in got]
        out += got + [[]] * (j - i + 1 - len(got))
        time.sleep(PAUSE)
    return trim(out)


def copy(src, dst, force):
    old, new = ({w.title: w for w in s.worksheets()} for s in (src, dst))
    bad = []
    for t in VIEW_TABS:
        if t not in old:
            print(f"{t}: 원본에 없음 — 건너뜀")
            continue
        if t in new and not force and new[t].row_count > 1 and trim(new[t].get("A2:A2")):
            print(f"{t}: 이미 있음 — 건너뜀")
            continue
        step = 150 if "json" in SCHEMA[t] else 5000      # JSON 탭은 한 줄이 수만 자
        rows = read(old[t], step)
        n, m = max(len(rows), 2), max([len(r) for r in rows] + [len(SCHEMA[t])])
        if t in new:
            w = new[t]
            w.clear()
            w.resize(rows=n, cols=m)
        else:
            w = dst.add_worksheet(title=t, rows=n, cols=m)
        for i in range(0, len(rows), step):
            w.update([r + [""] * (m - len(r)) for r in rows[i:i + step]], f"A{i + 1}", value_input_option="RAW")
            time.sleep(PAUSE)
        ok = read(w, step) == rows
        size = sum(len(str(v)) for r in rows for v in r) / 1e6
        print(f"{t}: {len(rows)}줄 x {m} · {size:.1f}M자 · {'대조 일치' if ok else '!! 다름'}", flush=True)
        if not ok:
            bad.append(t)
    if bad:
        sys.exit(f"대조 실패: {', '.join(bad)}")


def probe(info, ids):
    import requests
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account
    cred = service_account.Credentials.from_service_account_info(
        info, scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"])

    def hit(sid, rng):
        if not cred.valid:
            cred.refresh(Request())
        t = time.time()
        r = requests.get(f"https://sheets.googleapis.com/v4/spreadsheets/{sid}/values/{rng}?valueRenderOption=UNFORMATTED_VALUE",
                         headers={"Authorization": f"Bearer {cred.token}"}, timeout=180)
        return f"{time.time() - t:6.2f}s({r.status_code})"

    for gap in (300, 420, 600):
        time.sleep(gap)
        for name, sid in ids:
            print(f"{gap}초 쉰 뒤 {name}: 첫 읽기 {hit(sid, 'company!A40:C40')} · 바로 다음 {hit(sid, 'company!A41:C41')}", flush=True)


def main():
    mode, force = sys.argv[1], "--force" in sys.argv
    sid, vid = _env("SHEET_ID"), _env("VIEW_SHEET_ID")
    if not vid or vid == sid:
        sys.exit("VIEW_SHEET_ID(화면용 시트 ID)가 없거나 원본과 같습니다")
    info = json.loads(_env("GCP_SA_JSON"))
    if mode == "copy":
        if force and vid in (ROOT / "docs/config.js").read_text(encoding="utf-8"):
            sys.exit("앱이 이미 이 시트를 씁니다 — 옛 값으로 덮어쓰지 않습니다")
        import gspread
        gc = gspread.service_account_from_dict(info)
        copy(gc.open_by_key(sid), gc.open_by_key(vid), force)
    elif mode == "probe":
        probe(info, [("원본", sid), ("화면용", vid)])
    else:
        sys.exit("copy | probe")


if __name__ == "__main__":
    main()
