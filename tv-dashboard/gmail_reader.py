"""현황판 전용 지메일에서 Power Automate가 보낸 메일을 읽어 옴 (파이썬 기본 기능만 사용)

- [TV공지] 원래 제목   → 사내 공지 (본문의 '받은시간 / 보낸사람 / 받는사람수 / 전체배포' 줄만 읽음)
- [TV식단] 파일 이름   → 첨부된 식단표 그림을 식단표 폴더에 저장
- [TV엑셀] …          → 첨부된 사내소식 엑셀을 자료 폴더에 '사내소식.xlsx'로 저장 (더 새 메일일 때만 덮어씀)
- [TV일정] 파일 이름   → 첨부된 프로젝트 일정 엑셀을 'Project Schedule' 폴더에 그 이름으로 저장 (더 새 메일일 때만)

메일함은 읽기 전용으로 열어서 메일을 지우거나 '읽음'으로 바꾸지 않는다.
"""
import datetime as dt
import email
import email.header
import email.utils
import html
import imaplib
import json
import os
import re
import threading
import time
from pathlib import Path

NOTICE_TAG = "[TV공지]"
MENU_TAG = "[TV식단]"
EXCEL_TAG = "[TV엑셀]"
SCHEDULE_TAG = "[TV일정]"
SCHEDULE_EXT = {".xlsx", ".xlsm", ".xlsb", ".xls"}
EXCEL_NAME = "사내소식.xlsx"
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".jfif", ".gif", ".webp", ".bmp"}
KEEP_DAYS = 60

_lock = threading.Lock()
status = {"last_check": None, "ok": None, "message": "아직 확인 전", "notices": 0, "menus": 0}


def _decode(s):
    if not s:
        return ""
    out = []
    for part, enc in email.header.decode_header(s):
        if isinstance(part, bytes):
            # 인코딩 표시 없이 한글이 그대로 온 제목(unknown-8bit)도 읽기: UTF-8 → 안 되면 한국어 윈도우(cp949)
            try:
                part = part.decode(enc if enc and enc != "unknown-8bit" else "utf-8")
            except (LookupError, UnicodeDecodeError):
                part = part.decode("cp949", "replace")
        out.append(part)
    return "".join(out).strip()


def _text_of(msg):
    """메일 본문을 줄 단위 글자로 (Power Automate는 HTML로 보냄 → 태그를 줄바꿈으로 바꿈). 글자·HTML 본문을 모두 이어 붙임"""
    texts = []
    for part in msg.walk():
        if part.get_content_maintype() != "text" or part.get_filename():
            continue
        try:
            body = part.get_payload(decode=True).decode(part.get_content_charset() or "utf-8", "replace")
        except Exception:
            continue
        if part.get_content_subtype() == "html":
            body = re.sub(r"(?i)<\s*(br|/p|/div|/tr|/li|/h\d)[^>]*>", "\n", body)
            body = html.unescape(re.sub(r"<[^>]+>", " ", body))
        texts.append(body)
    return "\n".join(texts)


FIELDS = {"받은시간": "received", "보낸사람": "from", "받는사람수": "rcpt_count", "전체배포": "all_list"}


def parse_notice(msg):
    subject = _decode(msg.get("Subject"))
    title = subject.split(NOTICE_TAG, 1)[1].strip() if NOTICE_TAG in subject else subject
    n = {"subject": title, "from": "", "received": ""}
    for line in _text_of(msg).splitlines():
        m = re.match(r"\s*([가-힣 ]+?)\s*[:：]\s*(.*?)\s*$", line)
        if m and m.group(1).replace(" ", "") in FIELDS:
            n[FIELDS[m.group(1).replace(" ", "")]] = m.group(2)
    if not n["received"]:  # 본문에 시간이 없으면 메일이 온 시각
        try:
            n["received"] = email.utils.parsedate_to_datetime(msg.get("Date")).isoformat()
        except Exception:
            n["received"] = dt.datetime.now().astimezone().isoformat()
    try:
        n["rcpt_count"] = int(re.sub(r"\D", "", str(n.get("rcpt_count", ""))) or 0) or None
    except ValueError:
        n["rcpt_count"] = None
    flag = str(n.get("all_list", "")).strip().lower()
    n["all_list"] = flag in ("예", "yes", "true", "y", "1", "o")
    return n


def save_menu_images(msg, folder):
    """첨부 그림을 '받은날짜_파일이름'으로 저장. 파일 수정 시각 = 메일이 온 시각 (이번 주 식단표인지 판단용)"""
    try:
        when = email.utils.parsedate_to_datetime(msg.get("Date")).timestamp()
    except Exception:
        when = time.time()
    stamp = dt.datetime.fromtimestamp(when).strftime("%Y%m%d-%H%M")
    saved = []
    for part in msg.walk():
        name = _decode(part.get_filename())
        if not name or Path(name).suffix.lower() not in IMAGE_EXT:
            continue
        safe = re.sub(r'[\\/:*?"<>|]+', "_", Path(name).name)
        target = Path(folder) / f"{stamp}_{safe}"
        if target.exists():
            continue
        data = part.get_payload(decode=True)
        if not data:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        os.utime(target, (when, when))
        saved.append(target.name)
    return saved


def save_notice_excel(msg, folder):
    """첨부 엑셀(.xlsx)을 folder/사내소식.xlsx로 저장. 지금 있는 파일보다 새 메일일 때만 (3시간마다 같은 파일이 와도 괜찮음)"""
    try:
        when = email.utils.parsedate_to_datetime(msg.get("Date")).timestamp()
    except Exception:
        when = time.time()
    target = Path(folder) / EXCEL_NAME
    if target.exists() and target.stat().st_mtime >= when:
        return False
    for part in msg.walk():
        name = _decode(part.get_filename())
        if not name or Path(name).suffix.lower() not in (".xlsx", ".xlsm"):
            continue
        data = part.get_payload(decode=True)
        if not data or data[:2] != b"PK":  # 엑셀(.xlsx)은 zip 형식 → PK로 시작
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, target)
        os.utime(target, (when, when))
        return True
    return False


def save_schedule_excel(msg, folder):
    """첨부된 일정 엑셀을 folder/원래이름 으로 저장. 파일 시각 = 메일이 온 시각 → 가장 최근 것이 화면에 쓰임.
    같은 이름 파일이 이미 있고 그게 더 새것이면 그대로 둠 (같은 메일을 다시 읽어도 괜찮음)"""
    try:
        when = email.utils.parsedate_to_datetime(msg.get("Date")).timestamp()
    except Exception:
        when = time.time()
    saved = 0
    for part in msg.walk():
        name = _decode(part.get_filename())
        if not name or Path(name).suffix.lower() not in SCHEDULE_EXT or Path(name).name.startswith(("~$", "사내소식")):
            continue
        data = part.get_payload(decode=True)
        # .xlsx/.xlsm/.xlsb = zip(PK로 시작), 옛 .xls = D0 CF 11 E0
        if not data or not (data[:2] == b"PK" or data[:4] == b"\xd0\xcf\x11\xe0"):
            continue
        safe = re.sub(r'[\\/:*?"<>|]+', "_", Path(name).name)
        target = Path(folder) / safe
        if target.exists() and target.stat().st_mtime >= when:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_name(target.name + ".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, target)
        os.utime(target, (when, when))
        saved += 1
    return saved


def _folders(imap):
    """받은편지함 + 스팸함 (회사에서 온 자동 메일이 스팸으로 갈 때가 있어서)"""
    out = ["INBOX"]
    typ, rows = imap.list()
    for row in rows or []:
        line = row.decode("utf-8", "replace") if isinstance(row, bytes) else str(row)
        if "\\Junk" in line:
            m = re.search(r'"([^"]+)"\s*$', line) or re.search(r"(\S+)\s*$", line)
            if m:
                out.append(m.group(1))
    return out


def check(user, password, store, menu_dir, host="imap.gmail.com", source_dir=None, schedule_dir=None):
    """메일함을 한 번 확인 → 새 공지는 store(json)에 더하고, 새 식단표 그림은 menu_dir에 저장"""
    with _lock:
        status["last_check"] = dt.datetime.now().isoformat(timespec="seconds")
        try:
            known = json.loads(Path(store).read_text(encoding="utf-8")) if Path(store).is_file() else {}
        except Exception:
            known = {}
        notices, seen = known.get("notices", {}), set(known.get("seen", []))
        new_n, new_m, new_x, new_s = 0, [], 0, 0
        tagged = 0   # 제목에 [TV...]가 붙은 메일 수 (점검용: 0이면 메일을 아예 못 찾은 것)
        try:
            imap = imaplib.IMAP4_SSL(host, timeout=30)
            try:
                imap.login(user, password)
                since = (dt.date.today() - dt.timedelta(days=KEEP_DAYS)).strftime("%d-%b-%Y")
                for folder in _folders(imap):
                    if imap.select(f'"{folder}"', readonly=True)[0] != "OK":
                        continue
                    typ, data = imap.uid("search", None, f"(SINCE {since})")
                    uids = (data[0] or b"").split()[-400:]
                    if not uids:
                        continue
                    typ, heads = imap.uid("fetch", b",".join(uids),
                                          "(BODY.PEEK[HEADER.FIELDS (SUBJECT MESSAGE-ID)])")
                    wanted = []
                    heads = heads or []
                    for i, item in enumerate(heads):
                        if not isinstance(item, tuple):
                            continue
                        # 메일 번호(UID) 위치가 메일 서버마다 다름: 지메일은 앞(item[0]), 네이버 등은 내용 뒤 다음 줄에 옴
                        uid = re.search(rb"UID (\d+)", item[0])
                        if not uid and i + 1 < len(heads) and isinstance(heads[i + 1], bytes):
                            uid = re.search(rb"UID (\d+)", heads[i + 1])
                        h = email.message_from_bytes(item[1])
                        subj, mid = _decode(h.get("Subject")), (h.get("Message-ID") or "").strip()
                        has_tag = any(t in subj for t in (NOTICE_TAG, MENU_TAG, EXCEL_TAG, SCHEDULE_TAG))
                        tagged += has_tag
                        if uid and has_tag and mid not in seen:
                            wanted.append((uid.group(1), mid, subj))
                    for uid, mid, subj in wanted:
                        typ, body = imap.uid("fetch", uid, "(BODY.PEEK[])")
                        raw = next((x[1] for x in body or [] if isinstance(x, tuple)), None)
                        if not raw:
                            continue
                        msg = email.message_from_bytes(raw)
                        if SCHEDULE_TAG in subj:
                            if schedule_dir:
                                new_s += save_schedule_excel(msg, schedule_dir)
                        elif EXCEL_TAG in subj:
                            if source_dir:
                                new_x += save_notice_excel(msg, source_dir)
                        elif NOTICE_TAG in subj:
                            notices[mid or subj] = parse_notice(msg)
                            new_n += 1
                        else:
                            new_m += save_menu_images(msg, menu_dir)
                        seen.add(mid)
            finally:
                try:
                    imap.logout()
                except Exception:
                    pass
        except imaplib.IMAP4.error as e:
            status.update(ok=False, message=f"로그인 실패: 메일 주소와 앱 비밀번호, IMAP 사용 설정을 확인해 주세요 ({e})")
            return dict(status)
        except OSError as e:
            status.update(ok=False, message=f"메일 서버({host})에 연결하지 못함 · 인터넷이나 와이파이 차단 확인: {e}")
            return dict(status)
        # 오래된 공지는 정리
        cut = dt.datetime.now().astimezone() - dt.timedelta(days=KEEP_DAYS)
        def fresh(n):
            try:
                d = dt.datetime.fromisoformat(str(n.get("received")).replace("Z", "+00:00"))
                return (d if d.tzinfo else d.astimezone()) >= cut
            except ValueError:
                return True
        notices = {k: v for k, v in notices.items() if fresh(v)}
        Path(store).parent.mkdir(parents=True, exist_ok=True)
        Path(store).write_text(json.dumps({"notices": notices, "seen": sorted(seen)[-2000:]}, ensure_ascii=False, indent=1),
                               encoding="utf-8")
        status.update(ok=True, notices=len(notices), menus=status.get("menus", 0) + len(new_m),
                      message=f"확인 완료 · [TV] 메일 {tagged}통 · 새 일정 엑셀 {new_s}개 · 새 공지 엑셀 {new_x}개 · 새 식단표 {len(new_m)}장" + (f" · 새 공지 메일 {new_n}건" if new_n else ""))
        return dict(status)


def stored_notices(store):
    try:
        return list(json.loads(Path(store).read_text(encoding="utf-8")).get("notices", {}).values())
    except Exception:
        return []
