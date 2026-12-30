"""ABB KR AUEN TV 대시보드 서버.

    python server.py            → http://localhost:8080 (TV 브라우저 전체화면으로 열기)

- /api/schedule : 스케줄 엑셀(.xlsb/.xlsx) → JSON. 파일이 바뀌면 자동으로 다시 읽음
- /api/today    : 오늘 음력 날짜 · 24절기 (calendar_kr.py)
- /api/memo     : 지도 하단 메모 (memo.file 텍스트 파일 → 없으면 config의 memo.text)
- /api/notices  : Power Automate가 notices_dir에 저장한 전체공지 JSON 목록
- /api/menu     : menu_weekly_dir 의 최신 주간 식단표 이미지 + 글자 인식 결과(text)
- /api/news     : ABB 소식 / 경제뉴스 RSS (15분 캐시)
- /api/weather  : Open-Meteo 현재 기온 (10분 캐시)
- /api/stocks   : Yahoo Finance 시세 (5분 캐시)

일정 엑셀 · 사내소식.xlsx · 식단표 폴더는 모두 바탕화면의 sourceData 폴더(config.json source_dir)에서 읽는다.
인터넷이 없는 TV PC에서는 config.json 의 "internet": false 로 두면 날씨·뉴스·주가를 숨긴다.
"""
import calendar
import datetime as dt
import hmac
import io
import shutil
import email.utils
import html
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# 자동 시작(run_server_boot.bat)처럼 출력이 파일로 갈 때 윈도우는 영어 코드페이지(cp1252)를 써서
# 한글을 print하면 서버가 죽음 → 출력은 항상 UTF-8, 못 쓰는 글자는 ?로
for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent
# 설치 묶음(install_offline)에 든 파이썬은 스크립트 폴더를 자동으로 안 찾으므로 직접 넣어 줌
for _p in (ROOT, ROOT / "pylib"):
    if _p.is_dir() and str(_p) not in sys.path:
        sys.path.insert(0, str(_p))
STATIC = ROOT / "static"
CONFIG_PATH = ROOT / "config.json"
EXCEL_EPOCH = dt.date(1899, 12, 30)
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".jfif", ".gif", ".webp", ".bmp"}

# 엑셀 헤더 → JSON 키. 열 순서가 바뀌어도 헤더 이름으로 찾는다.
COLUMNS = {
    "프로젝트 번호": "no",
    "프로젝트 명": "name",
    "담당자(쉼표구분)": "members",
    "ABB Work 시작": "abbStart",
    "ABB Work 종료": "abbEnd",
    "FAT 시작": "fatStart",
    "FAT 종료": "fatEnd",
    "납품 시작": "delStart",
    "납품 종료": "delEnd",
    "시운전 시작": "siteStart",
    "시운전 종료": "siteEnd",
    "프로젝트 종료": "end",
    # 선택 열: 있으면 config의 키워드 매칭보다 우선
    "현장": "site",
    "표시명": "title",
}


SCHEDULE_KEYS = ["no", "name", "title", "site", "abbStart", "abbEnd", "fatStart", "fatEnd", "delStart", "delEnd",
                 "siteStart", "siteEnd", "end"]
SECRET_PATH = ROOT / "secret.json"           # 지메일 앱 비밀번호 · 입력 화면 비밀번호 (이 PC에만, 저장소에는 안 올림)
MAIL_STORE = ROOT / "data" / "mail_notices.json"
def load_secret():
    try:
        return json.loads(SECRET_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_secret(d):
    SECRET_PATH.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")


def mail_settings():
    return load_secret()


def mailbox_mod():
    import gmail_reader
    return gmail_reader


def team_memo_path():
    return (SOURCE_DIR or find_source_dir("~/Desktop/sourceData")) / "팀메모.txt"


# 사내 행사 (환영회·송별회 등) — 입력 화면에서 직접 넣음. 날짜가 지나면 TV에서 저절로 빠짐
EVENT_KINDS = ("welcome", "farewell", "dinner", "birthday", "etc")


def events_path():
    return (SOURCE_DIR or find_source_dir("~/Desktop/sourceData")) / "사내행사.json"


def load_events():
    f = events_path()
    try:
        items = json.loads(f.read_text(encoding="utf-8-sig")) if f.is_file() else []
    except Exception:
        items = []
    return [e for e in items if isinstance(e, dict)]


def clean_event(e):
    date = str(e.get("date") or "")[:10]
    try:
        dt.date.fromisoformat(date)
    except ValueError:
        return None
    title = str(e.get("title") or "").strip()[:60]
    if not title:
        return None
    time = str(e.get("time") or "").strip()[:5]
    end = str(e.get("end") or "")[:10]
    try:
        end = end if end > date and dt.date.fromisoformat(end) else ""
    except ValueError:
        end = ""
    return {"end": end, "kind": e.get("kind") if e.get("kind") in EVENT_KINDS else "etc", "title": title, "date": date,
            "time": time if re.fullmatch(r"\d{2}:\d{2}", time) else "",
            "place": str(e.get("place") or "").strip()[:40], "memo": str(e.get("memo") or "").strip()[:120]}


def upcoming_events():
    today = dt.date.today().isoformat()
    return sorted((e for e in load_events() if (e.get("end") or e.get("date", "")) >= today), key=lambda e: (e["date"], e.get("time") or "99"))


def load_config():
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    global SOURCE_DIR, SCHEDULE_DIR, NOTICES_DIR
    SOURCE_DIR = find_source_dir(cfg.get("source_dir", "~/Desktop/sourceData"))
    SCHEDULE_DIR = sub_dir(cfg.get("excel_path"))
    NOTICES_DIR = sub_dir((cfg.get("notices_excel") or {}).get("path"))
    return cfg


SOURCE_DIR = None
SCHEDULE_DIR = None  # 일정 엑셀·schedule.json 폴더 (sourceData/Project Schedule)
NOTICES_DIR = None   # 사내소식 엑셀 폴더 (sourceData/AUEN News)


def sub_dir(pattern):
    """설정 경로(예: {source}/Project Schedule/Schedule*.xls*)의 폴더. 그 폴더가 없으면 sourceData 자체"""
    if not pattern:
        return SOURCE_DIR
    d = resolve(pattern).parent
    return d if d.is_dir() else SOURCE_DIR


def find_source_dir(setting):
    """현황판 자료 폴더(sourceData). 설정 경로에 없으면 흔한 바탕화면 위치들과 이 프로그램 옆 폴더를 차례로 찾아봄
    (PC마다 사용자 이름·바탕화면 위치가 달라도 설정을 안 고쳐도 되게)"""
    first = Path(os.path.expandvars(os.path.expanduser(setting)))
    name = first.name or "sourceData"
    home, env = Path.home(), os.environ
    candidates = [first, home / "Desktop" / name, home / "바탕 화면" / name, home / "OneDrive" / "Desktop" / name,
                  home / "OneDrive" / "바탕 화면" / name, ROOT.parent / name, ROOT / name]
    if env.get("PUBLIC"):
        candidates.append(Path(env["PUBLIC"]) / "Desktop" / name)
    return next((c for c in candidates if c.is_dir()), first)


def resolve(path_str):
    """{source} = 자료 폴더(sourceData). ~ 와 %USERPROFILE% 같은 표시도 풀어 줌. 상대 경로는 이 프로그램 폴더 기준"""
    s = str(path_str)
    if "{source}" in s:
        s = s.replace("{source}", str(SOURCE_DIR or find_source_dir("~/Desktop/sourceData")))
    p = Path(os.path.expandvars(os.path.expanduser(s)))
    return p if p.is_absolute() else ROOT / p


# ---------------------------------------------------------------- 엑셀

def to_date(v):
    """엑셀 일련번호 / 문자열 날짜 → 'YYYY-MM-DD'. '2026/11/31'처럼 없는 날짜는 그 달 말일로 보정."""
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date().isoformat()
    if isinstance(v, dt.date):
        return v.isoformat()
    if isinstance(v, (int, float)):
        if v < 20000:  # 날짜가 아닌 숫자
            return None
        return (EXCEL_EPOCH + dt.timedelta(days=int(v))).isoformat()
    s = str(v).strip()
    m = re.match(r"^(\d{4})[./-](\d{1,2})[./-](\d{1,2})", s)
    if m:
        y, mo, d = map(int, m.groups())
    else:
        m = re.match(r"^(\d{1,2})[./-](\d{1,2})[./-](\d{4})", s)  # MM/DD/YYYY
        if not m:
            return None
        mo, d, y = map(int, m.groups())
    if not (1 <= mo <= 12):
        return None
    d = max(1, min(d, calendar.monthrange(y, mo)[1]))
    return dt.date(y, mo, d).isoformat()


def read_rows(path, sheet):
    if path.suffix.lower() == ".xlsb":
        from pyxlsb import open_workbook
        with open_workbook(str(path)) as wb:
            with wb.get_sheet(sheet) as sh:
                return [[c.v for c in row] for row in sh.rows()]
    from openpyxl import load_workbook
    wb = load_workbook(str(path), read_only=True, data_only=True)
    try:
        return [list(r) for r in wb[sheet].iter_rows(values_only=True)]
    finally:
        wb.close()


def parse_schedule(path, sheet):
    rows = read_rows(path, sheet)
    header_idx, colmap = None, {}
    for i, row in enumerate(rows[:10]):
        names = [str(c).strip() if c is not None else "" for c in row]
        if "프로젝트 번호" in names:
            header_idx = i
            colmap = {j: COLUMNS[n] for j, n in enumerate(names) if n in COLUMNS}
            break
    if header_idx is None:
        raise ValueError(f"'{sheet}' 시트에서 '프로젝트 번호' 헤더를 찾지 못했습니다")

    projects, warnings = [], []
    for r, row in enumerate(rows[header_idx + 1:], start=header_idx + 2):
        rec = {}
        for j, key in colmap.items():
            v = row[j] if j < len(row) else None
            if key in ("no", "name", "members", "site", "title"):
                rec[key] = str(v).strip() if v not in (None, "") else ""
            else:
                rec[key] = to_date(v)
                if v not in (None, "") and rec[key] is None:
                    warnings.append(f"{r}행 '{key}' 날짜 해석 실패: {v!r}")
                elif isinstance(v, str) and rec[key]:
                    warnings.append(f"{r}행 '{key}' 문자열 날짜 {v!r} → {rec[key]}")
        if not rec.get("no") and not rec.get("name"):
            continue
        rec["members"] = [m.strip() for m in rec.get("members", "").split(",") if m.strip()]
        rec["row"] = r
        projects.append(rec)
    return projects, warnings


_schedule_cache = {"mtime": None, "data": None}
_schedule_lock = threading.Lock()


def newest_match(path_str):
    """'…/현황판/Schedule*.xls*'처럼 *가 있으면 맞는 파일 중 가장 최근에 저장된 것 (파일 이름의 날짜가 바뀌어도 그대로 동작)"""
    p = resolve(path_str)
    if not p.parent.is_dir() and SOURCE_DIR and SOURCE_DIR.is_dir():
        p = SOURCE_DIR / p.name  # 하위 폴더(Project Schedule 등)가 없으면 sourceData 바로 안에서 찾음
    if "*" not in p.name:
        return p
    hits = [f for f in p.parent.glob(p.name) if f.is_file() and not f.name.startswith("~$")]  # ~$… = 엑셀 임시 파일
    return max(hits, key=lambda f: f.stat().st_mtime) if hits else p


def schedule_json():
    return (SCHEDULE_DIR or SOURCE_DIR or find_source_dir("~/Desktop/sourceData")) / "schedule.json"


def load_schedule_json():
    return json.loads(schedule_json().read_text(encoding="utf-8"))


def schedule_excel(cfg):
    path = newest_match(cfg["excel_path"])
    if not path.exists() and path.parent.is_dir():
        # 파일 이름이 Schedule…가 아니어도: 자료 폴더의 엑셀 중 사내소식이 아닌 가장 최근 것
        hits = [f for f in path.parent.glob("*.xls*") if f.is_file() and not f.name.startswith(("~$", "사내소식"))]
        if hits:
            path = max(hits, key=lambda f: f.stat().st_mtime)
    return path


def get_schedule(cfg):
    sj = schedule_json()
    xl = schedule_excel(cfg)
    # 입력 화면(/edit)으로 관리하는 일정(schedule.json)이 있어도, 메일([TV일정])로 더 새 엑셀이 오면 엑셀을 씀
    if sj.is_file() and not (xl.exists() and xl.stat().st_mtime > stamp(sj)):  # 입력 화면(/edit)으로 관리하는 일정
        try:
            d = load_schedule_json()
            projects = []
            for i, p in enumerate(d.get("projects", []), start=1):
                rec = {k: p.get(k) or ("" if k in ("no", "name", "site", "title") else None) for k in SCHEDULE_KEYS}
                rec["members"] = [m for m in (p.get("members") or []) if m]
                rec["row"] = i
                projects.append(rec)
            return {"file": "입력 화면", "updated": (d.get("updated") or "")[:16], "projects": projects, "warnings": []}
        except Exception as e:
            return {"error": f"schedule.json을 읽지 못함: {e}", "projects": []}
    path = xl
    if not path.exists():
        return {"error": f"엑셀 파일 없음: {path}", "projects": []}
    mtime = path.stat().st_mtime
    with _schedule_lock:
        if _schedule_cache["mtime"] != mtime:
            try:
                projects, warnings = parse_schedule(path, cfg.get("excel_sheet", "입력양식"))
            except Exception as e:  # 저장 중(잠김)이면 이전 데이터를 유지
                if _schedule_cache["data"]:
                    return {**_schedule_cache["data"], "stale": str(e)}
                return {"error": str(e), "projects": []}
            _schedule_cache["mtime"] = mtime
            _schedule_cache["data"] = {
                "file": path.name,
                "updated": dt.datetime.fromtimestamp(mtime).isoformat(timespec="minutes"),
                "projects": projects,
                "warnings": warnings,
            }
        return _schedule_cache["data"]


# ---------------------------------------------------------------- 공지 / 식단표

NOTICE_HEADERS = {  # 엑셀 머리글(띄어쓰기·대소문자 무시) → 키 (Power Automate '표에 행 추가'에서 쓴 이름)
    "receiveddatetime": "received", "received": "received", "receivedtime": "received", "받은시간": "received",
    "받은날짜": "received", "날짜": "received",
    "subject": "subject", "제목": "subject",
    "from": "from", "sender": "from", "보낸사람": "from",
    "torecipients": "to", "to": "to", "받는사람": "to", "ccrecipients": "cc", "cc": "cc", "참조": "cc",
    "body": "body", "bodypreview": "body", "본문": "body",
}
NOTICE_DEFAULT_COLS = ["received", "subject", "from", "to", "cc", "body"]  # 머리글이 없으면 A~F 순서로 봄


def _when(s):
    try:
        d = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d if d.tzinfo else d.astimezone()
    except ValueError:
        return dt.datetime.min.replace(tzinfo=dt.timezone.utc)


def _notices_from_folder(folder):
    items = []
    for f in folder.glob("*.json") if folder.exists() else []:
        try:
            d = json.loads(f.read_text(encoding="utf-8-sig"))
        except Exception:
            continue
        for n in d if isinstance(d, list) else [d]:
            items.append({
                "subject": n.get("subject") or n.get("Subject") or f.stem,
                "from": n.get("from") or n.get("From") or "",
                "to": n.get("toRecipients") or n.get("to") or "",
                "cc": n.get("ccRecipients") or n.get("cc") or "",
                "received": n.get("received") or n.get("receivedDateTime") or
                            dt.datetime.fromtimestamp(f.stat().st_mtime).isoformat(),
                "body": n.get("body") or n.get("bodyPreview") or n.get("Body") or "",
            })
    return items


def _notices_from_excel(src):
    """Power Automate가 메일을 한 줄씩 쌓는 엑셀 (받은 시간 · 제목 · 보낸 사람 · [받는 사람] · [본문])"""
    path = newest_match(src["path"])
    if not path.is_file():
        return []
    if path.suffix.lower() == ".xlsb":
        rows = read_rows(path, src.get("sheet") or 1)
    else:
        from openpyxl import load_workbook
        wb = load_workbook(str(path), read_only=True, data_only=True)
        try:
            ws = wb[src["sheet"]] if src.get("sheet") else wb.worksheets[0]
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
        finally:
            wb.close()
    if not rows:
        return []
    head = [NOTICE_HEADERS.get(re.sub(r"\s+", "", str(c)).lower()) if c is not None else None for c in rows[0]]
    if "subject" in head:
        cols, rows = head, rows[1:]
    else:
        cols = NOTICE_DEFAULT_COLS
    items = []
    for r in rows:
        rec = {k: (str(r[i]).strip() if i < len(r) and r[i] is not None else "") for i, k in enumerate(cols) if k}
        # 흐름을 처음 만들 때 생긴 빈 줄·'Received Time' 같은 시험 줄은 날짜가 아니라서 건너뜀
        if rec.get("subject") and _when(rec.get("received")).year > 1:
            items.append(rec)
    return items


def recipients(n):
    """받는 사람 + 참조 주소 목록 (Power Automate는 ';'로 이어 붙여 줌), 중복 제거"""
    found = re.findall(r"[\w.+'-]+@[\w-]+(?:\.[\w-]+)+", f'{n.get("to", "")};{n.get("cc", "")}')
    return sorted({a.lower() for a in found})


def is_notice(n, rules):
    """진짜 전체공지인지:
    (1) 받는 사람 조건 (가장 먼저 봄) — 받는 사람+참조가 min_recipients명(15명) 이상이어야 통과.
        예외: require_to 주소(전 직원 배포 목록)로 온 메일. 받는 사람 정보가 아예 없는 메일은
        allow_unknown_recipients가 true일 때만 통과 (기본 false → 제목에 [안내]가 있어도 개인 메일은 안 보임)
    (2) 자동 알림·회신·테스트 같은 보낸 사람/제목 패턴은 제외 (3) include_subject가 있으면 그중 하나는 맞아야 함"""
    find = lambda pats, text: any(re.search(p, text or "", re.I) for p in pats)
    need = rules.get("require_to") or []
    min_n = int(rules.get("min_recipients") or 0)
    rcpt = recipients(n)
    count = n.get("rcpt_count") or len(rcpt)  # 지메일로 온 공지는 주소 대신 받는 사람 수만 옴
    to_list = n.get("all_list") or (need and find([re.escape(a) for a in need], ";".join(rcpt)))
    if min_n and not to_list:
        if not count:
            if not rules.get("allow_unknown_recipients", False):
                return False
        elif count < min_n:
            return False
    if find(rules.get("exclude_from", []), n.get("from", "")):
        return False
    if find(rules.get("exclude_subject", []), n.get("subject", "")):
        return False
    inc = rules.get("include_subject") or []
    return not inc or find(inc, n.get("subject", ""))


def get_notices(cfg, limit=8):
    items = _notices_from_folder(resolve(cfg["notices_dir"]))
    stats = {}  # 브라우저에서 /api/notices 를 열면 몇 건 읽고 몇 건 걸렀는지 보임 (점검용)
    src = (cfg.get("notices_excel") or {}).get("path")
    if src:
        stats["excel"] = str(newest_match(src))
        if not newest_match(src).is_file():
            stats["error"] = ("사내소식 엑셀이 아직 안 왔어요 · 메일이 오면 자동으로 들어와요" if mail_settings().get("gmail_user")
                              else "사내 공지 연결 전 · 입력 화면(/edit) → 설정에서 메일을 연결하거나 sourceData\\AUEN News 폴더에 사내소식.xlsx를 넣어 주세요")
        else:
            try:
                items += _notices_from_excel(cfg["notices_excel"])
            except Exception as e:  # 엑셀을 저장하는 순간 등
                stats["error"] = f"사내소식 엑셀을 읽지 못함: {e}"
    mail = mail_settings()
    if mail.get("gmail_user"):
        items += mailbox_mod().stored_notices(MAIL_STORE)
        stats["mail"] = mailbox_mod().status
    rules = cfg.get("notices_filter", {})
    stats["read"] = len(items)
    items = [n for n in items if is_notice(n, rules)]
    stats["notices"] = len(items)
    items.sort(key=lambda n: _when(n["received"]), reverse=True)
    out, seen = [], set()
    for n in items:  # 같은 공지를 두 번 보낸 경우(재발송) 최신 것만
        key = re.sub(r"\s+", "", n["subject"]).lower()
        if key in seen:
            continue
        seen.add(key)
        sender = n.get("from", "")
        out.append({"subject": n["subject"], "received": n["received"], "body": strip_html(n.get("body", ""))[:400],
                    "from": sender.split("@")[0] if "@" in sender else sender})
        if len(out) >= limit:
            break
    return {"items": out, "stats": stats}


def menu_folders(path_str):
    """→ (기준 폴더, 찾아볼 폴더들). 이름에 *가 있으면 맞는 폴더를 모두 찾아봄
    (예: 'OneDrive - ABB/Cafeteria Menu & Reservation (Cheonan) - *' → SharePoint 바로 가기 이름이 바뀌어도 동작)"""
    p = resolve(path_str)
    if "*" not in p.name:
        return p, [p]
    return p.parent, sorted(d for d in p.parent.glob(p.name) if d.is_dir())


def menu_ready_at(mtime, rule):
    """식단표 그림을 화면에 쓰기 시작할 시각. 다음 주 식단표가 미리 와도(기본: 수요일 0시 ~ 금요일 18시 사이에 온 것)
    그 주 금요일 18시까지는 이번 주 식단표를 계속 보여줌. 그 밖의 시간(금 18시 ~ 화요일)에 온 것은 바로 씀"""
    sw, hour, early = int(rule.get("switch_weekday", 4)), int(rule.get("switch_hour", 18)), int(rule.get("early_from_weekday", 2))
    t = dt.datetime.fromtimestamp(mtime)
    switch = (t + dt.timedelta(days=sw - t.weekday())).replace(hour=hour, minute=0, second=0, microsecond=0)
    if early <= t.weekday() <= sw and t < switch:
        return switch.timestamp()
    return mtime


def latest_image(folder, accept=None, tries=15, roots=None, ready=None):
    """하위 폴더까지 뒤져서 가장 최근 그림 (rel은 folder 기준). accept(path)가 있으면 그걸 통과한 것 중 가장 최근 것
    (SharePoint 페이지 그림 폴더처럼 주차별 폴더에 식단표와 다른 그림이 섞여 있을 때).
    ready(mtime)가 있으면 그 시각이 아직 안 된 그림(미리 온 다음 주 식단표)은 빼고 고름 (남는 게 없으면 전부에서)"""
    roots = [r for r in (roots or [folder]) if r.exists()]
    if not roots:
        return None
    files = sorted((f for r in roots for f in r.rglob("*") if f.is_file() and f.suffix.lower() in IMAGE_EXT),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    if ready:
        now = time.time()
        files = [f for f in files if ready(f.stat().st_mtime) <= now] or files
    if not files:
        return None
    pick = files[0]
    if accept:
        pick = next((f for f in files[:tries] if accept(f)), files[0])
    return {"name": pick.name, "rel": pick.relative_to(folder).as_posix(),
            "updated": dt.datetime.fromtimestamp(pick.stat().st_mtime).isoformat(timespec="minutes")}


_menu_shape = {}  # (경로, 수정 시각) → 식단표 모양인지 (한 번 본 그림은 다시 열지 않음)
_menu_crop = {}   # (경로, 수정 시각) → 표 부분 위치


def table_crop(path):
    """식단표 그림에서 제목·로고·아래 안내 상자를 뺀 '표' 부분 (그림 크기 대비 비율). 못 찾으면 None"""
    key = (str(path), path.stat().st_mtime)
    if key not in _menu_crop:
        try:
            import menu_ocr
            from PIL import Image
            with Image.open(path) as raw:
                im = raw.convert("RGB")
            (hy0, hy1), (_, sy1), cuts = menu_ocr.find_grid(im)
            bottom = menu_ocr.bottom_of_table(im, sy1 + 1)
            w, h = im.size
            week = menu_ocr.week_of(im, (hy0, hy1), cuts)  # 오늘 칸 표시용 (날짜 5칸만 읽음, 몇 초)
            _menu_crop[key] = {"left": cuts[0] / w, "right": min(1, (cuts[6] + 1) / w),
                               "top": max(0, (hy0 - 1) / h), "bottom": min(1, bottom / h),
                               "cols": [x / w for x in cuts[:7]], "head_bottom": hy1 / h,
                               "week_start": week.isoformat() if week else None}
        except Exception:
            _menu_crop[key] = None
    return _menu_crop[key]


def looks_like_menu(path):
    key = (str(path), path.stat().st_mtime)
    if key not in _menu_shape:
        try:
            import menu_ocr
            from PIL import Image
            with Image.open(path) as im:
                menu_ocr.find_grid(im.convert("RGB"))  # 초록 날짜 줄·노란 사이드 줄·요일 칸을 찾으면 식단표
            _menu_shape[key] = True
        except Exception:
            _menu_shape[key] = False
    return _menu_shape[key]


def menu_debug(cfg, n=25):
    base, folders = menu_folders(cfg["menu_weekly_dir"])
    files = sorted((f for r in folders if r.exists() for f in r.rglob("*") if f.is_file() and f.suffix.lower() in IMAGE_EXT),
                   key=lambda p: p.stat().st_mtime, reverse=True)[:n]
    out = []
    for f in files:
        row = {"file": f.relative_to(base).as_posix(), "modified": dt.datetime.fromtimestamp(f.stat().st_mtime).isoformat(timespec="minutes")}
        try:
            import menu_ocr
            from PIL import Image
            with Image.open(f) as im:
                row["size"] = im.size
                menu_ocr.find_grid(im.convert("RGB"))
            row["menu"] = True
        except Exception as e:
            row["menu"], row["why"] = False, str(e)
        out.append(row)
    return {"folders": [str(f) for f in folders], "newest_images": out}


def folder_summary(folder):
    """폴더 안에 무엇이 있는지 (점검용): 하위 폴더 수, 파일 수, 확장자별 개수"""
    import collections
    dirs, kinds = 0, collections.Counter()
    try:
        for f in folder.rglob("*"):
            if f.is_dir():
                dirs += 1
            else:
                kinds[f.suffix.lower() or "(확장자 없음)"] += 1
    except OSError as e:
        return f"폴더를 읽지 못함: {e}"
    top = ", ".join(f"{k} {n}개" for k, n in kinds.most_common(5))
    return f"하위 폴더 {dirs}개 · 파일 {sum(kinds.values())}개" + (f" ({top})" if top else "")


def menu_target_week(rule, now=None):
    """지금 보여줄 주의 월요일. 금요일 18시(menu_switch 설정)가 지나면 다음 주 식단표를 보여줌"""
    now = now or dt.datetime.now()
    monday = now.date() - dt.timedelta(days=now.weekday())
    sw, hour = int(rule.get("switch_weekday", 4)), int(rule.get("switch_hour", 18))
    if rule.get("enabled") is not False and (now.weekday() > sw or (now.weekday() == sw and now.hour >= hour)):
        monday += dt.timedelta(days=7)
    return monday


def menu_by_week(base, folders, rule, n=12):
    """영양사가 몇 주치를 한꺼번에 올려도 그림 속 날짜를 읽어 이번 주(금 18시 뒤엔 다음 주) 식단표를 고름.
    보여줄 주가 아직 없으면 이번 주 것, 그것도 없으면 None (→ 예전처럼 가장 최근 그림)"""
    roots = [r for r in folders if r.exists()]
    files = sorted((f for r in roots for f in r.rglob("*") if f.is_file() and f.suffix.lower() in IMAGE_EXT),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    weeks = {}
    for f in [f for f in files[:40] if looks_like_menu(f)][:n]:
        crop = table_crop(f)
        if crop and crop.get("week_start"):
            weeks.setdefault(crop["week_start"], f)  # 같은 주가 여러 장이면 가장 최근 것
    target = menu_target_week(rule)
    this_week = dt.date.today() - dt.timedelta(days=dt.date.today().weekday())
    pick = weeks.get(target.isoformat()) or weeks.get(this_week.isoformat())
    if not pick:
        return None
    return {"name": pick.name, "rel": pick.relative_to(base).as_posix(),
            "updated": dt.datetime.fromtimestamp(pick.stat().st_mtime).isoformat(timespec="minutes")}


def get_menu(cfg):
    base, folders = menu_folders(cfg["menu_weekly_dir"])
    rule = cfg.get("menu_switch") or {}
    weekly = menu_by_week(base, folders, rule) or latest_image(
        base, accept=looks_like_menu, roots=folders,
        ready=None if rule.get("enabled") is False else (lambda m: menu_ready_at(m, rule)))
    if weekly:
        weekly["url"] = "/files/menu-weekly/" + urllib.parse.quote(weekly["rel"])
        weekly["crop"] = table_crop(base / weekly["rel"])
    out = {"weekly": weekly, "dir": "; ".join(str(f) for f in folders) or str(resolve(cfg["menu_weekly_dir"]))}
    if not any(f.is_dir() for f in folders):
        out["error"] = "식단표 폴더를 찾지 못함 (sourceData 안에 '식단표' 폴더를 만들어 주세요)"
    elif not weekly:
        out["error"] = "식단표 폴더에 이미지(png·jpg)가 아직 없음 · " + " / ".join(f"{f.name}: {folder_summary(f)}" for f in folders)
    if weekly and cfg.get("menu_ocr", {}).get("enabled", True):
        out["text"] = menu_text(cfg, base / weekly["rel"])
    return out


# 주간 식단표 글자 읽기는 몇 초 걸리므로 새 이미지가 보이면 뒤에서 한 번만 돌리고 결과를 기억해 둠
# 읽은 결과는 파일에도 남겨서 서버를 껐다 켜도 바로 요일별 카드로 보이게 함
_ocr = {"key": None, "result": None, "running": False}
_ocr_lock = threading.Lock()
OCR_CACHE = ROOT / "data" / "menu" / "ocr_cache.json"


def _load_ocr_cache():
    try:
        c = json.loads(OCR_CACHE.read_text(encoding="utf-8"))
        return (c["path"], c["mtime"]), c["result"]
    except Exception:
        return None, None


def menu_text(cfg, path):
    key = (str(path), path.stat().st_mtime)
    with _ocr_lock:
        if _ocr["key"] is None:
            _ocr["key"], _ocr["result"] = _load_ocr_cache()
        if _ocr["key"] == key:
            return _ocr["result"]
        if _ocr["running"]:
            return None
        _ocr["running"] = True
    opts = cfg.get("menu_ocr", {})

    def work():
        try:
            import menu_ocr
            result = menu_ocr.read_menu(path, opts.get("tesseract_cmd", "tesseract"), opts.get("cutoff", 0.68))
        except Exception as e:  # 글자 읽기 프로그램이 없거나 양식이 달라도 화면은 이미지로 계속 보여줌
            result = {"error": str(e)}
        with _ocr_lock:
            _ocr.update(key=key, result=result, running=False)
        if "days" in result:  # 실패(프로그램 없음 등)는 남기지 않음 → 고친 뒤 다시 켜면 다시 읽음
            try:
                OCR_CACHE.parent.mkdir(parents=True, exist_ok=True)
                OCR_CACHE.write_text(json.dumps({"path": key[0], "mtime": key[1], "result": result}, ensure_ascii=False), encoding="utf-8")
            except OSError:
                pass

    threading.Thread(target=work, daemon=True).start()
    return None


# ---------------------------------------------------------------- 외부 데이터 (캐시)

_cache = {}


def cached(key, ttl, fn):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    try:
        val = fn()
        _cache[key] = (time.time(), val)
        return val
    except Exception as e:
        if hit:
            return {**hit[1], "stale": str(e)}
        return {"error": str(e)}


def http_get(url, timeout=10):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (TV dashboard)"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def strip_html(s):
    s = html.unescape(re.sub(r"<[^>]+>", " ", s or ""))  # &#x27; 같은 숫자 엔티티까지 글자로
    return re.sub(r"\s+", " ", s).strip()


def _rss_time(item):
    try:
        return email.utils.parsedate_to_datetime(item["date"]).timestamp()
    except (TypeError, ValueError):
        return 0


def fetch_rss(url, limit=8, newest_first=False):
    """newest_first: Google 뉴스 검색처럼 관련도 순인 피드를 최신순으로 다시 정렬"""
    root = ET.fromstring(http_get(url))
    items = []
    for it in root.iter("item"):
        title = strip_html(it.findtext("title") or "")
        source = it.findtext("source") or ""
        if source and title.endswith(" - " + source):  # Google News 제목 꼬리 제거
            title = title[: -len(source) - 3]
        items.append({"title": title, "source": source, "date": it.findtext("pubDate") or ""})
    if newest_first:
        items.sort(key=_rss_time, reverse=True)
    return {"items": items[:limit]}


def _anchor_title(tag, inner):
    """기사 링크(<a>) 안에서 제목만: 제목 태그(h1~h4·strong·*tit*) → 첫 글자 덩어리 → title 속성"""
    h = re.search(r'<(h[1-4]|strong)\b[^>]*>(.*?)</\1>', inner, re.S | re.I) or \
        re.search(r'<(\w+)\b[^>]*class="[^"]*(?:tit|ttl)[^"]*"[^>]*>(.*?)</\1>', inner, re.S | re.I)
    if h and len(strip_html(h.group(2))) >= 8:
        return strip_html(h.group(2))
    for chunk in re.split(r"<[^>]+>", inner):  # 썸네일·요약·날짜가 같이 들어 있어도 첫 덩어리가 제목
        if len(strip_html(chunk)) >= 8:
            return strip_html(chunk)
    alt = re.search(r'(?:title|aria-label)="([^"]{8,})"', tag)  # '자세히 보기' 같은 버튼이면 속성에서
    return strip_html(alt.group(1)) if alt else ""


def fetch_headlines(src, limit=8):
    """웹페이지에서 기사 링크 제목을 위에서부터 뽑는다 (ABB 코리아 홈페이지, 매일경제 경제 등).
    링크 주소가 link_regex(정규식)에 맞거나 link_pattern(기본 '/news/detail/')을 포함하는 <a>만 기사로 본다."""
    url = src["url"]
    regex = re.compile(src["link_regex"]) if src.get("link_regex") else None
    pattern = src.get("link_pattern", "/news/detail/")
    page = http_get(url).decode("utf-8", "replace")
    items, seen = [], set()
    for m in re.finditer(r'<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S | re.I):
        href, inner = m.group(1), m.group(2)
        if not (regex.search(href) if regex else pattern in href):
            continue
        link = urllib.parse.urljoin(url, href)
        title = _anchor_title(m.group(0)[:m.group(0).find(">") + 1], inner)
        if not title or link in seen:  # 사진만 있는 링크는 건너뛰고 같은 기사의 제목 링크를 씀
            continue
        seen.add(link)
        items.append({"title": title, "source": src.get("source", "ABB 코리아"), "date": "", "link": link})
        if len(items) >= limit:
            break
    if not items:
        raise ValueError("기사 링크를 찾지 못함 (link_regex / link_pattern 확인)")
    return {"items": items}


def fetch_naver_section(src, limit=8):
    """네이버 뉴스 섹션(예: 경제 news.naver.com/section/101) 맨 위 '헤드라인' 묶음의 기사.
    기사 제목 링크는 class에 sa_text_title, 언론사는 sa_text_press. 헤드라인 묶음(as_headline)을
    못 찾으면 페이지의 기사 목록 앞부분을 쓴다."""
    page = http_get(src["url"]).decode("utf-8", "replace")
    m = re.search(r'class="[^"]*\bas_headline\b', page)
    if m:  # 헤드라인 묶음 ~ 다음 기사 묶음 전까지
        nxt = page.find('class="section_article', m.end())
        page = page[m.start(): nxt if nxt > 0 else None]
    items, seen = [], set()
    anchors = list(re.finditer(r'<a\b([^>]*)>(.*?)</a>', page, re.S | re.I))
    for k, a in enumerate(anchors):
        attrs = a.group(1)
        if "sa_text_title" not in attrs:
            continue
        href = re.search(r'href="([^"]+)"', attrs)
        title = strip_html(a.group(2))
        if not href or not title or href.group(1) in seen:
            continue
        seen.add(href.group(1))
        end = anchors[k + 1].start() if k + 1 < len(anchors) else len(page)
        press = re.search(r'class="[^"]*sa_text_press[^"]*"[^>]*>(.*?)<', page[a.end():end], re.S)
        items.append({"title": title, "source": strip_html(press.group(1)) if press else "네이버 뉴스",
                      "date": "", "link": href.group(1)})
        if len(items) >= limit:
            break
    if not items:
        raise ValueError("네이버 헤드라인 기사를 찾지 못함 (페이지 구조 변경?)")
    return {"items": items}


def fetch_news(src):
    """src: RSS 주소 문자열, 또는 {"type": "html" | "naver", "url", ..., "fallback_rss"}"""
    if isinstance(src, str):
        return fetch_rss(src)
    try:
        if src.get("type") == "naver":
            return fetch_naver_section(src)
        return fetch_headlines(src)
    except Exception:
        if src.get("fallback_rss"):
            return fetch_rss(src["fallback_rss"], newest_first=True)
        raise


WEATHER_CODES = {0: "맑음", 1: "대체로 맑음", 2: "구름 조금", 3: "흐림", 45: "안개", 48: "안개",
                 51: "이슬비", 53: "이슬비", 55: "이슬비", 61: "비", 63: "비", 65: "강한 비",
                 71: "눈", 73: "눈", 75: "강한 눈", 80: "소나기", 81: "소나기", 82: "강한 소나기",
                 95: "뇌우", 96: "뇌우", 99: "뇌우"}


def fetch_weather(w):
    q = urllib.parse.urlencode({
        "latitude": w["lat"], "longitude": w["lon"], "timezone": "Asia/Seoul",
        "current": "temperature_2m,weather_code,relative_humidity_2m",
        "daily": "temperature_2m_max,temperature_2m_min", "forecast_days": 1,
    })
    d = json.loads(http_get("https://api.open-meteo.com/v1/forecast?" + q))
    code = d["current"]["weather_code"]
    out = {
        "name": w.get("name", ""),
        "temp": d["current"]["temperature_2m"],
        "humidity": d["current"]["relative_humidity_2m"],
        "code": code,
        "text": WEATHER_CODES.get(code, ""),
        "max": d["daily"]["temperature_2m_max"][0],
        "min": d["daily"]["temperature_2m_min"][0],
    }
    try:  # 미세먼지는 실패해도 날씨는 그대로 보여줌
        out.update(fetch_air(w))
    except Exception as e:
        out["air_error"] = str(e)
    return out


# 환경부 통합대기 기준 (㎍/㎥): 좋음 / 보통 / 나쁨 / 매우나쁨
PM_GRADES = {"pm10": (30, 80, 150), "pm25": (15, 35, 75)}
GRADE_NAMES = ("좋음", "보통", "나쁨", "매우나쁨")


def pm_grade(kind, value):
    if value is None:
        return None
    return GRADE_NAMES[sum(value > limit for limit in PM_GRADES[kind])]


def fetch_air(w):
    q = urllib.parse.urlencode({"latitude": w["lat"], "longitude": w["lon"], "timezone": "Asia/Seoul",
                                "current": "pm10,pm2_5"})
    cur = json.loads(http_get("https://air-quality-api.open-meteo.com/v1/air-quality?" + q))["current"]
    pm10, pm25 = cur.get("pm10"), cur.get("pm2_5")
    g10, g25 = pm_grade("pm10", pm10), pm_grade("pm25", pm25)
    # 둘 중 나쁜 쪽을 대표 등급으로
    worst = max((g for g in (g10, g25) if g), key=GRADE_NAMES.index, default=None)
    return {"pm10": pm10, "pm25": pm25, "pm10_grade": g10, "pm25_grade": g25, "air_grade": worst}


def fetch_stocks(stocks):
    out = []
    for s in stocks:
        try:
            url = ("https://query1.finance.yahoo.com/v8/finance/chart/" + urllib.parse.quote(s["symbol"]) +
                   "?range=5d&interval=1d")
            meta = json.loads(http_get(url))["chart"]["result"][0]["meta"]
            price, prev = meta["regularMarketPrice"], meta.get("chartPreviousClose") or meta.get("previousClose")
            out.append({"name": s["name"], "symbol": s["symbol"], "price": price, "currency": meta.get("currency", ""),
                        "change": price - prev if prev else None,
                        "pct": (price - prev) / prev * 100 if prev else None})
        except Exception as e:
            out.append({"name": s["name"], "symbol": s["symbol"], "error": str(e)})
    return {"items": out}



# ---------------------------------------------------------------- 입력 화면(/edit) · 지메일 확인

HEADERS_OUT = list(COLUMNS)  # 엑셀 내보내기 머리글 (지금 엑셀 양식과 같은 순서)
_save_lock = threading.Lock()


def save_schedule(projects, base=None):
    """일정 저장 (저장 전에 이전 파일을 backup 폴더에 복사, 최근 60개만 남김).
    base = 편집을 시작할 때 받은 updated 값. 그 사이에 다른 곳에서 저장했으면 덮어쓰지 않음"""
    sj = schedule_json()
    with _save_lock:
        if sj.is_file():
            cur = load_schedule_json().get("updated")
            if base is not None and base != cur:
                raise RuntimeError("다른 곳에서 먼저 저장했어요. 화면을 새로고침한 뒤 다시 고쳐 주세요")
            bdir = sj.parent / "backup"
            bdir.mkdir(exist_ok=True)
            shutil.copy2(sj, bdir / f"schedule-{dt.datetime.now():%Y%m%d-%H%M%S}.json")
            for old in sorted(bdir.glob("schedule-*.json"))[:-60]:
                old.unlink()
        clean = []
        for p in projects:
            rec = {k: (str(p.get(k) or "").strip() or None) for k in SCHEDULE_KEYS}
            for k in ("no", "name", "title", "site"):
                rec[k] = rec[k] or ""
            for k in SCHEDULE_KEYS[4:]:
                rec[k] = to_date(rec[k])
            rec["members"] = [str(m).strip() for m in (p.get("members") or []) if str(m).strip()]
            if rec["no"] or rec["name"]:
                clean.append(rec)
        data = {"updated": dt.datetime.now().isoformat(timespec="seconds"), "projects": clean}
        tmp = sj.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, sj)
        return data


def schedule_from_excel(cfg):
    path = newest_match(cfg["excel_path"])
    if not path.exists() and path.parent.is_dir():
        hits = [f for f in path.parent.glob("*.xls*") if f.is_file() and not f.name.startswith(("~$", "사내소식"))]
        path = max(hits, key=lambda f: f.stat().st_mtime) if hits else path
    if not path.exists():
        raise FileNotFoundError("sourceData 폴더에 일정 엑셀이 없어요")
    projects, _ = parse_schedule(path, cfg.get("excel_sheet", "입력양식"))
    return path.name, projects


def schedule_xlsx():
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    wb = Workbook()
    ws = wb.active
    ws.title = "입력양식"
    ws.append(HEADERS_OUT)
    for c in ws[1]:
        c.font, c.fill = Font(bold=True), PatternFill("solid", fgColor="DDE3EC")
    for p in (load_schedule_json().get("projects", []) if schedule_json().is_file() else []):
        row = []
        for h in HEADERS_OUT:
            k = COLUMNS[h]
            v = ", ".join(p.get("members") or []) if k == "members" else p.get(k)
            row.append(dt.date.fromisoformat(v) if v and k not in ("no", "name", "members", "site", "title") else (v or None))
        ws.append(row)
        for c in ws[ws.max_row]:
            if isinstance(c.value, dt.date):
                c.number_format = "yyyy-mm-dd"
    for col, w in zip("ABCDEFGHIJKLMNO", (12, 34, 24) + (12,) * 12):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def mail_check_now():
    sec = load_secret()
    if not (sec.get("gmail_user") and sec.get("gmail_app_password")):
        return {"ok": False, "message": "지메일 주소와 앱 비밀번호를 먼저 넣어 주세요"}
    cfg = load_config()
    return mailbox_mod().check(sec["gmail_user"], sec["gmail_app_password"].replace(" ", ""), MAIL_STORE,
                               resolve(cfg["menu_weekly_dir"]), host=imap_host(sec["gmail_user"]),
                               source_dir=NOTICES_DIR or SOURCE_DIR, schedule_dir=SCHEDULE_DIR or SOURCE_DIR)


IMAP_HOSTS = {"gmail.com": "imap.gmail.com", "naver.com": "imap.naver.com", "daum.net": "imap.daum.net",
              "hanmail.net": "imap.daum.net", "kakao.com": "imap.kakao.com", "outlook.com": "outlook.office365.com",
              "hotmail.com": "outlook.office365.com"}


def imap_host(user):
    """메일 주소 뒤쪽(@naver.com 등)으로 메일 서버를 고름 → 지메일이 막혀도 네이버 메일로 바꾸기만 하면 됨"""
    return IMAP_HOSTS.get(user.rsplit("@", 1)[-1].lower(), "imap.gmail.com")


def mail_loop():
    while True:
        try:
            if load_secret().get("gmail_user"):
                mail_check_now()
        except Exception as e:
            mailbox_mod().status.update(ok=False, message=f"확인 중 오류: {e}")
        minutes = max(5, int(load_config().get("mail_check_minutes", 15)))
        time.sleep(minutes * 60)


def stamp(path):
    try:
        return path.stat().st_mtime
    except OSError:
        return 0

# ---------------------------------------------------------------- HTTP

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(STATIC), **kw)

    def log_message(self, fmt, *args):
        pass

    # 화면 파일(index.html, app.js 등)도 TV 브라우저가 옛 것을 기억해 두지 않게 매번 새로 확인시킴
    def send_header(self, keyword, value):
        if keyword.lower() == "cache-control":
            self._cache_set = True
        super().send_header(keyword, value)

    def end_headers(self):
        if not getattr(self, "_cache_set", False):
            super().send_header("Cache-Control", "no-cache")
        self._cache_set = False
        super().end_headers()

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path):
        if not path.is_file():
            return self.send_error(404)
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        cfg = load_config()
        url = urllib.parse.urlparse(self.path)
        p = url.path
        if p == "/api/config":
            keys = ("rotation_seconds", "board_page_seconds", "board_scroll", "touch_hold_seconds", "refresh_minutes", "notices_refresh_hours", "imminent_days", "schedule_old_days", "load_high",
                    "load_extreme", "sites", "aliases", "weather")
            out = {k: cfg.get(k) for k in keys}
            out["internet"] = cfg.get("internet", True) is not False
            return self.send_json(out)
        if p == "/api/schedule":
            return self.send_json(get_schedule(cfg))
        if p == "/api/today":
            import calendar_kr
            return self.send_json(cached("today:" + dt.date.today().isoformat(), 3600, calendar_kr.today_info))
        if p == "/api/memo":
            memo = dict(cfg.get("memo") or {})
            f = resolve(memo.pop("file", "") or "data/memo.txt")
            if f.is_file():
                memo["text"] = f.read_text(encoding="utf-8-sig").strip()
            return self.send_json(memo)
        if p == "/api/notices":
            return self.send_json(get_notices(cfg))
        if p == "/api/teammemo":
            f = team_memo_path()
            return self.send_json({"text": f.read_text(encoding="utf-8-sig").strip() if f.is_file() else ""})
        if p == "/api/events":
            return self.send_json({"today": dt.date.today().isoformat(), "items": upcoming_events()})
        if p == "/api/version":  # TV 화면이 1분마다 물어봄 → 바뀐 것만 다시 읽음
            return self.send_json({"events": stamp(events_path()), "schedule": max(stamp(schedule_json()), stamp(schedule_excel(cfg))),
                                   "memo": stamp(team_memo_path()),
                                   "notices": stamp(MAIL_STORE) + stamp(newest_match((cfg.get("notices_excel") or {}).get("path", "{source}/사내소식*.xls*"))),
                                   "menu": stamp(resolve(cfg["menu_weekly_dir"]))})
        if p in ("/", "/index.html"):
            # 화면 파일 주소 뒤에 ?v=(파일 고친 시각)을 붙여 줌 → 파일을 덮어쓰면 TV가 옛 것 대신 새 파일을 받음
            html = (STATIC / "index.html").read_text(encoding="utf-8")
            def ver(m):
                f = STATIC / m.group(2)
                return f'{m.group(1)}="{m.group(2)}?v={int(f.stat().st_mtime) if f.is_file() else 0}"'
            body = re.sub(r'(src|href)="([\w.-]+\.(?:js|css))"', ver, html).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)
        if p in ("/edit", "/edit/"):
            return self.send_file(STATIC / "edit.html")
        if p.startswith("/api/edit/"):
            return self.edit_api("GET", p[len("/api/edit/"):], cfg)
        if p == "/api/menu":
            if "debug" in url.query:  # /api/menu?debug=1 : 최근 그림들이 식단표로 인정됐는지 (점검용)
                return self.send_json(menu_debug(cfg))
            return self.send_json(get_menu(cfg))
        if p in ("/api/news", "/api/weather", "/api/stocks") and cfg.get("internet", True) is False:
            return self.send_json({"error": "인터넷 기능 꺼짐 (config.json internet: false)", "items": []})
        if p == "/api/news":
            feed = urllib.parse.parse_qs(url.query).get("feed", [""])[0]
            src = cfg.get("news", {}).get(feed)
            if not src:
                return self.send_json({"error": "unknown feed"}, 404)
            return self.send_json(cached("news:" + feed, 900, lambda: fetch_news(src)))
        if p == "/api/weather":
            return self.send_json(cached("weather", 600, lambda: fetch_weather(cfg["weather"])))
        if p == "/api/stocks":
            return self.send_json(cached("stocks", 300, lambda: fetch_stocks(cfg.get("stocks", []))))
        if p.startswith("/files/menu-weekly/"):
            folder = menu_folders(cfg["menu_weekly_dir"])[0]
            rel = urllib.parse.unquote(p.split("/", 3)[3])
            target = (folder / rel).resolve()
            if folder.resolve() not in target.parents:  # 경로 이탈 방지
                return self.send_error(404)
            return self.send_file(target)
        return super().do_GET()


def _edit_api(self, method, name, cfg):
    sec = load_secret()
    if name == "state":
        return self.send_json({"setup": bool(sec.get("edit_password"))})
    if name == "setup" and method == "POST":
        if sec.get("edit_password"):
            return self.send_json({"error": "비밀번호가 이미 정해져 있어요"}, 403)
        pw = str(self.read_body().get("password") or "")
        if len(pw) < 4:
            return self.send_json({"error": "비밀번호는 4글자 이상으로 정해 주세요"}, 400)
        save_secret({**sec, "edit_password": pw})
        return self.send_json({"ok": True})
    key = self.headers.get("X-Edit-Key", "")
    if not sec.get("edit_password") or not hmac.compare_digest(key.encode(), sec["edit_password"].encode()):
        return self.send_json({"error": "비밀번호가 맞지 않아요"}, 401)

    if name == "login":
        return self.send_json({"ok": True})
    if name == "schedule" and method == "GET":
        sites = [x["name"] for x in cfg.get("sites", [])]
        if schedule_json().is_file():
            d = load_schedule_json()
            return self.send_json({"source": "json", "updated": d.get("updated"), "projects": d.get("projects", []),
                                   "sites": sites})
        try:
            fname, projects = schedule_from_excel(cfg)
            return self.send_json({"source": "excel", "file": fname, "updated": None, "projects": projects, "sites": sites})
        except Exception as e:
            return self.send_json({"source": "none", "updated": None, "projects": [], "sites": sites, "note": str(e)})
    if name == "schedule" and method == "POST":
        body = self.read_body()
        try:
            data = save_schedule(body.get("projects") or [], body.get("base"))
        except RuntimeError as e:
            return self.send_json({"error": str(e)}, 409)
        return self.send_json({"ok": True, "updated": data["updated"], "count": len(data["projects"])})
    if name == "import" and method == "POST":
        try:
            fname, projects = schedule_from_excel(cfg)
        except Exception as e:
            return self.send_json({"error": f"엑셀을 읽지 못했어요: {e}"}, 400)
        data = save_schedule(projects)
        return self.send_json({"ok": True, "file": fname, "updated": data["updated"], "count": len(data["projects"])})
    if name == "export":
        if not schedule_json().is_file():
            return self.send_json({"error": "아직 저장된 일정이 없어요"}, 404)
        body = schedule_xlsx()
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" +
                         urllib.parse.quote(f"프로젝트일정_{dt.date.today():%Y%m%d}.xlsx"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return None
    if name == "memo":
        f = team_memo_path()
        if method == "POST":
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(str(self.read_body().get("text") or "").strip(), encoding="utf-8")
        return self.send_json({"text": f.read_text(encoding="utf-8-sig").strip() if f.is_file() else ""})
    if name == "events":
        if method == "POST":
            items = [c for c in (clean_event(e) for e in (self.read_body().get("items") or []) if isinstance(e, dict)) if c]
            cut = (dt.date.today() - dt.timedelta(days=7)).isoformat()  # 일주일 넘게 지난 행사는 정리
            items = sorted((e for e in items if (e["end"] or e["date"]) >= cut), key=lambda e: (e["date"], e["time"] or "99"))[:50]
            f = events_path()
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")
        return self.send_json({"today": dt.date.today().isoformat(), "items": load_events()})
    if name == "mail" and method == "GET":
        return self.send_json({"user": sec.get("gmail_user", ""), "has_password": bool(sec.get("gmail_app_password")),
                               "status": mailbox_mod().status})
    if name == "mail" and method == "POST":
        body = self.read_body()
        new = {**sec, "gmail_user": str(body.get("user") or "").strip()}
        if body.get("password"):
            new["gmail_app_password"] = str(body["password"]).strip()
        if not new["gmail_user"]:
            new.pop("gmail_app_password", None)
        save_secret(new)
        return self.send_json(mail_check_now() if new["gmail_user"] else {"ok": True, "message": "지메일 연결을 껐어요"})
    if name == "mail/check" and method == "POST":
        return self.send_json(mail_check_now())
    if name == "password" and method == "POST":
        pw = str(self.read_body().get("password") or "")
        if len(pw) < 4:
            return self.send_json({"error": "비밀번호는 4글자 이상으로 정해 주세요"}, 400)
        save_secret({**sec, "edit_password": pw})
        return self.send_json({"ok": True})
    return self.send_json({"error": "없는 기능"}, 404)


def _read_body(self):
    n = int(self.headers.get("Content-Length") or 0)
    if n > 5_000_000:
        raise ValueError("too large")
    return json.loads(self.rfile.read(n) or b"{}")


def _do_POST(self):
    p = urllib.parse.urlparse(self.path).path
    if not p.startswith("/api/edit/"):
        return self.send_error(404)
    try:
        return self.edit_api("POST", p[len("/api/edit/"):], load_config())
    except ValueError as e:
        return self.send_json({"error": f"잘못된 요청: {e}"}, 400)


Handler.edit_api = _edit_api
Handler.read_body = _read_body
Handler.do_POST = _do_POST


def check_news(cfg):
    """python server.py --check-news : 뉴스 출처마다 실제로 읽히는지 확인 (대비용 RSS로 넘어갔는지도 표시)"""
    for name, src in cfg.get("news", {}).items():
        print(f"== {name}")
        try:
            if isinstance(src, dict):
                fn = fetch_naver_section if src.get("type") == "naver" else fetch_headlines
                items = fn(src)["items"]
                print("  원래 출처 OK:", src["url"])
            else:
                items = fetch_rss(src)["items"]
        except Exception as e:
            print("  원래 출처 실패:", e)
            items = []
            if isinstance(src, dict) and src.get("fallback_rss"):
                try:
                    items = fetch_rss(src["fallback_rss"], newest_first=True)["items"]
                    print("  → 대비용 RSS 사용:", src["fallback_rss"])
                except Exception as e2:
                    print("  → 대비용 RSS도 실패:", e2)
        for n in items[:8]:
            print(f"  - {n['title']}  ({n['source']})")


def main():
    cfg = load_config()
    if "--check-news" in sys.argv:
        return check_news(cfg)
    port = int(cfg.get("port", 8080))
    menu_dir = resolve(cfg["menu_weekly_dir"])
    if SOURCE_DIR and SOURCE_DIR.is_dir() and "*" not in menu_dir.name and not menu_dir.exists():
        try:
            menu_dir.mkdir(parents=True)  # 식단표 폴더가 없으면 만들어 둠 (사진만 넣으면 되게)
        except OSError:
            pass
    # 예전처럼 sourceData 바로 안에 있던 schedule.json은 일정 폴더(Project Schedule)로 옮김
    old = SOURCE_DIR / "schedule.json" if SOURCE_DIR else None
    if old and old.is_file() and SCHEDULE_DIR and SCHEDULE_DIR != SOURCE_DIR and not schedule_json().exists():
        try:
            shutil.move(str(old), str(schedule_json()))
            print(f"schedule.json을 {SCHEDULE_DIR} 로 옮겼어요")
        except OSError:
            pass
    print(f"TV 대시보드: http://localhost:{port}")
    print(f"자료 폴더(sourceData): {SOURCE_DIR}" + ("" if SOURCE_DIR and SOURCE_DIR.is_dir() else "  ← 폴더가 없어요! 바탕화면에 sourceData 폴더를 만들어 주세요"))
    for label, path in (("일정", schedule_json() if schedule_json().is_file() else newest_match(cfg["excel_path"])), ("사내 공지 엑셀", newest_match((cfg.get("notices_excel") or {}).get("path", ""))),
                        ("식단표 폴더", resolve(cfg["menu_weekly_dir"]))):
        print(f"  {label}: {path}  {'OK' if path.exists() else '← 없음'}")
    threading.Thread(target=mail_loop, daemon=True).start()  # 지메일이 연결돼 있으면 15분마다 확인
    print(f"입력 화면: http://(이 PC 주소):{port}/edit")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    try:
        main()
    except OSError as e:
        if getattr(e, "winerror", None) == 10048 or e.errno in (98, 48, 10048):
            print("\n[오류] 8080 포트를 이미 다른 프로그램(예: 예전에 켠 현황판)이 쓰고 있어요. 그 창을 닫고 다시 실행해 주세요.")
        else:
            raise
    except Exception:
        import traceback
        msg = traceback.format_exc()
        (ROOT / "data").mkdir(exist_ok=True)
        (ROOT / "data" / "error.log").write_text(msg, encoding="utf-8")
        print("\n[오류] 현황판 서버가 멈췄어요. 이 창을 사진으로 찍어 보내 주세요.\n" + msg)
