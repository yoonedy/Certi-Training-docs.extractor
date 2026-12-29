/* TV 대시보드: 페이지 회전 + 각 페이지 렌더링.
 * URL 옵션 — ?page=1|2|3 : 해당 페이지 고정(설치·점검용), ?today=2026-10-19 : 기준일 바꿔 보기 */
(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const SVG_NS = "http://www.w3.org/2000/svg";
  const W = 1920, H = 1080;
  let CFG = null, OFFLINE = false;

  // ───────────────────────── 공통

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

  function today() {
    const t = params.get("today");
    if (t) return ScheduleLogic.parseDate(t);
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  }

  async function getJSON(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
      if (!r.ok) throw new Error(url + " → " + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function svg(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  function fitStage() {
    const s = Math.min(innerWidth / W, innerHeight / H);
    $("stage").style.transform = `scale(${s}) translate(-50%, -50%)`;
  }

  function fmtUpdate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "—";
    const h = d.getHours();
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} · ${h < 12 ? "AM" : "PM"} ${pad(h % 12 || 12)}:${pad(d.getMinutes())}`;
  }

  // ───────────────────────── 페이지 회전

  const PAGES = [
    { id: "page-map", title: "KR AUEN PROJECT OVERVIEW" },
    { id: "page-board", title: "KR AUEN PROJECT SCHEDULE" },
    { id: "page-info", title: "KR AUEN NEWS & LIFE" },
    { id: "page-events", title: "KR AUEN TEAM EVENTS", disabled: true }, // 입력 화면에 행사가 있을 때만
  ];
  let pageIdx = 0, pageTimer = null;

  function showPage(i) {
    const enabled = PAGES.filter((p) => !p.disabled);
    pageIdx = (i + enabled.length) % enabled.length;
    const page = enabled[pageIdx];
    for (const p of PAGES) $(p.id).classList.toggle("active", p === page);
    if ($("detail")) $("detail").classList.remove("open");
    $("stage").dataset.page = page.id; // 3페이지는 상단 날짜·날씨를 큰 '오늘' 칸으로 대신 보여줌
    $("page-title").textContent = page.title;
    if (page.id === "page-board") startBoardPaging();
    $("dots").innerHTML = enabled.map((p, k) => `<i class="${k === pageIdx ? "on" : ""}"></i>`).join("");
    if (params.has("page")) return;
    clearTimeout(pageTimer);
    let secs = (CFG.rotation_seconds || [])[PAGES.indexOf(page)] || 40;
    if (page.id === "page-events") { evHero = 0; renderEventsPage(); secs = Math.max(secs, evLive().length * 40); } // 행사마다 40초
    if (page.id === "page-board" && !boardScroll()) secs = Math.max(secs, boardPages() * (CFG.board_page_seconds || 15)); // 장 넘기기면 모든 장을 다 보여줌
    // 상세 팝업을 보고 있는 동안에는 다음 페이지로 넘기지 않고 기다림
    const go = () => ($("detail").classList.contains("open") ? (pageTimer = setTimeout(go, 3000)) : showPage(pageIdx + 1));
    pageTimer = setTimeout(go, secs * 1000);
  }

  // 손으로 넘기기 (터치 TV에서 밀기 · 키보드 ←/→). 현황판은 장(1/2/3)부터 넘기고 끝 장에서 다음 페이지로
  function flip(dir) {
    const onBoard = $("page-board").classList.contains("active");
    const next = boardPage + dir;
    if (onBoard && board && !boardScroll() && next >= 0 && next < boardPages()) {
      boardPage = next;
      renderBoardPage();
      startBoardTimer();
      if (!params.has("page")) { // 남은 장 수만큼 현황판에 더 머묾
        clearTimeout(pageTimer);
        const secs = CFG.board_page_seconds || 15;
        pageTimer = setTimeout(() => showPage(pageIdx + 1), (boardPages() - boardPage) * secs * 1000);
      }
      return;
    }
    showPage(pageIdx + dir);
  }

  addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") flip(1);
    if (e.key === "ArrowLeft") flip(-1);
  });

  // 누가 화면을 만지고 있으면(스크롤·터치) touch_hold_seconds 동안 다음 페이지로 넘어가지 않음
  function holdPage() {
    if (params.has("page")) return;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => showPage(pageIdx + 1), (CFG.touch_hold_seconds || 60) * 1000);
  }
  addEventListener("wheel", holdPage, { passive: true });

  let swipe = null;
  addEventListener("pointerdown", (e) => { swipe = { x: e.clientX, y: e.clientY, t: Date.now() }; holdPage(); });
  addEventListener("pointerup", (e) => {
    if (!swipe) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y, quick = Date.now() - swipe.t < 1200;
    swipe = null;
    if (quick && Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 1.5) flip(dx < 0 ? 1 : -1); // 왼쪽으로 밀면 다음
  });
  addEventListener("pointercancel", () => { swipe = null; });

  // ───────────────────────── 1. 지도

  const M = window.KOREA_MAP;
  function project(lat, lon) {
    const p = M.projection;
    return { x: p.x0 + (lon - p.lonMin) * p.kx, y: p.y0 + (p.latMax - lat) * p.k };
  }

  const PROVINCE_FILL = {
    "11": "#efe5d8", "21": "#efe5d8", "22": "#efe5d8", "23": "#efe5d8", "24": "#efe5d8", "25": "#efe5d8",
    "26": "#efe5d8", "29": "#efe5d8",
    "31": "#dde9cc", "32": "#e5def2", "33": "#fbe6be", "34": "#d6e6f2", "35": "#f7dbe2",
    "36": "#d9e9d1", "37": "#dbe2f5", "38": "#f8dfc8",
  };
  const PROVINCE_LABELS = [
    ["경기", 37.93, 127.28], ["강원", 37.82, 128.35], ["충북", 36.78, 127.72], ["충남", 36.42, 126.93],
    ["전북", 35.66, 127.05], ["전남", 34.92, 126.9], ["경북", 36.8, 128.7], ["경남", 35.33, 128.2],
  ];
  const CITIES = [
    ["서울", 37.566, 126.978], ["강릉", 37.752, 128.876], ["대전", 36.35, 127.385], ["전주", 35.824, 127.148],
    ["대구", 35.871, 128.601], ["포항", 36.019, 129.343], ["부산", 35.18, 129.075], ["광주", 35.16, 126.853],
    ["여수", 34.76, 127.662],
  ];
  const WAVES = [[468, 180], [1270, 180], [620, 300], [1400, 330], [580, 560], [1330, 790], [620, 850]];

  let carPath = null, carEl = null, carLen = 0;

  function drawBaseMap() {
    const root = $("map-svg");
    root.innerHTML = "";
    const base = svg("g", {}, root);

    for (const [x, y] of WAVES) svg("path", { class: "wave", d: `M${x},${y} q10,-9 20,0 t20,0 t20,0` }, base);
    svg("text", { class: "sea-label", x: 545, y: 800 }, base).textContent = "서 해";
    svg("text", { class: "sea-label", x: 1326, y: 420 }, base).textContent = "동 해";
    svg("text", { class: "sea-label", x: 1240, y: 850 }, base).textContent = "남 해";

    for (const p of M.provinces) {
      svg("path", { class: "province", d: p.d, fill: PROVINCE_FILL[p.code] || "#eee" }, base);
    }
    // 울릉도·독도 인셋
    svg("rect", { class: "inset-box", x: 1287, y: 190, width: 132, height: 92, rx: 10 }, base);
    svg("circle", { cx: 1318, cy: 232, r: 11, fill: "#dbe2f5", stroke: "#8a9bb5", "stroke-width": 1.6 }, base);
    svg("circle", { cx: 1384, cy: 243, r: 6, fill: "#dbe2f5", stroke: "#8a9bb5", "stroke-width": 1.6 }, base);
    svg("text", { class: "inset-label", x: 1318, y: 263, "font-size": 14 }, base).textContent = "울릉도";
    svg("text", { class: "inset-label", x: 1384, y: 269 }, base).textContent = "독도";
    // 제주 인셋
    svg("rect", { class: "inset-box", x: 462, y: 884, width: 156, height: 128, rx: 12 }, base);
    svg("text", { class: "inset-label", x: 540, y: 911, "font-size": 18 }, base).textContent = "제주";
    svg("path", { class: "province", d: M.jeju, fill: "#d9e9d1" }, base);

    for (const [name, la, lo] of PROVINCE_LABELS) {
      const p = project(la, lo);
      svg("text", { class: "prov-label", x: p.x, y: p.y }, base).textContent = name;
    }

    // 자동차가 도는 해안 외곽 도로
    carPath = svg("path", { d: M.carRoute, fill: "none", stroke: "none" }, base);
    carLen = carPath.getTotalLength();
    // 화면에서 시계방향(서해안 북상 → 동해안 남하 → 남해안 서진)으로 돌도록 경로 방향 확인
    let area = 0, prev = carPath.getPointAtLength(0);
    for (let i = 1; i <= 200; i++) {
      const pt = carPath.getPointAtLength((carLen * i) / 200);
      area += prev.x * pt.y - pt.x * prev.y;
      prev = pt;
    }
    carDir = area > 0 ? 1 : -1; // SVG는 y가 아래로 커지므로 양수 = 시계방향

    svg("g", { id: "memo-line" }, root);
    svg("g", { id: "city-layer" }, root);
    svg("g", { id: "connector-layer" }, root);
    svg("g", { id: "pin-layer" }, root);
    drawHome(root);
    carEl = buildCar(root);
  }

  function buildCar(parent) {
    // 오른쪽을 바라보는 ABB 오픈카 (바퀴 바닥이 y=0)
    const g = svg("g", { id: "car" }, parent);
    const body = svg("g", { transform: "translate(-34,-44)" }, g);
    body.innerHTML = `
      <defs>
        <linearGradient id="carBody" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#f1f3f7"/><stop offset="1" stop-color="#c9cfda"/></linearGradient>
        <linearGradient id="carShirt" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b92f0"/><stop offset="1" stop-color="#2456b8"/></linearGradient>
        <radialGradient id="carTire" cx=".35" cy=".35" r=".75"><stop offset="0" stop-color="#4a5163"/><stop offset="1" stop-color="#161a22"/></radialGradient>
      </defs>
      <ellipse cx="35" cy="46.5" rx="33" ry="4.2" fill="rgba(20,25,40,.22)"/>
      <rect x="19" y="13" width="5" height="12" rx="2" fill="#4a5160" stroke="#2a2f3b" stroke-width="1.6"/>
      <path d="M26,25 L26,17 Q26,13.5 30,13.5 L34,13.5 Q37.5,13.5 37.5,17 L37.5,25Z" fill="url(#carShirt)" stroke="#2a2f3b" stroke-width="1.6"/>
      <path d="M37,18 L41,22" stroke="#2a2f3b" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="31.5" cy="8" r="5.5" fill="#f6d7b8" stroke="#2a2f3b" stroke-width="1.6"/>
      <path d="M25,6.5 Q25.5,-1 31.5,-1 Q37.5,-1 38,6.5 Z" fill="#f7c21b" stroke="#2a2f3b" stroke-width="1.6"/>
      <rect x="23.5" y="5.4" width="16.5" height="2.4" rx="1.2" fill="#f7c21b" stroke="#2a2f3b" stroke-width="1.2"/>
      <path d="M44,23.5 L40.5,13 L42.5,13 L47,23.5Z" fill="#cfe3f3" stroke="#2a2f3b" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M2,38 L2,30 Q2,25.5 8,25 L60,24.5 Q68,25.5 68,31 L68,38 Q68,40 66,40 L4,40 Q2,40 2,38Z" fill="url(#carBody)" stroke="#2a2f3b" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M7,27.5 L61,27 Q65,27.6 65.5,30" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".9"/>
      <g class="wheel" transform="translate(16,40)"><circle r="6.5" fill="url(#carTire)"/><circle r="2.6" fill="#d6dbe4"/><path d="M0,-5.6V5.6M-5.6,0H5.6" stroke="#d6dbe4" stroke-width="1.4"/></g>
      <g class="wheel" transform="translate(54,40)"><circle r="6.5" fill="url(#carTire)"/><circle r="2.6" fill="#d6dbe4"/><path d="M0,-5.6V5.6M-5.6,0H5.6" stroke="#d6dbe4" stroke-width="1.4"/></g>
`;
    return g;
  }

  // 차는 해안선을 따라 시계방향으로 돈다. 왼쪽으로 달릴 땐 좌우 반전해서 앞을 보게 하고(로고는 다시 뒤집어 바르게),
  // 차체는 기울이지 않고 화면에서 늘 수평을 유지한다 (해안선 굴곡과 상관없이).
  // 북쪽 끝은 상단 바(높이 64)에 가려지므로 그 아래 선을 따라 달리게 함
  const CAR_MIN_Y = 112;
  function carPoint(len) {
    const pt = carPath.getPointAtLength(len);
    return { x: pt.x, y: Math.max(pt.y, CAR_MIN_Y) };
  }
  let carDir = 1, carFace = 1, carScaleX = 1, lastNow = 0, spin = 0, coastAt = 0;

  // ── 자동차: 천안(사무소) → 현장 → 천안 → 다음 현장 → 천안 … 을 반복 (도 경계선을 따라 달림)
  //    현장 = 지금 지도에 핀이 있는 곳. 프로젝트가 끝나 핀이 없어지면 다음 출발부터 빠지고, 새 핀은 저절로 들어감
  //    핀이 하나도 없으면 예전처럼 해안선을 따라 돎
  const CAR_SPEED = 24;      // px/s (천천히 · 34에서 더 느리게)
  const CAR_PAUSE = 1;       // 현장·사무소에 도착하면 멈추는 시간(초)
  const CAR_SIDE = 40;       // 핀을 가리지 않게 핀 왼쪽에 섬
  let carStops = [], carNext = 0, carAtHome = true, carLeg = null, carPos = null, carWait = 0, roadGraph = null;

  function homePoint() {
    const h = CFG.car_home || { name: "천안", lat: 36.815, lon: 127.114 };
    return project(h.lat, h.lon);
  }
  function drawHome(root) {
    const h = homePoint(), name = (CFG.car_home && CFG.car_home.name) || "천안";
    const layer = $("home-svg") || root;
    if (layer !== root) layer.innerHTML = "";
    const g = svg("g", { id: "home-mark" }, layer);
    // 공장 아이콘(톱니 지붕 + 굴뚝, 벽면에 ABB 로고) 아래에 '천안'을 가운데 맞춰 표시
    const f = svg("g", { transform: `translate(${h.x},${h.y}) scale(.82)` }, g);
    f.innerHTML = `
      <ellipse cx="0" cy="1.5" rx="30" ry="4" fill="rgba(30,35,50,.12)"/>
      <rect x="15" y="-33" width="6" height="16" rx="1" fill="#3a4150"/>
      <path d="M-27,-17 L-27,-27 L-15,-19 L-15,-27 L-3,-19 L-3,-27 L9,-19 L9,-27 L24,-17 Z" fill="#3a4150" stroke="#3a4150" stroke-width="2" stroke-linejoin="round"/>
      <rect x="-27" y="-18" width="54" height="18" rx="2.5" fill="#fff" stroke="#3a4150" stroke-width="2.2"/>
      <image href="abb-logo.png" x="-15" y="-14.4" width="30" height="${(30 * 66 / 174).toFixed(2)}"/>`;
    svg("text", { class: "home-label", x: h.x, y: h.y + 17, "text-anchor": "middle" }, g).textContent = name;
  }

  // 고속도로망을 단순화한 길 (길은 그리지 않고 차가 이 길을 따라 부드럽게 달림)
  const HW_NODES = {
    서울: [37.55, 127.0], 인천: [37.46, 126.7], 수원: [37.27, 127.06], 평택: [36.99, 127.09], 천안: [36.815, 127.114],
    당진: [36.89, 126.63], 서산: [36.78, 126.45], 보령: [36.33, 126.61], 군산: [35.97, 126.74], 목포: [34.81, 126.39],
    공주: [36.45, 127.12], 논산: [36.2, 127.09], 청주: [36.64, 127.49], 대전: [36.35, 127.38], 전주: [35.82, 127.15],
    광주: [35.16, 126.85], 순천: [34.95, 127.49], 여수: [34.76, 127.66], 진주: [35.18, 128.11], 창원: [35.23, 128.58],
    부산: [35.18, 129.07], 울산: [35.54, 129.31], 경주: [35.86, 129.22], 포항: [36.02, 129.34], 대구: [35.87, 128.6],
    구미: [36.12, 128.34], 김천: [36.12, 128.11], 충주: [36.99, 127.93], 원주: [37.34, 127.92], 강릉: [37.75, 128.88],
    삼척: [37.45, 129.16], 안동: [36.57, 128.73], 영덕: [36.41, 129.37],
  };
  const HW_ROADS = [
    "서울-수원-천안-대전-김천-구미-대구-경주-부산", "경주-울산-부산", "경주-포항",   // 경부 · 울산 · 포항
    "서울-인천", "인천-평택-당진-서산-보령-군산-목포", "수원-평택-천안",               // 서해안
    "천안-공주-논산-전주", "대전-논산", "전주-광주-목포",                               // 논산천안 · 호남
    "광주-순천-여수", "순천-진주-창원-부산", "대전-진주",                               // 남해 · 통영대전
    "천안-청주-충주-원주-서울", "원주-강릉-삼척-영덕-포항", "원주-안동-대구", "충주-김천", "안동-영덕", "청주-대전",
  ];
  function buildRoads() {
    const pt = {}, adj = {};
    for (const [n, [la, lo]] of Object.entries(HW_NODES)) { pt[n] = project(la, lo); adj[n] = []; }
    pt["천안"] = homePoint();
    for (const r of HW_ROADS) {
      const ns = r.split("-");
      for (let k = 1; k < ns.length; k++) {
        const a = ns[k - 1], b = ns[k], w = Math.hypot(pt[a].x - pt[b].x, pt[a].y - pt[b].y);
        adj[a].push([b, w]); adj[b].push([a, w]);
      }
    }
    return { pt, adj };
  }
  const nearestHW = (p) => Object.keys(roadGraph.pt).reduce((a, n) =>
    Math.hypot(roadGraph.pt[n].x - p.x, roadGraph.pt[n].y - p.y) < Math.hypot(roadGraph.pt[a].x - p.x, roadGraph.pt[a].y - p.y) ? n : a);
  function roadPath(from, to) {
    if (!roadGraph) roadGraph = buildRoads();
    const { pt, adj } = roadGraph, s = nearestHW(from), t = nearestHW(to);
    const dist = { [s]: 0 }, prev = {}, todo = new Set(Object.keys(pt));
    while (todo.size) {
      let u = null;
      for (const n of todo) if (dist[n] !== undefined && (u === null || dist[n] < dist[u])) u = n;
      if (u === null || u === t) break;
      todo.delete(u);
      for (const [v, w] of adj[u]) if (dist[v] === undefined || dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
    }
    const via = [];
    for (let n = t; n; n = prev[n]) via.unshift(pt[n]);
    if (via[0] !== pt[s]) via.length = 0;
    // 출발·도착 바로 옆 갈림목은 건너뜀 (되돌아가는 움직임 방지)
    const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 80;
    if (via.length && near(from, via[0])) via.shift();
    if (via.length && near(to, via[via.length - 1])) via.pop();
    // 목적지에서 멀어지는 갈림목은 건너뜀 (갔다가 되돌아오는 갈팡질팡 방지)
    const dd = (p) => Math.hypot(p.x - to.x, p.y - to.y);
    const fwd = [];
    let cur = from;
    for (const v of via) if (dd(v) < dd(cur) - 10) { fwd.push(v); cur = v; }
    return smooth([from, ...fwd, to]);
  }
  // 꺾이는 곳을 둥글게 (Catmull-Rom 곡선)
  function smooth(ctrl) {
    const out = [];
    for (let k = 0; k < ctrl.length - 1; k++) {
      const p0 = ctrl[Math.max(0, k - 1)], p1 = ctrl[k], p2 = ctrl[k + 1], p3 = ctrl[Math.min(ctrl.length - 1, k + 2)];
      for (let q = 0; q < 12; q++) {
        const u = q / 12, u2 = u * u, u3 = u2 * u;
        const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
        out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
      }
    }
    out.push(ctrl[ctrl.length - 1]);
    return out;
  }

  // 차가 도는 순서 (손그림 그대로)
  //   ① 천안 → 수도권(천안 위쪽 현장들) 한 바퀴 → 천안
  //   ② 천안 → 동쪽(울산 등) → ③ 남해안(여수·광양) → ④ 서쪽(서산·당진 등이 있으면 들름) → 천안
  //   천안에서는 공장 옆에 멈춰 서서 다음 방향으로 차를 돌린 뒤 출발 (공장 아이콘을 가로지르지 않음)
  const STOP_MERGE = 90;     // 이 거리(px) 안의 핀들은 차가 한 번만 들름
  const STOP_NEAR_HOME = 75; // 천안에서 이보다 가까운 핀은 따로 들르지 않음
  const HOME_PAUSE = 2;      // 천안에서 멈추는 시간(초)
  const HOME_CLEAR = 62;     // 공장 아이콘 둘레 이 반경 안으로는 들어가지 않음
  function setCarStops(pins) {
    const seen = new Set(), h = homePoint();
    const ang = (p) => Math.atan2(p.y - h.y, p.x - h.x);           // 화면 기준: 위쪽(북) = -90°
    const NORTH = (60 * Math.PI) / 180;                               // 북쪽 ±60° 안 = 수도권 쪽
    const isNorth = (p) => Math.abs(ang(p) + Math.PI / 2) <= NORTH;
    // 핀이 다닥다닥 붙은 곳(수원·판교·분당처럼)은 차가 한 번만 들름 → 핀 하나하나에 서느라 갈팡질팡하지 않게
    //   (핀은 지도에 그대로 각각 표시됨. 차가 서는 곳만 묶음)
    const groups = [];
    for (const p of pins) {
      if (Math.hypot(p.x - h.x, p.y - h.y) < STOP_NEAR_HOME) continue;          // 천안 바로 옆 현장은 천안에 설 때 같이 들른 셈
      const g = groups.find((q) => q.some((r) => Math.hypot(r.x - p.x, r.y - p.y) < STOP_MERGE));
      if (g) g.push(p); else groups.push([p]);
    }
    const stops = groups.map((g) => ({ x: g.reduce((a, p) => a + p.x, 0) / g.length, y: Math.max(...g.map((p) => p.y)) }));
    const TAU = 2 * Math.PI;
    // ① 수도권: 서쪽에서 시작해 시계방향(서 → 북 → 동)
    const north = stops.filter(isNorth).sort((a, b) => ((ang(a) + TAU) % TAU) - ((ang(b) + TAU) % TAU));
    // ②~④ 나머지: 북동쪽에서 시작해 시계방향(동 → 남 → 서)
    const from = -Math.PI / 2 + NORTH;
    const rest = stops.filter((p) => !isNorth(p)).sort((a, b) => ((ang(a) - from + TAU) % TAU) - ((ang(b) - from + TAU) % TAU));
    carStops = north.length && rest.length ? [...north, { home: true }, ...rest] : [...north, ...rest];
    void seen;
    if (!carStops.length) carLeg = null;
    else if (!carLeg && !carWait) { carPos = null; carAtHome = true; carNext = 0; } // 해안선을 돌던 중이면 천안에서 새로 출발
    if (carNext > carStops.length) carNext = carStops.length;
  }
  // 현장에서는 핀 끝 바로 아래에 섬 (옆 핀으로 파고들지 않게), 천안에서는 공장 왼쪽 옆
  const parkAt = (p, home) => (home ? { x: p.x - 70, y: p.y + 4 } : { x: p.x, y: p.y + 24 });
  const SHORT_HOP = 230;     // 이보다 가까운 현장끼리는 고속도로를 찾지 않고 곧장 감
  // 길이 공장 아이콘 위를 지나가면 아이콘 바깥으로 비켜 가게
  function avoidHome(pts) {
    const h = homePoint(), c = { x: h.x, y: h.y - 8 };
    return pts.map((p) => {
      const dx = p.x - c.x, dy = p.y - c.y, d = Math.hypot(dx, dy);
      if (d >= HOME_CLEAR) return p;
      const ux = d > 1 ? dx / d : -1, uy = d > 1 ? dy / d : 0;
      return { x: c.x + ux * HOME_CLEAR, y: c.y + uy * HOME_CLEAR };
    });
  }
  function straight(a, b) {
    const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6)), out = [];
    for (let k = 0; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
    return out;
  }
  function nextLeg() {
    let target;
    const wasHome = carAtHome, h = homePoint();
    const s = carStops[carNext];
    if (s && !s.home) { target = parkAt(s, false); carAtHome = false; carNext++; }
    else { target = parkAt(homePoint(), true); carAtHome = true; carNext = s ? carNext + 1 : 0; } // 수도권 한 바퀴 뒤 천안에 한 번 섬
    // 천안 공장 왼쪽에 서 있다가 동쪽·남쪽(울산 등)으로 갈 때는 공장 아래쪽으로 돌아 나감 (위로 돌아 수도권 쪽으로 가는 것처럼 보이지 않게)
    //   동쪽에서 천안으로 돌아올 때도 같은 길로 들어옴
    const south = { x: h.x - 24, y: h.y + 74 };
    const eastOf = (p) => p.x > h.x + 40 && p.y > h.y - 40;
    let a = carPos, b = target, head = [], tail = [];
    if (wasHome && !carAtHome && eastOf(target)) { head = straight(carPos, south); a = south; }
    if (carAtHome && !wasHome && eastOf(carPos)) { tail = straight(south, target); b = south; }
    const hop2 = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = hop2 < SHORT_HOP ? straight(a, b) : roadPath(a, b);
    const pts = avoidHome([...head, ...mid.slice(head.length ? 1 : 0), ...tail.slice(1)]);
    const cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y));
    const len = cum[cum.length - 1];
    carLeg = { pts, cum, len, t: 0, dur: Math.max(1, len / CAR_SPEED) };
  }
  function legPoint(L, d) {
    d = Math.max(0, Math.min(L.len, d));
    let lo = 0, hi = L.cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.cum[m] <= d) lo = m; else hi = m; }
    const a = L.pts[lo], b = L.pts[hi], seg = L.cum[hi] - L.cum[lo] || 1, f = (d - L.cum[lo]) / seg;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  }

  function drawCar(p, dirX, step, dt, dir) {
    if (window.Car3D) { window.Car3D.draw(p, dir, step, dt); return; }
    if (dirX < -0.3) carFace = -1; else if (dirX > 0.3) carFace = 1;
    carScaleX += Math.max(-dt / 0.15, Math.min(dt / 0.15, carFace - carScaleX));
    const sx = Math.abs(carScaleX) < 0.05 ? 0.05 * Math.sign(carFace) : carScaleX;
    carEl.setAttribute("transform", `translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) scale(${sx.toFixed(3)},1) scale(.79)`);   // 기존(.95)과 2/3 크기(.63)의 중간
    spin = (spin + (step / 6.5) * 180 / Math.PI) % 360;
    carEl.querySelectorAll(".wheel").forEach((w, i) => w.setAttribute("transform", `translate(${i ? 54 : 16},40) rotate(${spin.toFixed(1)})`));
  }

  function animateCar(now) {
    const dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0;
    lastNow = now;
    if (carEl && $("page-map").classList.contains("active")) {
      if (carStops.length) {
        if (!carPos) carPos = parkAt(homePoint(), true);
        if (carWait > 0) {
          carWait -= dt;
          // 멈춰 있는 동안 다음 갈 방향으로 차를 천천히 돌림
          const L = carLeg, q = L && legPoint(L, 40);
          drawCar(carPos, 0, 0, dt, q ? { x: q.x - carPos.x, y: q.y - carPos.y } : null);
        }
        else {
          if (!carLeg) nextLeg();
          const L = carLeg, before = carPos;
          L.t = Math.min(1, L.t + dt / L.dur);
          // 처음과 끝 1초 정도만 부드럽게 가속·감속
          const r = Math.min(0.5, 1 / L.dur), tt = L.t;
          const e = tt < r ? (tt * tt) / (2 * r * (1 - r)) : tt > 1 - r ? 1 - ((1 - tt) * (1 - tt)) / (2 * r * (1 - r)) : (tt - r / 2) / (1 - r);
          const d = e * L.len;
          carPos = legPoint(L, d);
          const ahead = legPoint(L, d + 30), back = legPoint(L, d - 30);
          drawCar(carPos, (ahead.x - back.x) / (Math.hypot(ahead.x - back.x, ahead.y - back.y) || 1), Math.hypot(carPos.x - before.x, carPos.y - before.y), dt, { x: ahead.x - back.x, y: ahead.y - back.y });
          if (L.t >= 1) { carLeg = null; carWait = carAtHome ? HOME_PAUSE : CAR_PAUSE; nextLeg(); }
        }
      } else if (carPath && carLen) {
        // 핀이 없을 때: 해안선 한 바퀴
        coastAt = (coastAt + 25 * dt) % carLen;
        const at = carDir > 0 ? coastAt : carLen - coastAt;
        const p = carPoint(at);
        const ahead = carPoint((at + 80 * carDir + carLen) % carLen), behind = carPoint((at - 80 * carDir + carLen) % carLen);
        const dist = Math.hypot(ahead.x - behind.x, ahead.y - behind.y) || 1;
        carPos = p;
        drawCar(p, (ahead.x - behind.x) / dist < -0.55 ? -1 : 1, 25 * dt, dt, { x: ahead.x - behind.x, y: ahead.y - behind.y });
      }
    }
    requestAnimationFrame(animateCar);
  }

  function pinPath(color) {
    return `<path class="pin-body" d="M0,0 C-5,-12 -19,-22 -19,-37 A19,19 0 1 1 19,-37 C19,-22 5,-12 0,0Z" fill="${color}" stroke="#2a2f3b" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  const COLOR = { imminent: "#e3263b", site: "#2f6fe0", fat: "#7a55f0", abb: "#4a5160", annual: "#16a06b" };

  const COL = {
    left: { x: 62, w: 383, top: 166, bottom: 1012 },
    right: { x: 1440, w: 420, top: 140, bottom: 1012 },
  };
  const GAP = 26;

  function peopleHTML(g) {
    return `PM <b>${esc(g.pm)}</b>${g.eng.length ? " ENG <b>" + esc(g.eng.join(", ")) + "</b>" : ""}`;
  }

  function cardHTML(site) {
    const g = site.groups[0];
    const cat = g.st.category;
    return `<div class="card ${cat === "imminent" ? "imminent" : ""}">
      <div class="row1"><span class="badge ${cat}">${esc(g.st.badge)}</span><span class="kr-no">KR-${esc(g.no)}</span></div>
      <div class="title">${esc(g.title)}</div>
      <div class="people">${peopleHTML(g)}</div></div>`;
  }

  function clusterHTML(site, limit) {
    const shown = site.groups.slice(0, limit);
    const rest = site.groups.length - shown.length;
    const sub = (site.site && site.site.subtitle) || "";
    return `<div class="card cluster">
      <div class="c-head"><h4>${esc(site.name)} 현장</h4><span class="count">${site.groups.length}건</span></div>
      <div class="c-sub">${esc(sub) || "&nbsp;"}</div>
      <ul>${shown.map((g) => `<li>
        <div class="l1"><span class="nm"><i class="c-${g.st.category}"></i>${esc(g.title)}</span>${g.loadLevel ? `<span class="hl ${g.loadLevel}">${LOAD_TXT[g.loadLevel]}</span>` : ""}</div>
        <div class="l2"><span>${peopleHTML(g).replace(/<\/?b>/g, "")}</span><span class="st ${g.st.category}">${esc(g.st.badge)}</span></div>
      </li>`).join("")}</ul>${rest > 0 ? `<div class="more">외 ${rest}건</div>` : ""}</div>`;
  }

  // 인력 부하 단계 이름 (예전 현황판과 같은 영어 표기)
  const LOAD_TXT = { HIGH: "High", EXTREME: "Extremely High", high: "High", extreme: "Extremely High" };

  function warnHTML(over, month) {
    const sites = [...new Set(over.flatMap((o) => o.sites))];
    const where = sites.length === 1 ? `모두 ${sites[0]} 현장` : sites.join(" · ");
    const byLevel = ["EXTREME", "HIGH"].map((lv) => [lv, over.filter((o) => o.level === lv)]).filter(([, a]) => a.length);
    return `<div class="card warn">
      <div class="head">${month}월 현장 부하 경고</div>
      ${byLevel.map(([lv, a], i) => `<div class="row"><span class="level ${lv}">${LOAD_TXT[lv]}</span><span class="who">${a.map((o) => esc(o.name)).join(" · ")}</span>${i === 0 ? `<span class="where">${esc(where)}</span>` : ""}</div>`).join("")}
    </div>`;
  }

  function placeEl(html, col) {
    const wrap = document.createElement("div");
    wrap.innerHTML = html.trim();
    const el = wrap.firstChild;
    el.style.left = col.x + "px";
    el.style.width = col.w + "px";
    el.style.top = "0px";
    $("map-cards").appendChild(el);
    return el;
  }

  function renderMap(data) {
    const t = today();
    const model = ScheduleLogic.buildModel(data.projects || [], CFG, t);
    lastModel = model;
    $("map-cards").innerHTML = "";
    $("connector-layer").innerHTML = "";
    $("pin-layer").innerHTML = "";
    $("city-layer").innerHTML = "";

    // 핀 좌표
    const items = model.sites.map((s) => ({
      s, pin: s.site ? project(s.site.lat, s.site.lon) : null,
      kind: s.groups.length > 1 ? "cluster" : "card", limit: s.groups.length,
    }));

    // 자동차가 들를 곳 = 지금 핀이 있는 현장들 (프로젝트가 끝나 핀이 없어지면 다음 새로고침 때 경로에서 빠짐)
    setCarStops(items.filter((i) => i.pin).map((i) => i.pin));

    // 도시 표시 (핀이 있는 도시는 생략)
    const pinned = new Set(items.filter((i) => i.pin).map((i) => i.s.name));
    for (const [name, la, lo] of CITIES) {
      if (pinned.has(name)) continue;
      const p = project(la, lo);
      svg("circle", { class: "city-dot", cx: p.x, cy: p.y, r: 5.5 }, $("city-layer"));
      svg("text", { class: "city-label", x: p.x + 11, y: p.y + 6 }, $("city-layer")).textContent = name;
    }

    // 부하 경고 카드 (오른쪽 맨 위, 핀 없음)
    const fixed = { left: [], right: [] };
    if (model.overloaded.length) {
      const el = placeEl(warnHTML(model.overloaded, t.getMonth() + 1), COL.right);
      el.style.pointerEvents = "auto"; el.onclick = () => openLoad(model.overloaded, t.getMonth() + 1);   // 누르면 누가 어느 현장에 겹치는지
      fixed.right.push({ el, h: el.offsetHeight });
    } else { // 부하가 없을 때도 자리는 그대로 두고 안내만
      const el = placeEl(`<div class="card warn none"><div class="head">${t.getMonth() + 1}월 현장 부하 경고</div>
        <div class="none-txt">현장 부하가 생기면 여기에 표시됩니다</div></div>`, COL.right);
      fixed.right.push({ el, h: el.offsetHeight });
    }

    for (const it of items) it.side = !it.pin || it.pin.x >= 960 ? "right" : "left";
    const build = (it) => {
      if (it.el) it.el.remove();
      it.el = placeEl(it.kind === "cluster" ? clusterHTML(it.s, it.limit) : cardHTML(it.s), COL[it.side]);
      it.h = it.el.offsetHeight;
    };
    items.forEach(build);
    // 카드를 누르면 상세 정보 (묶음 카드는 줄마다)
    for (const it of items) {
      if (it.kind === "card") { it.el.style.pointerEvents = "auto"; it.el.onclick = () => openDetail(it.s.groups[0]); }
      else it.el.querySelectorAll("li").forEach((li, k) => { li.style.pointerEvents = "auto"; li.onclick = () => openDetail(it.s.groups[k]); });
    }

    const used = (side) => [...fixed[side], ...items.filter((i) => i.side === side && !i.dropped)]
      .reduce((a, i) => a + i.h + GAP, -GAP);
    const avail = (side) => COL[side].bottom - COL[side].top;

    // 넘치면 반대편으로 옮기기 → 목록 줄이기 → 우선순위 낮은 카드 숨기기
    for (const [from, to] of [["left", "right"], ["right", "left"]]) {
      while (used(from) > avail(from)) {
        const cand = items.filter((i) => i.side === from && i.pin)
          .sort((a, b) => (from === "left" ? b.pin.x - a.pin.x : a.pin.x - b.pin.x))
          .find((i) => used(to) + i.h + GAP <= avail(to) + 1);
        if (!cand) break;
        cand.side = to;
        build(cand);
      }
    }
    for (const side of ["left", "right"]) {
      let guard = 50;
      while (used(side) > avail(side) && guard--) {
        const big = items.filter((i) => i.side === side && i.kind === "cluster" && i.limit > 3).sort((a, b) => b.h - a.h)[0];
        if (big) { big.limit--; build(big); continue; }
        const low = items.filter((i) => i.side === side && !i.dropped).sort((a, b) => b.s.groups[0].rank - a.s.groups[0].rank)[0];
        if (!low) break;
        low.dropped = true;
        low.el.remove();
      }
    }

    // 세로 배치: 핀 높이에 맞추되 겹치지 않게
    for (const side of ["left", "right"]) {
      const col = COL[side];
      const list = items.filter((i) => i.side === side && !i.dropped).sort((a, b) => (a.pin ? a.pin.y : 9999) - (b.pin ? b.pin.y : 9999));
      let y = col.top;
      for (const f of fixed[side]) { f.top = y; y += f.h + GAP; }
      for (const it of list) {
        const ideal = it.pin ? it.pin.y - 38 - Math.min(it.h / 2, 70) : y;
        it.top = Math.max(y, ideal);
        y = it.top + it.h + GAP;
      }
      let limit = col.bottom;
      for (let k = list.length - 1; k >= 0; k--) {
        list[k].top = Math.min(list[k].top, limit - list[k].h);
        limit = list[k].top - GAP;
      }
      for (const f of fixed[side]) f.el.style.top = f.top + "px";
      for (const it of list) it.el.style.top = it.top + "px";
    }

    // 핀: 작게(PIN_S배) 그리고, 가까워서 겹치는 핀은 서로 살짝 밀어내서 모두 따로 보이게 함
    const PIN_S = 0.62, PIN_W = 30, PIN_H = 40;
    const withPin = items.filter((it) => it.pin);
    for (const it of withPin) it.disp = { x: it.pin.x, y: it.pin.y };
    for (let round = 0; round < 60; round++) {
      let moved = false;
      for (let i = 0; i < withPin.length; i++) for (let j = i + 1; j < withPin.length; j++) {
        const a = withPin[i].disp, b = withPin[j].disp;
        // 핀 모양(가로 약 24px, 세로 약 36px)이 서로 닿으면 → 가로로 벌림 (높이는 실제 위치 그대로)
        const dx = b.x - a.x, dy = b.y - a.y;
        if (Math.abs(dx) >= PIN_W || Math.abs(dy) >= PIN_H) continue;
        const dir = dx === 0 ? (i % 2 ? -1 : 1) : Math.sign(dx), push = (PIN_W - Math.abs(dx)) / 2 + 0.5;
        a.x -= dir * push; b.x += dir * push;
        moved = true;
      }
      if (!moved) break;
    }
    const headY = 37 * PIN_S;
    for (const it of withPin) {
      const P = it.disp, head = { x: P.x, y: P.y - headY };
      if (!it.dropped) {
        const left = it.side === "left";
        const a = { x: left ? COL.left.x + COL.left.w : COL.right.x, y: it.top + Math.min(it.h / 2, 64) };
        const dx = (head.x - a.x) * 0.5;
        svg("path", { class: "connector", d: `M${a.x},${a.y} C${a.x + dx},${a.y} ${head.x - dx},${head.y} ${head.x},${head.y}` }, $("connector-layer"));
      }
      const g = svg("g", { class: "pin", transform: `translate(${P.x.toFixed(1)},${P.y.toFixed(1)})` }, $("pin-layer"));
      const body = svg("g", { transform: `scale(${PIN_S})` }, g);
      if (it.s.highLoad) svg("circle", { class: "pin-halo", cx: 0, cy: 0, r: 30 }, body);
      body.insertAdjacentHTML("beforeend", pinPath(COLOR[it.s.category]) + '<circle cx="0" cy="-37" r="7" fill="#fff" stroke="#2a2f3b" stroke-width="2"/>');
      // 이름: 밀려난 방향 바깥쪽에 (겹치는 핀끼리 이름이 서로 반대편에 오게)
      const labelLeft = P.x < it.pin.x - 2 ? true : P.x > it.pin.x + 2 ? false : it.pin.x > 1000;
      svg("text", { class: "pin-label", x: labelLeft ? -16 : 16, y: -14, "text-anchor": labelLeft ? "end" : "start" }, g).textContent = it.s.name;
    }

    const dropped = items.filter((i) => i.dropped).reduce((a, i) => a + i.s.groups.length, 0);
    $("map-sub").textContent = `진행 중이거나 예정된 프로젝트 ${model.activeRows}건 · 현장 위치 기준` + (dropped ? ` · 화면 공간 부족으로 ${dropped}건 생략` : "");
  }

  // ───────────────────────── 프로젝트 상세 (카드를 누르면)
  let lastModel = null, detailTimer = null;
  const DETAIL_PH = [
    { key: "abb", label: "ABB work", s: "abbStart", e: "abbEnd", color: "#6b7487", soft: "#eef0f4" },
    { key: "fat", label: "FAT", s: "fatStart", e: "fatEnd", color: "#8574cf", soft: "#f1eefb" },
    { key: "del", label: "납품", s: "delStart", e: "delEnd", color: "#8574cf", soft: "#f1eefb" },
    { key: "site", label: "현장작업", s: "siteStart", e: "siteEnd", color: "#5b8bd0", soft: "#ebf2fb" },
  ];
  const pd = (v) => (v ? new Date(String(v).slice(0, 10) + "T00:00:00") : null);
  const md = (d) => `${String(d.getFullYear()).slice(2)}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
  function openDetail(g) {
    if (!g) return;
    const t = today(), row = g.rows[0], st = g.st;
    const phases = DETAIL_PH.map((p) => ({ ...p, a: pd(row[p.s]), b: pd(row[p.e]) || pd(row[p.s]) })).filter((p) => p.a);
    const end = pd(row.end) || st.end;
    const t0 = phases.length ? phases[0].a : t, span = Math.max(1, end - t0);
    const X = (d) => Math.max(0, Math.min(100, ((d - t0) / span) * 100));
    const state = (p) => (t > p.b ? "done" : t >= p.a ? "now" : "next");
    const daysTo = (d) => Math.round((d - t) / 86400000);
    const lastDone = phases.filter((p) => t > p.b).pop();
    const months = Math.max(0, Math.round(daysTo(end) / 30.4));
    const SOFT = { imminent: ["#d26472", "#fbeff1"], site: ["#5b8bd0", "#edf3fb"], fat: ["#8574cf", "#f2effb"], abb: ["#6b7487", "#f0f2f5"], annual: ["#4f9c80", "#eaf5f0"] };
    const [catColor, catSoft] = SOFT[st.category];
    const over = new Map(((lastModel && lastModel.overloaded) || []).map((o) => [o.name, o]));
    const person = (n, role) => {
      const o = over.get(n);
      return `<div class="dp-person${o ? " warn" : ""}"><span class="role">${role}</span><b>${esc(n)}</b>${o ? `<small>${t.getMonth() + 1}월 현장 ${o.count}건</small>` : ""}</div>`;
    };
    const siblings = ((lastModel && lastModel.groups) || []).filter((x) => x !== g && x.site && g.site && x.site.name === g.site.name);
    const nextTxt = st.next ? `${st.days === 0 ? "D-DAY" : "D-" + st.days}` : "—";
    $("detail").innerHTML = `
      <div class="dp-card" style="--cat:${catColor};--cat-soft:${catSoft}">
        <button class="dp-close" aria-label="닫기">✕</button>
        <div class="dp-top">
          <span class="dp-badge">${esc(st.badge)}</span>
          <span class="dp-no">KR-${esc(g.no)}</span>
          <span class="dp-site">${esc(g.site ? g.site.name : "위치 미지정")}</span>
        </div>
        <h2>${esc(g.title)}</h2>
        <div class="dp-full">${esc(row.name)}</div>
        <div class="dp-kpis">
          <div class="kpi main"><span>다음 일정</span><b>${nextTxt}</b><small>${st.next ? md(st.next.date) + " " + esc(st.next.label) : "예정된 일정 없음"}</small></div>
          <div class="kpi"><span>지금 단계</span><b>${st.phase ? esc(DETAIL_PH.find((p) => p.key === st.phase).label) : st.annual ? "연간 계약" : lastDone ? esc(lastDone.label) + " 완료" : "시작 전"}</b><small>${st.phase ? "진행 중" : lastDone && st.next ? esc(st.next.label) + " 대기" : ""}</small></div>
          <div class="kpi"><span>프로젝트 종료</span><b>${months ? months + "개월" : "이번 달"}</b><small>${md(end)} 종료 예정</small></div>
        </div>
        <div class="dp-sec">단계별 일정</div>
        <div class="dp-track">
          ${phases.map((p) => `<i class="seg ${state(p)}" style="left:${X(p.a)}%;width:${Math.max(1.2, X(p.b) - X(p.a))}%;--c:${p.color};--s:${p.soft}"></i>`).join("")}
          <i class="today" style="left:${X(t)}%"><em>오늘 ${t.getMonth() + 1}.${t.getDate()}</em></i>
        </div>
        <div class="dp-steps">
          ${phases.map((p) => { const s = state(p); return `<div class="step ${s}" style="--c:${p.color};--s:${p.soft}">
            <i>${s === "done" ? "✔" : s === "now" ? "●" : ""}</i><b>${p.label}</b>
            <span>${md(p.a)}${p.b && +p.b !== +p.a ? " ~ " + md(p.b) : ""}</span>
            <small>${s === "done" ? "완료" : s === "now" ? "진행 중" : "D-" + daysTo(p.a)}</small></div>`; }).join("")}
          <div class="step end"><i>⚑</i><b>종료</b><span>${md(end)}</span><small>${months ? months + "개월 남음" : "이번 달"}</small></div>
        </div>
        <div class="dp-sec">담당자</div>
        <div class="dp-people">${g.pm ? person(g.pm, "PM") : ""}${g.eng.map((n) => person(n, "ENG")).join("")}</div>
        ${siblings.length ? `<div class="dp-sec">같은 현장의 다른 프로젝트</div><div class="dp-sib">${siblings.map((x) => `<div><i style="background:${SOFT[x.st.category][0]}"></i><b>${esc(x.title)}</b><span>${esc(x.st.badge)}</span></div>`).join("")}</div>` : ""}
        <div class="dp-foot">바깥을 누르거나 30초 동안 만지지 않으면 닫혀요</div>
      </div>`;
    $("detail").classList.add("open");
    $("detail").onclick = (e) => { if (e.target.id === "detail" || e.target.closest(".dp-close")) closeDetail(); };
    clearTimeout(detailTimer); detailTimer = setTimeout(closeDetail, 30000);
  }
  // 엑셀 한 줄(2페이지 줄) → 지도에서 쓰는 프로젝트 묶음 (상세 화면용)
  function groupOf(r) {
    const gs = (lastModel && lastModel.groups) || [];
    return gs.find((g) => g.rows.some((x) => x.no === r.no && x.row === r.row)) || gs.find((g) => g.no === r.no);
  }
  const siteSpan = (r) => {
    const sp = (r.phases || []).find((x) => x.key === "site") || (r.st.annual && (r.phases || []).find((x) => x.key === "abb"));
    return sp ? `${md(sp.s)} ~ ${md(sp.e)}` : "";
  };
  function popup(html, onPick, list) {
    const el = $("detail");
    el.innerHTML = html;
    el.classList.add("open");
    el.onclick = (e) => {
      const go = e.target.closest(".ov-go");
      if (go) return onPick(list[+go.dataset.k]);
      if (e.target.id === "detail" || e.target.closest(".dp-close")) closeDetail();
    };
    clearTimeout(detailTimer);
    detailTimer = setTimeout(closeDetail, 30000);
  }
  const RED = "--cat:#a8191b;--cat-soft:#fbe9e9", ORANGE = "--cat:#e2620a;--cat-soft:#fde3cf";

  // 지도 화면 부하 경고 박스를 누르면: 사람마다 이번 달 현장작업이 겹치는 프로젝트 목록 (줄을 누르면 그 프로젝트 상세)
  function openLoad(over, month) {
    const red = over.some((o) => o.level === "EXTREME"), list = [];
    popup(`<div class="dp-card ov-card" style="${red ? RED : ORANGE}">
        <button class="dp-close" aria-label="닫기">✕</button>
        <div class="dp-top"><span class="dp-badge">${red ? "Extremely High" : "High"}</span><span class="dp-no">${month}월 현장</span></div>
        <h2>${month}월 현장 부하 경고</h2>
        <div class="dp-full">${month}월에 현장작업이 여러 건 겹치는 엔지니어예요 (호기마다 1건)</div>
        <div class="ov-list">${over.map((o) => `
          <div class="ov-item ${o.level === "EXTREME" ? "extreme" : "high"}">
            <div class="ov-who"><b>${esc(o.name)}</b><span>현장 ${o.count}건</span><em>${LOAD_TXT[o.level]}</em></div>
            <ul>${o.items.map((x) => { list.push(x.group);
              return `<li class="ov-go" data-k="${list.length - 1}"><b>${esc(displayName(x.row))}</b><span>${esc(x.site ? x.site.name : "위치 미지정")} · ${siteSpan(x.row) || (x.row.st.annual ? "연간 계약" : "")}</span></li>`; }).join("")}</ul>
          </div>`).join("")}</div>
        <div class="dp-foot">프로젝트를 누르면 자세히 · 바깥을 누르거나 30초 동안 만지지 않으면 닫혀요</div>
      </div>`, openDetail, list);
  }

  // 2페이지 위쪽 이름을 누르면: 그 사람이 맡은 프로젝트 전부 (그 달에 겹치는 것은 강조)
  function openPerson(name, L) {
    const all = (board ? board.rows.concat(board.annual || []) : []).filter((r) => r.pm === name || r.eng.includes(name));
    const who = L && L.people.find((p) => p.name === name);
    const hot = new Set(who ? who.projects : []);
    const mon = L ? L.ms.getMonth() + 1 : "";
    all.sort((a, b) => (hot.has(b) - hot.has(a)) || (a.st.end - b.st.end));
    const list = all.map(groupOf);
    popup(`<div class="dp-card ov-card" style="${who && who.level === "extreme" ? RED : ORANGE}">
        <button class="dp-close" aria-label="닫기">✕</button>
        <div class="dp-top">${who ? `<span class="dp-badge">${LOAD_TXT[who.level]}</span>` : ""}<span class="dp-no">${mon}월 현장 ${who ? who.count : 0}건</span></div>
        <h2>${esc(name)}</h2>
        <div class="dp-full">맡고 있는 프로젝트 ${all.length}건${who ? ` · 표시된 줄은 ${mon}월에 현장작업이 겹치는 프로젝트` : ""}</div>
        <div class="ov-list"><div class="ov-item ${who ? who.level : "high"}"><ul>${all.map((r, k) => `
          <li class="ov-go${hot.has(r) ? " me" : ""}" data-k="${k}"><b>${esc(displayName(r))}</b><span>${r.pm === name ? "PM" : "ENG"} · ${esc(r.st.badge)}</span></li>`).join("")}</ul></div></div>
        <div class="dp-foot">프로젝트를 누르면 자세히 · 바깥을 누르거나 30초 동안 만지지 않으면 닫혀요</div>
      </div>`, openDetail, list);
  }
  function closeDetail() { $("detail").classList.remove("open"); clearTimeout(detailTimer); }

  // ───────────────────────── 하단 메모 (여수 쪽)

  async function loadMemo() {
    const m = await getJSON("/api/memo").catch(() => ({}));
    $("memo-tag").textContent = m.tag || "메모";
    $("memo-text").textContent = m.text || "새 프로젝트가 등록되면 여기에 표시돼요";
    $("map-memo").classList.toggle("empty-memo", !m.text);
    const layer = $("memo-line");
    layer.innerHTML = "";
    const city = CITIES.find((c) => c[0] === m.site);
    if (city) {
      const p = project(city[1], city[2]);
      svg("path", { class: "memo-connector", d: `M${p.x},${p.y + 8} L${p.x},884` }, layer);
    }
  }

  async function loadSchedule() {
    try {
      const data = await getJSON("/api/schedule");
      if (data.error) throw new Error(data.error);
      renderMap(data);
      renderBoard(data);
      $("last-update").textContent = "엑셀 업데이트 " + fmtUpdate(data.updated);
      for (const id of ["map-error", "board-error"]) {
        $(id).hidden = !data.stale;
        if (data.stale) $(id).textContent = "엑셀을 읽지 못해 이전 데이터를 표시 중: " + data.stale;
      }
    } catch (e) {
      for (const id of ["map-error", "board-error"]) {
        $(id).hidden = false;
        $(id).textContent = "스케줄을 불러오지 못했습니다 · " + e.message;
      }
    }
  }

  // ───────────────────────── 2. 프로젝트 현황판

  const BOARD_ROWS_PER_PAGE = 7;
  let board = null, boardPage = 0, boardTimer = null;

  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const yymmdd = (d) => `${String(d.getFullYear()).slice(2)}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
  const boardPages = () => (board ? Math.max(1, Math.ceil(board.rows.length / BOARD_ROWS_PER_PAGE)) : 1);
  // 기본은 전체 목록을 손가락으로 위아래 스크롤 (config board_scroll: false 면 7건씩 장 넘기기)
  const boardScroll = () => CFG.board_scroll !== false && !params.has("board");
  const daysTo = (a, b) => Math.round((b - a) / 86400000);
  const PH_SHORT = { abb: "ABB", fat: "FAT", del: "납품", site: "현장" };
  const PH_LONG = { abb: "ABB work", fat: "FAT", del: "납품", site: "현장작업" };

  // 왼쪽 상태 칸 (모든 줄이 같은 크기 → 프로젝트 이름이 같은 자리에서 시작)
  function boardStatus(r, t) {
    const st = r.st, soon = CFG.imminent_days ?? 14;
    const short = (l) => l.replace("현장작업", "현장").replace(/ABB Work/i, "ABB");
    if (st.annual) return ["annual", "연간", "계약"];
    if (st.next && st.days <= soon) return ["soon", st.days === 0 ? "오늘" : `D-${st.days}`, short(st.next.label)];
    if (st.phase) return [st.phase, PH_SHORT[st.phase], "진행 중"];
    return ["plan", "예정", st.next ? `D-${st.days}` : ""];
  }

  function renderBoard(data) {
    const t = today();
    board = ScheduleLogic.buildBoard(data.projects || [], CFG, t, 12);
    // 급한 것부터: 2주 내 일정 → 현장작업 중 → FAT 중 → 연간계약 → 나머지 (각각 가까운 날짜 순)
    const rank = (r) => {
      const st = r.st, tier = st.category === "imminent" ? 0 : st.phase === "site" ? 1 : st.phase === "fat" ? 2 : st.annual ? 3 : 4;
      return tier * 100000 + Math.min(99999, st.next ? st.days : daysTo(t, st.end));
    };
    board.rows.sort((a, b) => rank(a) - rank(b));
    // 연간계약은 긴 막대 대신 맨 아래 한 칸에 모아서 보여줌 (일정이 있는 프로젝트가 한 화면에 더 많이)
    board.annual = board.rows.filter((r) => r.st.annual);
    board.rows = board.rows.filter((r) => !r.st.annual);
    const months = board.months, rows = board.rows.concat(board.annual);
    const nextMonth = new Date(t.getFullYear(), t.getMonth() + 1, 1), afterNext = new Date(t.getFullYear(), t.getMonth() + 2, 1);
    const count = (f) => rows.filter(f).length;
    $("board-sum").innerHTML = `
      <div class="kpi"><b>${rows.length}</b><span>진행·예정 프로젝트</span></div>
      <div class="kpi site"><b>${count((r) => r.st.phase === "site")}</b><span>현장작업 중</span></div>
      <div class="kpi soon"><b>${count((r) => r.st.next && r.st.days <= (CFG.imminent_days ?? 14))}</b><span>2주 내 일정</span></div>
      <div class="kpi fat"><b>${count((r) => r.phases.some((p) => p.key === "fat" && p.s >= nextMonth && p.s < afterNext))}</b><span>다음 달 FAT</span></div>
      ${updStamp(data.updated, t)}
      <div class="b-key"><span><i class="k-abb"></i>ABB work</span><span><i class="k-fat"></i>FAT·납품 🚚</span>
        <span><i class="k-site"></i>현장작업</span><span><b class="k-ld">!</b>인력 겹침</span><span><i class="k-today"></i>이번 달</span></div>`;
    const todayLeft = (board.today / 12) * 100;
    $("board-head").innerHTML = '<div class="h-name">프로젝트 · 담당자 · 다음 일정</div>' +
      `<div class="h-months">` +
      months.map((m, k) => `<div class="h-month${k === 0 ? " now" : ""}">${k === 0 || m.m === 1 ? `<small>${m.y}</small>` : ""}${m.m}월${k === 0 ? `<em>오늘 ${t.getDate()}일</em>` : ""}</div>`).join("") +
      '</div><div class="h-end">종료</div>';
    $("board-load").innerHTML =
      `<div class="l-name">인력 부하 <small>같은 달 현장 ${CFG.load_high ?? 2}건↑ <b class="k-ld high">!</b>High · ${CFG.load_extreme ?? 3}건↑ <b class="k-ld extreme">!</b>Extremely High</small></div>` +
      board.load.map((L, k) => `<div class="b-cell n${Math.min(L.people.length, 4)}${L.people.length > 2 ? " grid" : ""}">${L.people.map((p, j) => `<span class="pill ${p.level}" data-m="${k}" data-p="${j}">${esc(p.name)}</span>`).join("")}</div>`).join("") +
      '<div class="b-cell"></div>';
    // 위쪽 이름을 누르면 그 사람이 맡은 프로젝트
    $("board-load").querySelectorAll(".pill[data-m]").forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); openPerson(el.textContent, board.load[+el.dataset.m]); };
    });
    const fixed = parseInt(params.get("board"), 10); // ?board=2 : 현황판 2장 고정 (점검용)
    boardPage = Math.min(fixed ? fixed - 1 : boardPage, boardPages() - 1);
    renderBoardPage();
  }

  // 단계 막대: FAT 바로 뒤 납품은 한 막대("FAT 🚚")로 합치고, 겹치지 않는 단계는 한 줄에 이어서 그림
  const BAR_MIN = { abb: 0.35, fat: 0.62, del: 0.72, site: 0.4 };
  const FAT_TRUCK_MIN = 0.86; // "FAT·납품 🚚" 글자가 들어갈 너비
  function boardBars(r) {
    let bars = r.phases.filter((p) => p.visible).map((p) => ({ ...p, dto: Math.min(12, Math.max(p.to, p.from + BAR_MIN[p.key])) }));
    const fat = bars.find((b) => b.key === "fat"), del = bars.find((b) => b.key === "del");
    if (fat && del && daysTo(fat.e, del.s) <= 14) { // FAT 바로 뒤 납품은 한 막대에 "FAT · 납품 🚚" 로 같이 표시
      fat.dto = Math.max(fat.dto, del.dto);
      fat.truck = true;
      fat.dto = Math.min(12, Math.max(fat.dto, fat.from + FAT_TRUCK_MIN));
      fat.tip = `FAT ${ymd(fat.s)} ~ ${ymd(fat.e)} / 납품 ${ymd(del.s)} ~ ${ymd(del.e)}`;
      fat.load = fat.load === "extreme" || del.load === "extreme" ? "extreme" : fat.load || del.load;
      bars = bars.filter((b) => b !== del);
    }
    // 앞 막대가 최소 너비 때문에 조금(0.35개월 이하) 겹치면 앞 막대를 잘라 같은 줄에 둠
    const lanes = [];
    for (const b of bars.sort((a, c) => a.from - c.from)) {
      let k = lanes.findIndex((prev) => !prev || prev.dto <= b.from + 0.01);
      if (k < 0) k = lanes.findIndex((prev) => prev.to <= b.from + 0.02 && prev.dto - b.from <= (prev.truck ? 0.75 : 0.35) && b.from - prev.from >= 0.3);
      if (k < 0) { k = lanes.length; lanes.push(null); }
      const prev = lanes[k];
      // FAT·납품 막대는 글자가 다 보이게 그대로 두고, 바로 뒤 막대(현장작업 등)의 시작을 살짝 뒤로 밀어 붙임
      if (prev && prev.dto > b.from) {
        if (prev.truck) { b.from = prev.dto + 0.04; b.dto = Math.max(b.dto, b.from + BAR_MIN[b.key]); }
        else prev.dto = b.from - 0.04;
      }
      lanes[k] = b;
      b.lane = k;
    }
    return { bars, lanes: Math.max(1, lanes.length) };
  }

  // "!" 를 누르면: 이 기간에 누가, 몇 월에, 어떤 현장과 겹치는지 팝업
  let ovList = [];
  const ovKey = (ph) => ovList.push(ph) - 1;
  function overlapInfo(r, ph) {
    const out = [];
    for (const L of board.load) {
      if (ph.s > L.me || ph.e < L.ms) continue;
      for (const who of L.people) {
        if (!(r.eng.includes(who.name) || (!r.eng.length && r.pm === who.name))) continue;
        out.push({ name: who.name, level: who.level, month: L.ms.getMonth() + 1, year: L.ms.getFullYear(), projects: who.projects || [] });
      }
    }
    return out;
  }
  function openOverlap(r, ph) {
    const list = overlapInfo(r, ph);
    if (!list.length) return;
    // 같은 사람·같은 겹침 목록은 달을 묶어서 (예: 8~9월)
    const merged = [];
    for (const o of list) {
      const sig = o.name + "|" + o.projects.map((p) => p.no).join(",");
      const idx = o.year * 12 + o.month;   // 12월 → 1월도 이어지게
      const m = merged.find((x) => x.sig === sig && x.toIdx + 1 === idx);
      if (m) { m.to = o.month; m.toIdx = idx; if (o.level === "extreme") m.level = "extreme"; }
      else merged.push({ ...o, sig, from: o.month, to: o.month, toIdx: idx });
    }
    // 겹치는 현장 목록이 같은 사람들은 한 칸으로 묶음 (예: 송재우 · 오석원 · 한서연)
    const byList = [];
    for (const o of merged) {
      const key = o.sig.split("|")[1] + "|" + o.from + "|" + o.to;
      const b = byList.find((x) => x.key === key);
      if (b) { b.names.push(o.name); if (o.level === "extreme") b.level = "extreme"; } else byList.push({ ...o, key, names: [o.name] });
    }
    const siteOf = (p) => p.phases.find((x) => x.key === "site" || (p.st.annual && x.key === "abb"));
    const el = $("detail");
    const red = byList.some((o) => o.level === "extreme"); // 부하가 있으면 팝업 윗줄·꼬리표도 빨강
    el.innerHTML = `<div class="dp-card ov-card" style="${red ? "--cat:#a8191b;--cat-soft:#fbe9e9" : "--cat:#e2620a;--cat-soft:#fde3cf"}">
        <button class="dp-close" aria-label="닫기">✕</button>
        <div class="dp-top"><span class="dp-badge">${red ? "Extremely High" : "High"}</span><span class="dp-no">KR-${esc(r.no)}</span></div>
        <h2>${esc(displayName(r))}</h2>
        <div class="dp-full">현장작업 ${ymd(ph.s)} ~ ${ymd(ph.e)} 동안 담당 엔지니어가 다른 현장과 겹쳐요</div>
        <div class="ov-list">${byList.map((o) => `
          <div class="ov-item ${o.level}">
            <div class="ov-who"><b>${o.names.map(esc).join(" · ")}</b><span>${o.from === o.to ? o.from : o.from + "~" + o.to}월 현장 ${o.projects.length}건</span>
              <em>${LOAD_TXT[o.level]}</em></div>
            <ul>${o.projects.map((p) => { const sp = siteOf(p);
              return `<li class="${p === r ? "me" : ""}"><b>${esc(displayName(p))}</b><span>${sp ? `${yymmdd(sp.s)} ~ ${yymmdd(sp.e)}` : ""}${p === r ? " · 이 프로젝트" : ""}</span></li>`; }).join("")}</ul>
          </div>`).join("")}</div>
        <div class="dp-foot">바깥을 누르거나 30초 동안 만지지 않으면 닫혀요</div>
      </div>`;
    el.classList.add("open");
    el.onclick = (e) => { if (e.target.id === "detail" || e.target.closest(".dp-close")) closeDetail(); };
    clearTimeout(detailTimer);
    detailTimer = setTimeout(closeDetail, 30000);
  }

  function barHTML(ph, top) {
    const left = (ph.from / 12) * 100, width = ((ph.dto - ph.from) / 12) * 100;
    const px = (width / 100) * 1240; // 대략적인 막대 너비(px)
    let text = ph.truck ? (px >= 100 ? "FAT · 납품 🚚" : "FAT·납품 🚚") : ph.key === "del" ? (px > 70 ? "납품 🚚" : px > 30 ? "🚚" : "")
      : px > (ph.key === "site" ? 78 : 105) ? PH_LONG[ph.key] : px > 44 ? (ph.key === "abb" ? "ABB" : PH_SHORT[ph.key]) : "";
    const until = px > 240 ? `<small>~${yymmdd(ph.e)}</small>` : "";
    const badge = ph.load ? `<b class="ld ${ph.load}" data-ov="${ovKey(ph)}" title="${LOAD_TXT[ph.load]}">!</b>` : "";
    // 오늘 이전에 지난 부분은 옅게 (지금 어디쯤인지 한눈에)
    const past = Math.max(0, Math.min(1, ((board ? board.today : 0) - ph.from) / Math.max(0.01, ph.dto - ph.from)));
    const pastCss = past > 0 ? `--past:${(past * 100).toFixed(1)}%;` : "";
    return `<div class="bar ${ph.truck ? "fat" : ph.key}${past >= 1 ? " done" : past > 0 ? " part" : ""}" style="${pastCss}left:${left.toFixed(3)}%;width:${width.toFixed(3)}%;top:${top}px"
      title="${esc(ph.tip || `${ph.label} ${ymd(ph.s)} ~ ${ymd(ph.e)}`)}">${badge}<span>${text}</span>${until}</div>`;
  }

  // 엑셀 이름의 관리용 머리·꼬리(EX_, PJ_, :C …)를 빼고 밑줄은 띄어쓰기로 → 읽기 쉬운 이름
  function boardName(name) {
    const n = String(name || "").replace(/^(EX|PJ|MT)_/, "").replace(/\s*:C\b.*$/, "").replace(/_/g, " ")
      .replace(/\s*\/\s*/, " / ").replace(/\s+/g, " ").trim();
    return n || name;
  }

  // 짧은 별명: 엑셀의 '표시 이름'(title) → config.json aliases → 관리용 표시를 뺀 이름
  function displayName(r) {
    if (r.title) return r.title;
    const low = (r.name || "").toLowerCase();
    const key = Object.keys(CFG.aliases || {}).find((k) => low.includes(k.toLowerCase()));
    return key ? CFG.aliases[key] : boardName(r.name);
  }

  // 연간계약 모음 칸 (맨 아래 한 칸)
  function annualHTML() {
    const list = (board && board.annual) || [];
    if (!list.length) return "";
    return `<div class="b-annual"><div class="a-head"><div class="st annual"><b>연간</b><small>계약 ${list.length}건</small></div></div>
      <div class="a-list">${list.map((r, k) => `<div class="a-item" data-ai="${k}"><b>${esc(displayName(r))}</b>
        <span>PM ${esc(r.pm)}${r.eng.length ? " · " + r.eng.map(esc).join(", ") : ""} · ~${yymmdd(r.st.end)}</span></div>`).join("")}</div></div>`;
  }

  // 일정이 언제 기준인지 (schedule_old_days 넘게 안 바뀌면 주황색; 일정은 15일마다 보냄)
  function updStamp(updated, t) {
    const d = updated ? new Date(String(updated).replace(" ", "T")) : null;
    if (!d || isNaN(d)) return "";
    const lim = CFG.schedule_old_days ?? 17;
    const old = daysTo(d, t) > lim;
    return `<div class="b-upd${old ? " old" : ""}"><span>일정 업데이트</span><b>${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}</b>${old ? `<small>${lim}일 넘게 안 바뀜</small>` : ""}</div>`;
  }

  function renderBoardPage() {
    if (!board) return;
    const t = today();
    const rows = boardScroll() ? board.rows : board.rows.slice(boardPage * BOARD_ROWS_PER_PAGE, (boardPage + 1) * BOARD_ROWS_PER_PAGE);
    const todayLeft = (board.today / 12) * 100;
    ovList = [];
    const ovRow = [];
    $("board-rows").innerHTML = rows.map((r, ri) => {
      const [cls, big, small] = boardStatus(r, t);
      const next = r.st.next ? `${yymmdd(r.st.next.date)} ${r.st.next.label.replace(/ABB Work/i, "ABB work")}` : "";
      const { bars, lanes } = boardBars(r);
      const H = 92 + (lanes - 1) * 36, laneH = lanes * 36 - 6;
      const left = Math.round(daysTo(t, r.st.end) / 30.4);
      const n0 = ovList.length;
      const barsHtml = bars.map((b) => barHTML(b, b.lane * 36)).join("");
      for (let k = n0; k < ovList.length; k++) ovRow[k] = r;
      return `<div class="b-grid b-row" data-ri="${ri}" style="min-height:${H}px">
        <div class="r-info">
          <div class="st ${cls}"><b>${esc(big)}</b><small>${esc(small)}</small></div>
          <div class="txt"><div class="nm" title="${esc(r.name)}">${esc(displayName(r))}</div>
            <div class="who"><span class="no">KR-${esc(r.no)}</span>${r.pm ? `PM <b>${esc(r.pm)}</b>` : ""}${r.eng.length ? " · " + r.eng.map(esc).join(", ") : ""}</div>
            ${next ? `<div class="nx">${esc(next)}</div>` : ""}</div>
        </div>
        <div class="r-track"><i class="nowcol"></i><div class="lanes" style="height:${laneH}px">${barsHtml}</div></div>
        <div class="r-end"><b>${String(r.st.end.getFullYear()).slice(2)}.${pad(r.st.end.getMonth() + 1)}</b><span>${left <= 0 ? "이번 달" : left + "개월 남음"}</span></div>
      </div>`;
    }).join("") + (boardScroll() || boardPage === boardPages() - 1 ? annualHTML() : "")
      || `<div class="b-empty">${emptyHTML("현황판", "진행 중이거나 예정된 프로젝트가 없어요")}</div>`;
    // 줄을 누르면 지도에서 쓰는 상세 화면, "!" 를 누르면 인력 겹침 팝업
    $("board-rows").querySelectorAll(".b-row").forEach((el) => {
      const r = rows[+el.dataset.ri];
      el.onclick = () => openDetail((lastModel && lastModel.groups || []).find((g) => g.no === r.no));
    });
    $("board-rows").querySelectorAll(".ld[data-ov]").forEach((b) => {
      const k = +b.dataset.ov;
      b.onclick = (e) => { e.stopPropagation(); openOverlap(ovRow[k], ovList[k]); };
    });
    // 맨 아래 연간계약도 누르면 상세
    $("board-rows").querySelectorAll(".a-item[data-ai]").forEach((el) => {
      const r = board.annual[+el.dataset.ai];
      el.onclick = () => openDetail(groupOf(r));
    });
    const n = boardScroll() ? 1 : boardPages();
    $("board-pager").innerHTML = n > 1 ? Array.from({ length: n }, (_, k) => `<i class="${k === boardPage ? "on" : ""}">${k + 1}</i>`).join("") : "";
  }

  // 현황판이 화면에 나오면 1장부터 board_page_seconds마다 넘김
  function startBoardPaging() {
    clearInterval(boardTimer);
    if (boardScroll()) { $("board-view").scrollTop = 0; return; } // 들어올 때마다 맨 위부터
    if (params.has("board")) return;
    boardPage = 0;
    renderBoardPage();
    startBoardTimer();
  }

  function startBoardTimer() {
    clearInterval(boardTimer);
    if (params.has("board")) return;
    boardTimer = setInterval(() => {
      if (!$("page-board").classList.contains("active")) return clearInterval(boardTimer);
      boardPage = (boardPage + 1) % boardPages();
      renderBoardPage();
    }, (CFG.board_page_seconds || 15) * 1000);
  }

  $("board-view").addEventListener("scroll", () => {
    if ($("page-board").classList.contains("active")) holdPage();
  }, { passive: true });

  // ───────────────────────── 3. 사내소식 · 식단

  function fmtWhen(s) {
    const d = new Date(s);
    if (isNaN(d)) return "";
    return `${pad(d.getMonth() + 1)}.${pad(d.getDate())} (${WEEK[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function emptyHTML(tag, text) {
    return `<div class="empty"><b>${esc(tag)}</b><br>${esc(text)}</div>`;
  }

  // 사내 공지: 최근 전체공지 메일을 모아서 8초마다 하나씩 크게 보여줌
  let notices = [], noticeIdx = 0, noticeError = "";
  async function loadNotices() {
    try {
      const d = await getJSON("/api/notices");
      notices = d.items || [];
      noticeError = (d.stats && d.stats.error) || "";
      noticeIdx = Math.min(noticeIdx, Math.max(0, notices.length - 1));
      renderNotice();
      if (OFFLINE) renderEconomy();
    } catch (e) {
      $("notice-body").innerHTML = emptyHTML("연결 오류", e.message);
    }
  }

  // 팀 메모: 입력 화면(/edit)에서 쓴 글이 사내 공지 칸 맨 위에 고정
  let teamMemo = "";
  async function loadTeamMemo() {
    try { teamMemo = ((await getJSON("/api/teammemo")).text || "").trim(); } catch (e) { /* 그대로 둠 */ }
    renderNotice();
  }

  // 사내 행사 (입력 화면 '사내 행사' 탭) — 사내 공지 칸 맨 위 + 당일에는 하단 바에 한 줄
  const EV_KIND = { welcome: "환영", farewell: "송별회", dinner: "회식", birthday: "생일", etc: "행사" };
  const WD = ["일", "월", "화", "수", "목", "금", "토"];
  let events = [], evToday = "", evIdx = 0, evHero = 0, started = false;
  async function loadEvents() {
    try { const d = await getJSON("/api/events"); events = d.items || []; evToday = d.today; } catch (e) { /* 그대로 둠 */ }
    renderEventsPage(); renderEventBar();
  }
  const evLive = () => events.filter((e) => (e.end || e.date) >= evToday);
  const evNow = (e) => e.date <= evToday && (e.end || e.date) >= evToday;
  function evWhen(e) {
    const a = new Date(e.date + "T00:00:00"), b = new Date(evToday + "T00:00:00");
    const dd = Math.round((a - b) / 86400000);
    return evNow(e) ? (e.end && e.date < evToday ? "진행 중" : "오늘") : dd === 1 ? "내일" : `D-${dd}`;
  }
  function evCard(e) {
    const d = new Date(e.date + "T00:00:00"), now = evNow(e);
    const meta = [e.time, e.place].filter(Boolean).join(" · ");
    return `<div class="ev ${e.kind}${now ? " now" : ""}">
      <div class="ev-d"><b>${d.getMonth() + 1}.${d.getDate()}</b><span>${WD[d.getDay()]}</span></div>
      <div class="ev-b"><div class="ev-t"><span class="ev-k">${EV_KIND[e.kind] || "행사"}</span><span class="ev-n">${esc(e.title)}</span></div>
        ${meta || e.memo ? `<div class="ev-m">${meta ? `<span>${esc(meta)}</span>` : ""}${e.memo ? `<em>${esc(e.memo)}</em>` : ""}</div>` : ""}</div>
      <div class="ev-w">${evWhen(e)}</div></div>`;
  }
  // 메모를 '·'로 나눠 한 사람(항목)씩. "장은별 과장님 (Project Lead Engineer)" → 이름 / 직무
  function evPeople(memo) {
    return memo.split(/\s*[·•\n]\s*/).filter(Boolean).map((t) => {
      const m = t.match(/^(.*?)\s*\((.*)\)\s*$/);
      const name = m ? m[1] : t;
      return `<div class="evp"><i>${esc(name.trim().charAt(0))}</i><div><b>${esc(name)}</b>${m ? `<span>${esc(m[2])}</span>` : ""}</div></div>`;
    }).join("");
  }
  const EV_HELLO = { welcome: "Welcome aboard", farewell: "Thank you & Farewell", dinner: "Team Dinner", birthday: "Happy Birthday", etc: "Team Event" };
  const ICON = {
    cal: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>',
    flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
  };
  function renderEventsPage() {
    const L = evLive(), el = $("page-events");
    const page = PAGES.find((p) => p.id === "page-events"), was = page.disabled;
    page.disabled = !L.length;
    if (!L.length) { el.innerHTML = ""; }
    else {
      const h = L[evHero % L.length], d = new Date(h.date + "T00:00:00");
      const end = h.end ? new Date(h.end + "T00:00:00") : null;
      const when = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})` + (end ? ` ~ ${end.getMonth() + 1}월 ${end.getDate()}일 (${WD[end.getDay()]})` : "");
      const info = [["cal", when], ["clock", h.time], ["pin", h.place]].filter((x) => x[1])
        .map(([k, t]) => `<div class="evh-i">${ICON[k]}<span>${esc(t)}</span></div>`).join("");
      el.classList.add("solo");
      const dark = (params.get("evstyle") || CFG.events_style) === "dark";
      el.classList.add("cine"); el.classList.toggle("light", !dark); // 기본: 하얀 배경 가운데 정렬 · "events_style": "dark"면 어두운 배경
      el.innerHTML = `<article class="evh ${h.kind}">
          <div class="evh-deco"><i class="o1"></i><i class="o2"></i><i class="o3"></i><i class="arc"></i></div>
          <div class="evh-top"><span class="evh-brand">ABB KOREA · AUEN</span><span class="evh-k">${EV_KIND[h.kind] || "행사"}</span></div>
          <div class="evh-main">
            <div class="evh-eyebrow">${esc((EV_HELLO[h.kind] || EV_HELLO.etc).toUpperCase())} <em>·</em> ${evWhen(h)}</div>
            <div class="evh-hello">${EV_HELLO[h.kind] || EV_HELLO.etc}</div>
            <h2 class="evh-t">${esc(h.title)}</h2>
            ${!h.memo ? "" : ["welcome", "farewell", "birthday"].includes(h.kind) ? `<div class="evh-people">${evPeople(h.memo)}</div>` // 사람이 주인공인 행사만 사람 카드
              : `<p class="evh-note">${esc(h.memo)}</p>`}
          </div>
          <div class="evh-sub">${[when, h.time, h.place].filter(Boolean).map(esc).join("  ·  ")}${h.memo ? (["welcome", "farewell", "birthday"].includes(h.kind)
            ? `<div class="pp">${h.memo.split(/\s*[·•\n]\s*/).filter(Boolean).map((t) => `<div>${esc(t).replace(/\((.*)\)\s*$/, "<small>$1</small>")}</div>`).join("")}</div>` // 한 사람씩 한 줄
            : `<div class="memo">${esc(h.memo)}</div>`) : ""}</div>
          <div class="evh-foot">${info}<div class="evh-i dday">${ICON.flag}<span>${evWhen(h)}</span></div></div>
          ${L.length > 1 ? `<div class="evh-dots">${L.map((_, k) => `<i class="${k === evHero % L.length ? "on" : ""}"></i>`).join("")}</div>` : ""}
        </article>`;
    }
    if (started && was !== page.disabled) showPage(pageIdx); // 행사가 생기거나 다 지나가면 페이지 순서를 다시
  }
  function renderEventBar() {
    const el = $("bb-event"), L = evLive().filter(evNow);
    if (!L.length) { el.hidden = true; return; }
    const e = L[evIdx % L.length];
    el.hidden = false; el.className = "bb-event " + e.kind;
    el.innerHTML = `<b>${evNow(e) && e.date === evToday ? "오늘" : EV_KIND[e.kind] || "행사"}</b><span>${esc(e.title)}${e.time ? " · " + esc(e.time) : ""}${e.place ? " · " + esc(e.place) : ""}</span>`;
  }

  function renderNotice() {
    const el = $("notice-body");
    const memo = (teamMemo ? `<div class="team-memo"><b>팀 메모</b><p>${esc(teamMemo).replace(/\n/g, "<br>")}</p></div>` : "");
    $("notice-count").textContent = notices.length ? `최근 ${notices.length}건` : "";
    if (!notices.length) { el.innerHTML = memo + emptyHTML("전체공지", noticeError || "새 전체공지 메일이 오면 여기에 모여서 표시돼요"); return; }
    const n = notices[noticeIdx];
    el.innerHTML = memo + `<div class="notice-main"><div class="subj">${esc(n.subject)}</div>
      <div class="meta">${esc(n.from)} · ${fmtWhen(n.received)}</div>
      <div class="text">${esc(n.body)}</div></div>
      <ul class="notice-list" id="notice-list">${notices.slice(0, OFFLINE ? 8 : 6).map((m, k) => `<li class="${k === noticeIdx ? "on" : ""}"><span>${esc(m.subject)}</span><span class="d">${fmtWhen(m.received)}</span></li>`).join("")}</ul>`;
    fitList($("notice-list"));
  }

  async function loadNews(feed, id, max) {
    const el = $(id);
    try {
      const d = await getJSON("/api/news?feed=" + feed);
      if (d.error) throw new Error(d.error);
      el.innerHTML = (d.items || []).slice(0, max).map((n) => `<li><span class="t">${esc(n.title)}</span>
        <span class="s">${esc(n.source)}${newsTime(n.date) ? " · " + newsTime(n.date) : ""}</span></li>`).join("")
        || `<li>${emptyHTML("뉴스", "표시할 기사가 없어요")}</li>`;
      fitList(el);
    } catch (e) {
      el.innerHTML = `<li>${emptyHTML("뉴스 연결 오류", e.message)}</li>`;
    }
  }

  // 경제뉴스: 3페이지 '경제 주요 뉴스' 목록 + 하단 바(8초마다 한 줄씩, 흐르지 않게)
  let econ = [], econIdx = 0;
  async function loadEconomy() {
    const el = $("econ-news");
    try {
      const d = await getJSON("/api/news?feed=economy");
      if (d.error) throw new Error(d.error);
      econ = (d.items || []).slice(0, 8);
      el.innerHTML = econ.slice(0, 8).map((n, k) => `<li><b class="rank">${k + 1}</b><span class="t">${esc(n.title)}</span>
        <span class="s">${esc(n.source)}${newsTime(n.date) ? " · " + newsTime(n.date) : ""}</span></li>`).join("")
        || `<li>${emptyHTML("뉴스", "표시할 기사가 없어요")}</li>`;
      fitList(el);
      const now = new Date();
      $("econ-time").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())} 기준`;
    } catch (e) {
      econ = [];
      el.innerHTML = `<li>${emptyHTML("뉴스 연결 오류", e.message)}</li>`;
    }
    renderEconomy();
  }

  function newsTime(s) {
    const d = new Date(s);
    if (!s || isNaN(d)) return "";
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return d.getFullYear() === today.getFullYear() ? `${d.getMonth() + 1}.${d.getDate()}` : `${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}.${d.getDate()}`;
  }

  function renderEconomy() {
    if (OFFLINE) { // 인터넷이 없으면 하단 바에 경제뉴스 대신 사내 공지 제목을 돌려 보여줌
      const m = notices[econIdx % (notices.length || 1)];
      $("econ-ticker").innerHTML = m ? `<span>${esc(m.subject)}<small>${fmtWhen(m.received)}</small></span>` : "";
      return;
    }
    const n = econ[econIdx % (econ.length || 1)];
    $("econ-ticker").innerHTML = n
      ? `<span>${esc(n.title)}<small>${esc(n.source)}</small></span>`
      : '<span class="flat">경제뉴스를 불러오는 중이에요</span>';
  }

  async function loadStocks() {
    const el = $("stocks");
    try {
      const d = await getJSON("/api/stocks");
      if (d.error) throw new Error(d.error);
      el.innerHTML = (d.items || []).map((s) => {
        if (s.error || s.price == null) return `<div class="bb-stock"><span class="n">${esc(s.name)}</span><span class="p flat">—</span></div>`;
        const cls = s.change > 0 ? "up" : s.change < 0 ? "down" : "flat";
        const arrow = s.change > 0 ? "▲" : s.change < 0 ? "▼" : "–";
        return `<div class="bb-stock"><span class="n">${esc(s.name)}</span>
          <span class="p">${s.price.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}</span>
          <span class="c ${cls}">${arrow} ${Math.abs(s.pct).toFixed(2)}%</span></div>`;
      }).join("");
    } catch (e) {
      el.innerHTML = `<div class="bb-stock"><span class="n">시세 연결 오류</span></div>`;
    }
  }

  function weatherIcon(code) {
    const sun = '<circle cx="40" cy="38" r="15" fill="#f7c21b"/><g stroke="#f7c21b" stroke-width="4" stroke-linecap="round"><path d="M40 12v-6M40 70v-6M14 38H8M72 38h-6M21 19l-4-4M63 61l-4-4M21 57l-4 4M63 15l-4 4"/></g>';
    const cloud = (x, c) => `<path transform="translate(${x},0)" d="M24 66h36a14 14 0 0 0 0-28 20 20 0 0 0-38-4 13 13 0 0 0 2 32z" fill="${c}" stroke="#2a2f3b" stroke-width="2.4"/>`;
    const drops = '<g stroke="#9cc6ff" stroke-width="4" stroke-linecap="round"><path d="M34 74l-3 8M48 74l-3 8M62 74l-3 8"/></g>';
    const flakes = '<g fill="#fff"><circle cx="34" cy="78" r="3.5"/><circle cx="48" cy="82" r="3.5"/><circle cx="62" cy="78" r="3.5"/></g>';
    const bolt = '<path d="M48 66l-8 14h8l-4 10 12-16h-8l4-8z" fill="#f7c21b" stroke="#2a2f3b" stroke-width="1.5"/>';
    let body;
    if (code <= 1) body = sun;
    else if (code === 2) body = sun + cloud(4, "#fff");
    else if (code <= 48) body = cloud(0, "#eef1f6");
    else if (code <= 67 || (code >= 80 && code <= 82)) body = cloud(0, "#eef1f6") + drops;
    else if (code <= 86) body = cloud(0, "#fff") + flakes;
    else body = cloud(0, "#dfe3ea") + bolt;
    return `<svg viewBox="0 0 92 92">${body}</svg>`;
  }

  // 상단 우측: 날씨 · 습도 · 미세먼지
  const AIR_GRADES = ["좋음", "보통", "나쁨", "매우나쁨"];
  async function loadWeather() {
    const el = $("hdr-weather");
    try {
      const w = await getJSON("/api/weather");
      if (w.error) throw new Error(w.error);
      const g = AIR_GRADES.indexOf(w.air_grade);
      const air = g >= 0
        ? `<span>미세먼지</span><span class="air g${g}" title="PM10 ${Math.round(w.pm10)} · PM2.5 ${Math.round(w.pm25)}">${w.air_grade}</span>`
        : "";
      el.innerHTML = `${weatherIcon(w.code)}<span class="t">${Math.round(w.temp)}°</span><span class="h">습도 ${Math.round(w.humidity)}%</span>${air}`;
      renderTodayWeather(w);
    } catch (e) {
      el.innerHTML = '<span class="h">날씨 정보 없음</span>';
      $("td-weather").innerHTML = emptyHTML("날씨", "날씨 정보를 불러오지 못했어요");
    }
  }

  // 3페이지 '오늘' 칸 오른쪽: 날씨 · 습도 · 미세먼지 · 초미세먼지
  function renderTodayWeather(w) {
    const chip = (label, grade, value) => {
      const g = AIR_GRADES.indexOf(grade);
      return grade ? `<div class="td-chip"><span>${label}</span><b class="air g${g}">${grade}</b><small>${Math.round(value)}㎍</small></div>` : "";
    };
    $("td-weather").innerHTML = `
      <div class="td-now">${weatherIcon(w.code)}<b>${Math.round(w.temp)}°</b>
        <div><div class="td-desc">${esc(w.text)}</div><div class="td-range">최고 ${Math.round(w.max)}° · 최저 ${Math.round(w.min)}°</div></div></div>
      <div class="td-chips">
        <div class="td-chip"><span>습도</span><b>${Math.round(w.humidity)}%</b></div>
        ${chip("미세먼지", w.pm10_grade, w.pm10)}${chip("초미세먼지", w.pm25_grade, w.pm25)}
      </div>`;
  }

  // 3페이지 '오늘' 칸 왼쪽: 큰 날짜 + 음력 · 24절기
  let todayInfo = null;
  async function loadToday() {
    try {
      todayInfo = await getJSON("/api/today");
    } catch (e) {
      todayInfo = null;
    }
    renderToday();
  }

  function renderToday() {
    const n = new Date();
    const lunar = todayInfo && todayInfo.lunar;
    $("td-year").textContent = `${n.getFullYear()}년${lunar ? " · " + lunar.ganji : ""}`;
    $("td-md").textContent = `${n.getMonth() + 1}월 ${n.getDate()}일`;
    $("td-wd").textContent = `${WEEK[n.getDay()]}요일`;
    $("td-time").textContent = `${pad(n.getHours())}:${pad(n.getMinutes())}`;
    const parts = [];
    if (lunar) parts.push(`음력 ${lunar.leap ? "윤" : ""}${lunar.month}월 ${lunar.day}일`);
    if (todayInfo && todayInfo.term_today) parts.push(`오늘은 <b>${esc(todayInfo.term_today)}</b>`);
    else if (todayInfo && todayInfo.term_next) {
      const d = new Date(todayInfo.term_next.date + "T00:00:00");
      parts.push(`절기 ${esc(todayInfo.term_prev.name)} · 다음 <b>${esc(todayInfo.term_next.name)}</b> ${d.getMonth() + 1}.${d.getDate()}`);
    }
    $("td-sub").innerHTML = parts.map((p) => `<span>${p}</span>`).join("");
  }

  // 목록이 칸보다 길면 넘치는 줄을 지워서 반쯤 잘린 줄이 안 보이게
  function fitList(ul) {
    while (ul.children.length > 1 && ul.scrollHeight > ul.clientHeight + 1) ul.lastElementChild.remove();
  }

  const imgSrc = (img) => (img.url.startsWith("data:") ? img.url : `${img.url}?v=${encodeURIComponent(img.updated)}`);

  // 글자 인식된 주간 식단 → 요일별 표 (오늘 열 강조)
  // 글자로 읽은 주간 식단 → 요일별 카드 (오늘 카드는 하늘색). 매일 나오는 밥·김치는 흐리게, 주메뉴는 진하게
  const MENU_SUB = /(^|[^가-힣])(백미밥|흑미밥|잡곡밥|현미밥|쌀밥)$|김치$|깍두기$|단무지$/;
  function renderMenuText(text) {
    const todayISO = ymd(new Date());
    const item = (m) => `<li class="${MENU_SUB.test(m) ? "sub" : ""}">${esc(m)}</li>`;
    $("menu-weekly").innerHTML = `<div class="menu-cards">${text.days.map((d, k) => {
      const on = d.date === todayISO;
      const dt0 = d.date ? new Date(d.date + "T00:00:00") : null;
      const head = dt0 ? `<b>${dt0.getMonth() + 1}.${dt0.getDate()}</b><span>${WEEK[dt0.getDay()]}</span>` : `<b>${"월화수목금"[k]}</b><span>요일</span>`;
      return `<div class="mc${on ? " on" : ""}">
        <div class="mc-head">${head}${on ? "<i>오늘</i>" : ""}</div>
        <div class="mc-sec"><span class="mc-tag lunch">중식</span><ul>${(d.lunch || []).map(item).join("")}</ul></div>
        ${d.side && d.side.length ? `<div class="mc-side">${d.side.map(esc).join(" · ")}</div>` : ""}
        <div class="mc-sec"><span class="mc-tag dinner">석식</span><ul>${(d.dinner || []).map(item).join("")}</ul></div>
      </div>`;
    }).join("")}</div>`;
  }

  // 그림으로 보여줄 때는 제목·로고·안내 상자를 잘라내고 표 부분만
  // 식단표 사진에서 오늘이 몇 번째 요일 칸인지 (월=0 … 금=4). 이번 주 식단표가 아니거나 주말이면 -1
  function menuDayIndex(c, img) {
    const now = today(), wd = (now.getDay() + 6) % 7;
    if (!c.cols || wd > 4) return -1;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - wd);
    if (c.week_start) return new Date(c.week_start + "T00:00:00").getTime() === monday.getTime() ? wd : -1;
    // 날짜를 못 읽었으면: 이번 주 직전 주말 이후에 올라온 사진만 이번 주 식단표로 봄
    return new Date(img.updated) >= new Date(monday.getTime() - 3 * 86400000) ? wd : -1;
  }

  // 지난 요일은 흐리게, 오늘 칸은 하늘색 테두리 + '오늘' 표시
  function markMenuDays(g, c, W, H, k, pad) {
    if (k < 0) return;
    const X = (f) => (f - c.left) * W, top = pad, bottom = (c.bottom - c.top) * H;
    const u = W / 1400; // 선·글자 굵기 기준
    g.fillStyle = "rgba(255,255,255,.55)";
    for (let d = 0; d < k; d++) g.fillRect(X(c.cols[d + 1]), top, X(c.cols[d + 2]) - X(c.cols[d + 1]), bottom);
    const x0 = X(c.cols[k + 1]), x1 = X(c.cols[k + 2]), lw = 5 * u;
    g.fillStyle = "rgba(47,138,216,.10)";
    g.fillRect(x0, top, x1 - x0, bottom);
    g.strokeStyle = "#2f8ad8"; g.lineWidth = lw;
    g.beginPath(); g.roundRect(x0 + lw / 2, top + lw / 2, x1 - x0 - lw, bottom - lw, 8 * u); g.stroke();
    // '오늘' 표시는 표 위 여백, 오늘 칸 가운데
    const fs = 28 * u, pw = fs * 3.2, ph = pad - 12 * u;
    const px = (x0 + x1 - pw) / 2, py = 2 * u;
    g.fillStyle = "#2f8ad8";
    g.beginPath(); g.roundRect(px, py, pw, ph, ph / 2); g.fill();
    g.fillStyle = "#fff"; g.font = `800 ${fs}px Pretendard, "Malgun Gothic", sans-serif`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("오늘", px + pw / 2, py + ph / 2 + fs * 0.05);
  }

  function drawMenuImage(el, img) {
    const c = img.crop;
    if (!c) { el.innerHTML = `<img src="${imgSrc(img)}" alt="주간 식단">`; return; }
    const im = new Image();
    im.onload = () => {
      const W = im.naturalWidth, H = im.naturalHeight;
      const sx = c.left * W, sy = c.top * H, sw = (c.right - c.left) * W, sh = (c.bottom - c.top) * H;
      const cv = document.createElement("canvas");
      const scale = Math.max(1, 1400 / sw); // 작은 원본은 키워서 그림 (TV에서 덜 흐리게)
      const k = menuDayIndex(c, img), pad = k >= 0 ? Math.round(sw * scale / 1400 * 56) : 0; // 위 여백 = '오늘' 표시 자리
      cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale) + pad;
      const g = cv.getContext("2d");
      g.imageSmoothingQuality = "high";
      g.drawImage(im, sx, sy, sw, sh, 0, pad, cv.width, cv.height - pad);
      markMenuDays(g, c, W * scale, H * scale, k, pad);
      cv.className = "menu-crop";
      el.innerHTML = "";
      el.appendChild(cv);
    };
    im.onerror = () => { el.innerHTML = `<img src="${imgSrc(img)}" alt="주간 식단">`; };
    im.src = imgSrc(img);
  }

  async function loadMenu() {
    try {
      const d = await getJSON("/api/menu");
      if (d.weekly && d.text && d.text.days) {
        renderMenuText(d.text);
        // 이번 주 식단표가 아니면(지난 식단표만 있거나 날짜를 못 읽음) 머리에 분명히 표시
        const ws = d.text.week_start ? new Date(d.text.week_start + "T00:00:00") : null;
        const now = new Date(), monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
        const note = !ws ? "⚠ 날짜를 읽지 못함 · " : ws.getTime() !== monday.getTime() ? `⚠ ${ws.getMonth() + 1}/${ws.getDate()} 주 식단 (이번 주 식단표 아님) · ` : "";
        $("menu-weekly-date").textContent = note + d.weekly.updated.replace("T", " ") + " 업로드";
        return;
      }
      const put = (id, img, dateId, label) => {
        if (img) drawMenuImage($(id), img);
        else $(id).innerHTML = emptyHTML("식단표", d.error ? `${d.error} — ${d.dir}` : `식단 게시판(CanteenReservation)에 ${label} 이미지가 올라오면 표시돼요`);
        const c = img && img.crop, ws = c && c.week_start ? new Date(c.week_start + "T00:00:00") : null;
        const t = today(), monday = new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7));
        const note = ws && ws.getTime() !== monday.getTime() ? `⚠ ${ws.getMonth() + 1}/${ws.getDate()} 주 식단 (이번 주 식단표 아님) · ` : "";
        $(dateId).textContent = img ? note + img.updated.replace("T", " ") + " 업로드" : "";
      };
      put("menu-weekly", d.weekly, "menu-weekly-date", "주간 식단");
      // 서버가 아직 글자를 읽는 중이면(서버를 막 켰을 때 1~2분) 5분을 기다리지 않고 곧 다시 물어봄
      if (d.weekly && d.text === null) setTimeout(loadMenu, 20000);
    } catch (e) {
      $("menu-weekly").innerHTML = emptyHTML("연결 오류", e.message);
    }
  }

  function tickClock() {
    const n = new Date();
    $("hdr-date").textContent = `${n.getMonth() + 1}월 ${n.getDate()}일 (${WEEK[n.getDay()]})`;
    $("hdr-time").textContent = `${pad(n.getHours())}:${pad(n.getMinutes())}`;
    if ($("td-md")) renderToday();
  }

  // ───────────────────────── 시작

  async function init() {
    addEventListener("resize", fitStage);
    fitStage();
    CFG = await getJSON("/api/config");
    OFFLINE = CFG.internet === false;
    if (OFFLINE) { // 인터넷 없는 TV PC: 날씨·뉴스·주가 칸을 숨기고 사내 공지·식단을 크게
      document.body.classList.add("offline");
      $("econ-ticker").previousElementSibling.textContent = "공지";
    }


    drawBaseMap();
    requestAnimationFrame(animateCar);
    tickClock();
    setInterval(tickClock, 10000);

    const refresh = () => {
      loadSchedule(); loadMemo(); loadMenu(); loadToday(); loadEvents(); // 날짜가 바뀌면 지난 행사가 빠지도록
      if (OFFLINE) return;
      loadWeather(); loadStocks(); loadNews("abb", "abb-news", 8); loadEconomy();
    };
    refresh();
    setInterval(refresh, (CFG.refresh_minutes || 5) * 60000);
    // 사내 이메일 공지는 따로 notices_refresh_hours(기본 6시간)마다
    loadNotices(); loadTeamMemo(); await loadEvents();
    setInterval(loadNotices, (CFG.notices_refresh_hours || 6) * 3600000);
    // 1분마다 바뀐 게 있는지만 물어보고, 바뀐 것만 다시 읽음 (입력 화면에서 저장하면 1분 안에 TV에 반영)
    let ver = null;
    setInterval(async () => {
      try {
        const v = await getJSON("/api/version");
        if (ver) {
          if (v.schedule !== ver.schedule) loadSchedule();
          if (v.memo !== ver.memo) loadTeamMemo();
          if (v.events !== ver.events) loadEvents();
          if (v.notices !== ver.notices) loadNotices();
          if (v.menu !== ver.menu) loadMenu();
        }
        ver = v;
      } catch (e) { /* 다음 번에 */ }
    }, 60000);
    setInterval(() => {
      evIdx++; renderEventBar();
      if ($("page-events").classList.contains("active") && evLive().length > 1 && evIdx % 5 === 0) { evHero++; renderEventsPage(); } // 행사가 여러 개면 40초마다 다음 행사
      if (notices.length > 1) { noticeIdx = (noticeIdx + 1) % Math.min(notices.length, 6); renderNotice(); }
      const tick = OFFLINE ? notices.length : econ.length;
      if (tick > 1) { econIdx = (econIdx + 1) % tick; renderEconomy(); }
      else if (OFFLINE) renderEconomy();
    }, 8000);

    // 매일 새벽 4시 전체 새로고침 (코드·설정 변경 반영, 메모리 정리)
    setInterval(() => { if (new Date().getHours() === 4 && performance.now() > 3600000) location.reload(); }, 600000);

    const fixedPage = parseInt(params.get("page"), 10);
    started = true;
    showPage(fixedPage ? fixedPage - 1 : 0);
  }

  init().catch((e) => {
    document.body.insertAdjacentHTML("beforeend", `<div class="error-banner" style="position:fixed">시작 실패: ${esc(e.message)}</div>`);
  });
})();
