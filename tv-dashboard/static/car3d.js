// 지도 위를 달리는 입체(3D) 자동차. 지도는 그대로 2D이고, 차만 작은 투명 캔버스에 3D로 그려 차 위치에 겹쳐 놓음.
// 위에서 비스듬히 내려다보는 각도로 고정하고, 차는 뒤집지 않고 진행 방향으로 실제처럼 핸들을 꺾어 돎.
import * as THREE from "three";
import { RoundedBoxGeometry } from "./vendor/RoundedBoxGeometry.js";
import { RoomEnvironment } from "./vendor/RoomEnvironment.js";

const SIZE = 190;            // 캔버스 크기(지도 좌표 px)
const UNITS = 46;            // 캔버스 반폭에 들어가는 3D 길이 (차 길이 30)
const ELEV = 52 * Math.PI / 180; // 내려다보는 각도

const canvas = document.createElement("canvas");
canvas.id = "car3d";
Object.assign(canvas.style, { position: "absolute", width: SIZE + "px", height: SIZE + "px", zIndex: 5, pointerEvents: "none", left: "0px", top: "0px" });
document.getElementById("page-map").appendChild(canvas);

const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(2);
renderer.setSize(SIZE, SIZE, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const envMap = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
const cam = new THREE.OrthographicCamera(-UNITS, UNITS, UNITS, -UNITS, 1, 1000);
cam.position.set(0, Math.sin(ELEV) * 300, Math.cos(ELEV) * 300);
cam.lookAt(0, 4, 0);
scene.add(new THREE.HemisphereLight("#ffffff", "#9aa6b5", 1.7));
const sun = new THREE.DirectionalLight("#fff4e2", 2.0); sun.position.set(-60, 120, 80); scene.add(sun);

// 바닥 그림자 (부드러운 타원)
const sc = document.createElement("canvas"); sc.width = sc.height = 128;
const sx = sc.getContext("2d"), grad = sx.createRadialGradient(64, 64, 8, 64, 64, 64);
grad.addColorStop(0, "rgba(20,25,40,.45)"); grad.addColorStop(1, "rgba(20,25,40,0)");
sx.fillStyle = grad; sx.fillRect(0, 0, 128, 128);
const shadowTex = new THREE.CanvasTexture(sc);

const logoTex = new THREE.TextureLoader().load("abb-logo.png"); logoTex.colorSpace = THREE.SRGBColorSpace; logoTex.anisotropy = 8;

function buildCar() {
  const car = new THREE.Group(), body = new THREE.Group(); car.add(body);
  const paint = new THREE.MeshPhysicalMaterial({ envMap, envMapIntensity: 1, color: "#f7f8fa", metalness: 0.25, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08 });
  const red = new THREE.MeshPhysicalMaterial({ envMap, color: "#e30613", metalness: 0.2, roughness: 0.3, clearcoat: 1 });
  const glass = new THREE.MeshPhysicalMaterial({ envMap, envMapIntensity: 1.5, color: "#1b2433", metalness: 0.6, roughness: 0.05, clearcoat: 1 });
  const black = new THREE.MeshStandardMaterial({ color: "#23262e", roughness: 0.5 });
  const lower = new THREE.Mesh(new RoundedBoxGeometry(30, 6.5, 13.5, 4, 2.2), paint); lower.position.y = 5.2;
  const cabin = new THREE.Mesh(new RoundedBoxGeometry(17, 6.2, 12.4, 4, 2.6), paint); cabin.position.set(-2.2, 10.6, 0);
  const roof = new THREE.Mesh(new RoundedBoxGeometry(15.4, 1.2, 12.8, 3, 0.6), paint); roof.position.set(-2.6, 13.9, 0);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(30.3, 1.3, 13.7), red); stripe.position.y = 4.1;
  const ws = new THREE.Mesh(new RoundedBoxGeometry(0.6, 5.4, 11.2, 2, 0.25), glass); ws.position.set(6.3, 10.7, 0); ws.rotation.z = -0.42;
  const rw = new THREE.Mesh(new RoundedBoxGeometry(0.6, 4.4, 10.4, 2, 0.25), glass); rw.position.set(-10.75, 10.9, 0);
  body.add(lower, cabin, roof, stripe, ws, rw);
  for (const z of [6.25, -6.25]) for (const [x, w] of [[2.3, 5.6], [-5.2, 6.6]]) {
    const sw = new THREE.Mesh(new RoundedBoxGeometry(w, 3.9, 0.4, 2, 0.18), glass); sw.position.set(x, 11.1, z); body.add(sw);
  }
  for (const z of [7.4, -7.4]) { const m = new THREE.Mesh(new RoundedBoxGeometry(1.6, 1.6, 1.8, 2, 0.4), paint); m.position.set(5.2, 9.2, z); body.add(m); }
  const grille = new THREE.Mesh(new RoundedBoxGeometry(0.5, 2.2, 7, 2, 0.2), black); grille.position.set(15.1, 5.6, 0); body.add(grille);
  for (const x of [15, -15]) { const b = new THREE.Mesh(new RoundedBoxGeometry(1.6, 2.4, 13.2, 2, 0.6), black); b.position.set(x, 3, 0); body.add(b); }
  for (const x of [9.6, -9.6]) for (const z of [6.75, -6.75]) {
    const arch = new THREE.Mesh(new THREE.TorusGeometry(4.1, 0.75, 8, 24, Math.PI), black); arch.position.set(x, 3.4, z); body.add(arch);
  }
  const hl = new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#fff6d8", emissiveIntensity: 2 });
  const tl = new THREE.MeshStandardMaterial({ color: "#ff3344", emissive: "#ff1d2f", emissiveIntensity: 1.5 });
  for (const z of [-4.8, 4.8]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 3), hl); h.position.set(15.05, 6.4, z); body.add(h);
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 2.6), tl); t.position.set(-15.05, 6.6, z); body.add(t);
  }
  for (const side of [1, -1]) {
    const lg = new THREE.Mesh(new THREE.PlaneGeometry(9, 9 * 66 / 174), new THREE.MeshBasicMaterial({ map: logoTex, transparent: true }));
    lg.position.set(1.5, 6.6, side * 6.8); if (side < 0) lg.rotation.y = Math.PI; body.add(lg);
  }
  const rl = new THREE.Mesh(new THREE.PlaneGeometry(11, 11 * 66 / 174), new THREE.MeshBasicMaterial({ map: logoTex, transparent: true }));
  rl.rotation.x = -Math.PI / 2; rl.position.set(-2.6, 14.55, 0); body.add(rl); body.userData.roofLogo = rl;
  const tire = new THREE.MeshStandardMaterial({ color: "#16181e", roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({ envMap, color: "#c9ced8", metalness: 0.8, roughness: 0.25 });
  const wheels = [];
  for (const x of [9.6, -9.6]) for (const z of [6.4, -6.4]) {
    const w = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.3, 2.6, 28), tire); t.rotation.x = Math.PI / 2;
    const r = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 2.7, 6), rim); r.rotation.x = Math.PI / 2;
    w.add(t, r); w.position.set(x, 3.3, z); car.add(w); wheels.push(w);
  }
  const sh = new THREE.Mesh(new THREE.PlaneGeometry(40, 22), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
  sh.rotation.x = -Math.PI / 2; sh.position.y = 0.05; car.add(sh);
  car.userData = { body, wheels, roofLogo: rl };
  return car;
}
const car = buildCar(); scene.add(car);

let yaw = 0, roll = 0, spin = 0, ready = false;
logoTex.onUpdate = () => {};
window.Car3D = {
  draw(p, dir, step, dt) {
    if (dir && Math.hypot(dir.x, dir.y) > 1e-3) {
      const target = Math.atan2(-dir.y, dir.x);
      let d = target - yaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      yaw += d * (1 - Math.exp(-dt * 3.5));   // 방향은 천천히 틀기
      roll += (Math.max(-0.06, Math.min(0.06, -d * 0.5)) - roll) * (1 - Math.exp(-dt * 3));
    } else roll *= 1 - Math.min(1, dt * 4);
    spin -= (step || 0) / 3.3 / 2;   // 지도 2px = 3D 1
    car.rotation.y = yaw;
    car.userData.body.rotation.x = 0;   // 차체 기울임 없음 → 옆면 로고가 흔들리지 않게
    car.userData.wheels.forEach((w) => (w.rotation.z = spin));
    // 지붕 로고는 늘 바로 읽히게 (차가 돌아도 글자는 화면 기준 가로)
    // 지붕·옆면 로고는 차에 붙어 있는 그대로 (따로 돌지 않음)
    canvas.style.left = (p.x - SIZE / 2) + "px";
    canvas.style.top = (p.y - 64 - SIZE / 2 - 6) + "px";
    renderer.render(scene, cam);
    if (!ready) { ready = true; const old = document.getElementById("car"); if (old) old.style.display = "none"; }
  },
};
