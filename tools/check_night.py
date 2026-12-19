"""새벽 배치가 잘 돌았는지 점검 — 읽기만 한다(gh CLI 로그인 필요). 매일 아침 예약 작업이 부른다.

python tools/check_night.py [--sheet] [--date YYYY-MM-DD]
--sheet : sheet.yml mode=check를 돌려 종목 수·12개 분기 진행 상황까지 본다(몇 분 걸림)
끝에 '판정: 정상' 또는 '판정: 확인 필요 N건'을 찍는다. 문제가 있으면 종료 코드 1.
"""
import json
import re
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
REPO = "shinkiyeol9814-droid/stkler"
SITE = "https://shinkiyeol9814-droid.github.io/stkler/"
STEPS = ["universe", "snapshot", "prices", "flow", "dart_q", "biz", "dart_fq", "dart_full", "dart_holder", "dart_emp", "dart_holder_old",
         "disclosure", "dart_own", "research", "news", "sector", "market", "export", "build"]
FULL = {"universe": 2500, "flow": 2500, "build": 2500}      # 이 종목 수보다 적으면 이상


def gh(*a, tries=3):
    for i in range(tries):
        r = subprocess.run(["gh", *a, "-R", REPO], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
        if r.returncode == 0:
            return r.stdout
        time.sleep(5)
    sys.exit(f"판정: 점검 못 함 — gh 실패: {r.stderr.strip()[:300]}")


def kst(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(KST)


def log_of(run_id):
    return [re.sub(r"^.*?\d{4}-\d\d-\d\dT[\d:.]+Z ?", "", ln) for ln in gh("run", "view", str(run_id), "--log").splitlines()]


def runs(wf, n=30):
    return json.loads(gh("run", "list", "--workflow", wf, "--limit", str(n), "--json", "databaseId,event,status,conclusion,createdAt,updatedAt"))


def check_log(lines, day):
    """로그 줄 → (단계별 요약, 문제 목록)"""
    bad, out, cur, seen = [], [], None, []
    for ln in lines:
        m = re.match(r"== (\w+)$", ln)
        if m:
            cur = m.group(1)
            seen.append(cur)
            continue
        if ln.startswith("!!"):
            bad.append(f"{ln[2:].strip()[:200]}")
        if not cur or ln.split(":")[0] not in (*STEPS, "target"):
            continue
        out.append(ln[:170])
        m = re.match(r"(\w+): (\d+)(?:/\d+)?종목", ln)
        if m and int(m.group(2)) < FULL.get(m.group(1), 0):
            bad.append(f"{m.group(1)}: {m.group(2)}종목만 들어옴")
        m = re.match(r"export: .*호출 (\d+)회, 실패 (\d+)", ln)
        if m and int(m.group(2)) > int(m.group(1)) * 0.1:
            bad.append(f"export(수출실적): 받지 못한 것 {m.group(2)}개(호출 {m.group(1)}회) — 기존 값은 그대로, 다음 배치가 다시 받음")
        m = re.match(r"market: .*최근 (\d{8})", ln)
        if m and (datetime.strptime(day, "%Y-%m-%d") - datetime.strptime(m.group(1), "%Y%m%d")).days > 4:
            bad.append(f"market: 지수가 {m.group(1)}에서 멈춤")
    miss = [s for s in STEPS if s not in seen]
    if miss:
        bad.append(f"돌지 않은 단계: {', '.join(miss)}")
    return out, bad


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    day = sys.argv[sys.argv.index("--date") + 1] if "--date" in sys.argv else datetime.now(KST).strftime("%Y-%m-%d")
    bad = []
    print(f"[새벽 배치] {day}")
    full = None
    for r in runs("nightly.yml"):
        if kst(r["createdAt"]).strftime("%Y-%m-%d") != day:
            continue
        if r["status"] != "completed":
            print(f"  실행 중: {r['databaseId']} ({kst(r['createdAt']):%H:%M} 시작)")
            full = full or (r, None)
            continue
        lines = log_of(r["databaseId"])
        if "== universe" in lines and "== market" in lines:        # 일부 단계·일부 종목만 돌린 것과 예비 실행(건너뜀)은 뺀다
            full = (r, lines)
            break
    if not full:
        bad.append("오늘 새벽 배치가 돌지 않았음")
    elif full[1] is None:
        bad.append("새벽 배치가 아직 끝나지 않았음")
    else:
        r, lines = full
        a, b = kst(r["createdAt"]), kst(r["updatedAt"])
        print(f"  {a:%H:%M} ~ {b:%H:%M} ({(b - a).seconds // 60}분) · {r['conclusion']} · https://github.com/{REPO}/actions/runs/{r['databaseId']}")
        if r["conclusion"] != "success":
            bad.append(f"배치 결과가 {r['conclusion']}")
        out, b = check_log(lines, day)
        print("  " + "\n  ".join(out))
        bad += b

    ins = [r for r in runs("insight.yml", 20) if datetime.now(KST) - kst(r["createdAt"]) < timedelta(hours=24)]
    ng = [r for r in ins if r["status"] == "completed" and r["conclusion"] not in ("success", "skipped")]
    print(f"[낮 갱신] 최근 24시간 {len(ins)}회 · 실패 {len(ng)}회")
    if ng:
        bad.append(f"낮 갱신(insight) 실패 {len(ng)}회")

    try:
        code = urllib.request.urlopen(SITE, timeout=20).status
    except Exception as e:
        code = repr(e)[:100]
    print(f"[사이트] {code}")
    if code != 200:
        bad.append(f"사이트가 열리지 않음: {code}")

    if "--sheet" in sys.argv:
        t0 = datetime.now(timezone.utc) - timedelta(seconds=20)
        gh("workflow", "run", "sheet.yml", "-f", "mode=check")
        rid = None
        for _ in range(50):
            time.sleep(12)
            r = next((x for x in runs("sheet.yml", 5) if kst(x["createdAt"]) >= t0), None)
            if r and r["status"] == "completed":
                rid = r["databaseId"]
                break
        if not rid:
            print("[시트] 10분 안에 끝나지 않아 건너뜀(다른 배치가 시트를 쓰는 중일 수 있음)")
        else:
            print("[시트]")
            for ln in log_of(rid):
                m = re.match(r"\s+(\w+)\s+A:\w+\s+[\d,]+줄 · 전체 \{'KOSPI': (\d+), 'KOSDAQ': (\d+)", ln)
                if m and int(m.group(2)):
                    print(f"  {m.group(1):12} 코스피 {m.group(2)} · 코스닥 {m.group(3)}")
                elif re.match(r"\s+(단계별|2단계 종목|분기 재무|KOSPI:|KOSDAQ:)", ln):
                    print("  " + ln.strip().replace("***", "}"))

    print(f"판정: 확인 필요 {len(bad)}건" if bad else "판정: 정상")
    for x in bad:
        print(f"  ! {x}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
