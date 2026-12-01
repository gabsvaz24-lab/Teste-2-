'use strict';
/* =====================================================================
   FPS V0.1 — protótipo 3D (Three.js r128, build global)
   Módulos (classes independentes, ligadas só pela classe Game):
     CFG     -> balanceamento central
     Input   -> toque + teclado (futuro: gamepad / controles VR)
     World   -> cenário, colisão, waypoints (futuro: territórios)
     Player  -> câmera, movimento, vida
     Weapon  -> munição, recarga, cadência
     Target  -> alvos/IA básica (futuro: IA avançada, equipes)
     UI      -> HUD e telas
     Game    -> loop, estados, disparo
   ===================================================================== */

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function mulberry32(a) { // gerador pseudoaleatório: cidade sempre igual
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

/* ---------- Configuração ---------- */
const CFG = {
  player: { r: 0.4, eye: 1.65, walk: 4.2, run: 7, hp: 100, sens: 0.0042, bound: 58.5 },
  weapon: { mag: 12, reserve: 48, delay: 0.16, reload: 1.4, range: 90, body: 25, head: 50, recoil: 0.012 },
  target: { hp: 100, respawn: 4, speed: 2.2, range: 28, delay: 2.2, dmg: 8, hit: 0.4, killAmmo: 6, killHp: 10 },
};

/* ---------- Entrada (toque + teclado) ---------- */
class Input {
  constructor() {
    this.move = { x: 0, y: 0 }; this.lookDX = 0; this.lookDY = 0;
    this.firing = false; this.sprint = false; this.reloadReq = false; this.keys = {};
    this.joystick($('joyZone'), $('joyBase'), $('joyKnob'));
    this.look($('lookZone'));
    this.look($('btnFire'), () => this.firing = true, () => this.firing = false); // mirar atirando
    const s = $('btnSprint');
    s.addEventListener('pointerdown', e => { this.sprint = true; s.classList.add('on'); s.setPointerCapture(e.pointerId); });
    const su = () => { this.sprint = false; s.classList.remove('on'); };
    s.addEventListener('pointerup', su); s.addEventListener('pointercancel', su);
    $('btnReload').addEventListener('pointerdown', () => this.reloadReq = true);
    addEventListener('keydown', e => { this.keys[e.code] = true; if (e.code === 'KeyR') this.reloadReq = true; if (e.code === 'Space') this.firing = true; });
    addEventListener('keyup', e => { this.keys[e.code] = false; if (e.code === 'Space') this.firing = false; });
    document.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    document.addEventListener('contextmenu', e => e.preventDefault());
  }
  joystick(zone, base, knob) {
    const R = 55; let id = null, ox = 0, oy = 0;
    zone.addEventListener('pointerdown', e => {
      if (id !== null) return; id = e.pointerId; zone.setPointerCapture(id); ox = e.clientX; oy = e.clientY;
      base.style.left = ox + 'px'; base.style.top = oy + 'px'; base.style.display = 'block';
    });
    zone.addEventListener('pointermove', e => {
      if (e.pointerId !== id) return; let dx = e.clientX - ox, dy = e.clientY - oy; const d = Math.hypot(dx, dy);
      if (d > R) { dx *= R / d; dy *= R / d; }
      this.move.x = dx / R; this.move.y = -dy / R;
      knob.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px))`;
    });
    const end = e => { if (e.pointerId !== id) return; id = null; this.move.x = this.move.y = 0; base.style.display = 'none'; knob.style.transform = 'translate(-50%,-50%)'; };
    zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
  }
  look(el, onDown, onUp) {
    let id = null, lx = 0, ly = 0;
    el.addEventListener('pointerdown', e => { if (id !== null) return; id = e.pointerId; el.setPointerCapture(id); lx = e.clientX; ly = e.clientY; onDown && onDown(); });
    el.addEventListener('pointermove', e => { if (e.pointerId !== id) return; this.lookDX += e.clientX - lx; this.lookDY += e.clientY - ly; lx = e.clientX; ly = e.clientY; });
    const end = e => { if (e.pointerId !== id) return; id = null; onUp && onUp(); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  getMove() {
    const k = this.keys; let x = this.move.x, y = this.move.y;
    if (k.KeyW || k.ArrowUp) y += 1; if (k.KeyS || k.ArrowDown) y -= 1;
    if (k.KeyD || k.ArrowRight) x += 1; if (k.KeyA || k.ArrowLeft) x -= 1;
    return { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
  }
  isSprint() { return this.sprint || this.keys.ShiftLeft || Math.hypot(this.move.x, this.move.y) > 0.95; }
  reset() { this.move.x = this.move.y = 0; this.lookDX = this.lookDY = 0; this.firing = this.sprint = false; $('btnSprint').classList.remove('on'); $('joyBase').style.display = 'none'; }
}

/* ---------- Cenário ---------- */
class World {
  constructor(scene) {
    this.scene = scene; this.solids = []; this.cols = []; this.wps = []; this.nb = [];
    this.geo = new THREE.BoxGeometry(1, 1, 1); // geometria compartilhada (leve)
    scene.background = new THREE.Color(0x9fb8d0); scene.fog = new THREE.Fog(0x9fb8d0, 40, 150);
    scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x555555, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 0.7); sun.position.set(30, 60, 20); scene.add(sun);
    const mat = c => new THREE.MeshLambertMaterial({ color: c });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), mat(0x3a3e44)); ground.rotation.x = -Math.PI / 2; scene.add(ground);
    const lot = mat(0x5b5e62), wall = mat(0x6d6a63), crate = mat(0x8b6b3e);
    const pal = [0x8a8f98, 0x9c8f80, 0x7d8a94, 0xa39a8c, 0x6f7c85].map(mat);
    const rnd = mulberry32(7);
    // Grade 3x3 de quadras (24x24) separadas por ruas de 12; cada quadra = 4 prédios com vielas de 3
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cx = i * 36, cz = j * 36;
      const l = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), lot); l.rotation.x = -Math.PI / 2; l.position.set(cx, 0.02, cz); scene.add(l);
      if (!i && !j) { // praça central com muretas e caixote
        this.box(0, 0, 2, 2, 2, crate);
        for (const s of [-1, 1]) { this.box(-6, s * 8, 6, 0.6, 1.2, wall); this.box(6, s * 8, 6, 0.6, 1.2, wall); this.box(s * 8, -6, 0.6, 6, 1.2, wall); this.box(s * 8, 6, 0.6, 6, 1.2, wall); }
        continue;
      }
      for (const sx of [-1, 1]) for (const sz of [-1, 1])
        if (rnd() > 0.12) this.box(cx + sx * 6.75, cz + sz * 6.75, 10.5, 10.5, 5 + rnd() * 13, pal[(rnd() * 5) | 0]);
    }
    for (const s of [-1, 1]) { this.box(0, s * 60.5, 122, 1, 6, wall); this.box(s * 60.5, 0, 1, 122, 6, wall); } // limites
    for (const [x, z] of [[21.5, -30], [-14.5, 25], [14, -8], [-21.5, 5], [50.5, -20], [-57, 15], [8, 57], [-30, -51]]) this.box(x, z, 2, 2, 1.4, crate);
    // Waypoints no centro das ruas (patrulha) e vizinhos
    const A = [-54, -18, 18, 54];
    for (const x of A) for (const z of A) this.wps.push({ x, z });
    this.wps.forEach((a, i) => this.nb[i] = this.wps.map((b, j) => j).filter(j => {
      const b = this.wps[j]; return (a.x === b.x && Math.abs(a.z - b.z) === 36) || (a.z === b.z && Math.abs(a.x - b.x) === 36); }));
  }
  box(x, z, w, d, h, m) {
    const b = new THREE.Mesh(this.geo, m); b.scale.set(w, h, d); b.position.set(x, h / 2, z);
    this.scene.add(b); this.solids.push(b); this.cols.push({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
  }
  // Empurra um círculo (pos, r) para fora das caixas de colisão
  resolve(pos, r) {
    for (const c of this.cols) {
      const cx = clamp(pos.x, c.x0, c.x1), cz = clamp(pos.z, c.z0, c.z1), dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      if (d2 > 1e-8) { const d = Math.sqrt(d2), p = (r - d) / d; pos.x += dx * p; pos.z += dz * p; }
      else { const l = pos.x - c.x0, rr = c.x1 - pos.x, t = pos.z - c.z0, b = c.z1 - pos.z, m = Math.min(l, rr, t, b);
        if (m === l) pos.x = c.x0 - r; else if (m === rr) pos.x = c.x1 + r; else if (m === t) pos.z = c.z0 - r; else pos.z = c.z1 + r; }
    }
  }
}

/* ---------- Jogador ---------- */
class Player {
  constructor() { this.pos = new THREE.Vector3(); this.reset(); }
  reset() { this.pos.set(0, 0, 18); this.yaw = 0; this.pitch = 0; this.recoil = 0; this.bob = 0; this.hp = CFG.player.hp; this.alive = true; }
  update(dt, inp, world) {
    this.yaw -= inp.lookDX * CFG.player.sens; this.pitch = clamp(this.pitch - inp.lookDY * CFG.player.sens, -1.45, 1.45);
    inp.lookDX = inp.lookDY = 0;
    const m = inp.getMove(), moving = Math.hypot(m.x, m.y) > 0.05, sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    let vx = -sy * m.y + cy * m.x, vz = -cy * m.y - sy * m.x; const len = Math.hypot(vx, vz);
    if (len > 1) { vx /= len; vz /= len; }
    const sp = inp.isSprint() && moving ? CFG.player.run : CFG.player.walk;
    this.pos.x += vx * sp * dt; this.pos.z += vz * sp * dt;
    world.resolve(this.pos, CFG.player.r);
    this.pos.x = clamp(this.pos.x, -CFG.player.bound, CFG.player.bound); this.pos.z = clamp(this.pos.z, -CFG.player.bound, CFG.player.bound);
    if (moving) this.bob += dt * sp * 1.6;
    this.recoil *= 1 - Math.min(1, dt * 10);
  }
}

/* ---------- Arma ---------- */
class Weapon {
  constructor() { this.reset(); }
  reset() { this.mag = CFG.weapon.mag; this.reserve = CFG.weapon.reserve; this.cd = 0; this.rt = 0; }
  get reloading() { return this.rt > 0; }
  canFire() { return this.cd <= 0 && !this.reloading; }
  startReload() { if (this.reloading || this.mag >= CFG.weapon.mag || this.reserve <= 0) return false; this.rt = CFG.weapon.reload; return true; }
  update(dt) {
    if (this.cd > 0) this.cd -= dt;
    if (this.rt > 0) { this.rt -= dt; if (this.rt <= 0) { this.rt = 0; const t = Math.min(CFG.weapon.mag - this.mag, this.reserve); this.mag += t; this.reserve -= t; } }
  }
}

/* ---------- Alvos / IA básica ----------
   static  = boneco parado | patrol = patrulha ruas | shooter = patrulha e atira se vê o jogador */
class Target {
  constructor(scene, world, def) {
    this.w = world; this.type = def.type; this.home = def;
    const m = new THREE.MeshLambertMaterial({ color: { static: 0xe0a030, patrol: 0x4a8fd9, shooter: 0xd94a4a }[def.type] });
    this.g = new THREE.Group(); this.hit = [];
    const part = (geo, y, p) => { const o = new THREE.Mesh(geo, m); o.position.y = y; o.userData = { t: this, p }; this.g.add(o); this.hit.push(o); };
    part(new THREE.BoxGeometry(0.7, 1.2, 0.4), 0.9, 'body'); part(new THREE.SphereGeometry(0.22, 10, 8), 1.75, 'head');
    this.bar = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.1), new THREE.MeshBasicMaterial({ color: 0x3be06a }));
    this.bar.position.y = 2.2; this.g.add(this.bar); scene.add(this.g); this.reset();
  }
  reset() {
    this.hp = CFG.target.hp; this.dead = false; this.g.visible = true; this.bar.scale.x = 1; this.shootT = 1 + Math.random() * 2;
    let best = 0, bd = 1e9; this.w.wps.forEach((p, i) => { const d = Math.hypot(p.x - this.home.x, p.z - this.home.z); if (d < bd) { bd = d; best = i; } });
    this.wp = best; const s = this.type === 'static' ? this.home : this.w.wps[best]; this.g.position.set(s.x, 0, s.z);
  }
  damage(n) {
    this.hp -= n; this.bar.scale.x = Math.max(0.001, this.hp / CFG.target.hp);
    if (this.hp <= 0) { this.dead = true; this.g.visible = false; this.rt = CFG.target.respawn; return true; } return false;
  }
  update(dt, game) {
    if (this.dead) { this.rt -= dt; if (this.rt <= 0) this.reset(); return; }
    this.bar.lookAt(game.camera.position);
    if (this.type === 'static') return;
    const p = this.g.position, pl = game.player.pos; let engaging = false;
    if (this.type === 'shooter' && game.player.alive && Math.hypot(pl.x - p.x, pl.z - p.z) < CFG.target.range && game.los(p.x, p.z, pl.x, pl.z)) {
      engaging = true; this.g.rotation.y = Math.atan2(pl.x - p.x, pl.z - p.z);
      this.shootT -= dt; if (this.shootT <= 0) { this.shootT = CFG.target.delay * (0.7 + Math.random() * 0.6); game.enemyShoot(p); }
    }
    if (engaging) return;
    const w = this.w.wps[this.wp], dx = w.x - p.x, dz = w.z - p.z, d = Math.hypot(dx, dz);
    if (d < 0.3) { const n = this.w.nb[this.wp]; this.wp = n[(Math.random() * n.length) | 0]; }
    else { p.x += dx / d * CFG.target.speed * dt; p.z += dz / d * CFG.target.speed * dt; this.g.rotation.y = Math.atan2(dx, dz); }
  }
}

/* ---------- Interface ---------- */
class UI {
  constructor() { this.ov = { menu: $('menu'), pause: $('pause'), over: $('over') }; this.tt = 0; }
  show(name) { for (const k in this.ov) this.ov[k].classList.toggle('show', k === name); }
  hud(p, w, score) {
    $('hpFill').style.width = p.hp + '%'; $('hpText').textContent = Math.ceil(p.hp);
    $('ammo').textContent = w.reloading ? 'RECARREGANDO…' : `${w.mag} / ${w.reserve}`; $('score').textContent = score;
  }
  toast(msg, ms = 1200) { const t = $('toast'); t.textContent = msg; t.style.opacity = 1; clearTimeout(this.tt); this.tt = setTimeout(() => t.style.opacity = 0, ms); }
  flash(id, cls) { const e = $(id); e.classList.remove('show'); void e.offsetWidth; e.classList.add('show'); if (cls !== undefined) e.classList.toggle('kill', cls); }
}

/* ---------- Jogo ---------- */
class Game {
  constructor() {
    if (typeof THREE === 'undefined') { $('menu').querySelector('p').textContent = 'Erro: Three.js não carregou (sem internet?).'; $('btnStart').style.display = 'none'; return; }
    this.renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); // desempenho em celular intermediário
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 170); this.camera.rotation.order = 'YXZ'; this.scene.add(this.camera);
    this.world = new World(this.scene); this.player = new Player(); this.weapon = new Weapon();
    this.input = new Input(); this.ui = new UI(); this.ray = new THREE.Raycaster(); this.score = 0; this.state = 'menu'; this.orbit = 0;
    // Arma simples presa à câmera + clarão do disparo
    this.gun = new THREE.Mesh(this.world.geo, new THREE.MeshLambertMaterial({ color: 0x222222 })); this.gun.scale.set(0.07, 0.1, 0.4); this.gun.position.set(0.22, -0.2, -0.45); this.camera.add(this.gun);
    this.flashM = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffdd66 })); this.flashM.position.set(0.22, -0.18, -0.7); this.flashM.visible = false; this.camera.add(this.flashM);
    this.flashT = 0; this.kick = 0;
    // Rastros de tiro (pool)
    this.trs = []; this.ti = 0;
    for (let i = 0; i < 6; i++) { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xffe9a0 })); l.visible = false; l.frustumCulled = false; this.scene.add(l); this.trs.push({ l, t: 0 }); }
    // Alvos de treino
    this.targets = [[0, -18, 'static'], [-18, -36, 'static'], [36, -18, 'static'], [-36, 18, 'static'], [-54, -18, 'patrol'], [54, 18, 'patrol'], [18, -54, 'shooter'], [-18, 54, 'shooter']]
      .map(([x, z, type]) => new Target(this.scene, this.world, { x, z, type }));
    $('btnStart').onclick = $('btnAgain').onclick = $('btnRestart').onclick = () => this.start();
    $('btnResume').onclick = () => this.resume(); $('btnMenu').onclick = () => this.menu(); $('btnPause').onclick = () => this.pause();
    addEventListener('resize', () => this.resize()); document.addEventListener('visibilitychange', () => document.hidden && this.pause());
    this.resize(); this.clock = new THREE.Clock(); this.tick = this.tick.bind(this); this.tick();
  }
  resize() { this.renderer.setSize(innerWidth, innerHeight, false); this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); }

  /* Estados */
  start() {
    this.player.reset(); this.weapon.reset(); this.score = 0; this.input.reset(); this.targets.forEach(t => t.reset());
    this.state = 'playing'; document.body.classList.add('playing'); this.ui.show(null); this.gun.visible = true;
    try { const e = document.documentElement, p = (e.requestFullscreen || e.webkitRequestFullscreen).call(e); p && p.catch && p.catch(() => {});
      screen.orientation.lock('landscape').catch(() => {}); } catch (e) {}
    try { this.ac = this.ac || new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  }
  pause() { if (this.state !== 'playing') return; this.state = 'paused'; this.input.reset(); this.ui.show('pause'); }
  resume() { this.state = 'playing'; this.ui.show(null); }
  menu() { this.state = 'menu'; document.body.classList.remove('playing'); this.gun.visible = false; this.ui.show('menu'); }
  gameOver() { this.state = 'dead'; this.input.reset(); $('finalScore').textContent = this.score; this.ui.show('over'); }

  /* Utilidades */
  beep(f, d) { const c = this.ac; if (!c) return; const o = c.createOscillator(), g = c.createGain(), t = c.currentTime;
    o.type = 'square'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f / 3, t + d); g.gain.setValueAtTime(0.08, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + d); }
  tracer(a, b, c) { const o = this.trs[this.ti = (this.ti + 1) % this.trs.length], p = o.l.geometry.attributes.position;
    p.setXYZ(0, a.x, a.y, a.z); p.setXYZ(1, b.x, b.y, b.z); p.needsUpdate = true; o.l.material.color.setHex(c); o.l.visible = true; o.t = 0.08; }
  los(x0, z0, x1, z1) { // linha de visão (sem prédio no caminho)
    const a = new THREE.Vector3(x0, 1.5, z0), b = new THREE.Vector3(x1, 1.5, z1), d = b.clone().sub(a), len = d.length();
    this.ray.set(a, d.normalize()); this.ray.far = len; return this.ray.intersectObjects(this.world.solids, false).length === 0;
  }

  /* Disparo do jogador (hitscan) */
  fire() {
    const w = this.weapon;
    if (w.mag <= 0) { w.cd = 0.25; if (w.startReload()) { this.ui.toast('Recarregando…'); this.beep(300, 0.1); } else { this.ui.toast('Sem munição!'); this.beep(900, 0.04); } return; }
    w.mag--; w.cd = CFG.weapon.delay; this.player.recoil += CFG.weapon.recoil; this.kick = 1; this.flashT = 0.04; this.beep(220, 0.1);
    this.camera.updateMatrixWorld(true);
    const dir = new THREE.Vector3(); this.camera.getWorldDirection(dir);
    const objs = this.world.solids.slice(); this.targets.forEach(t => { if (!t.dead) objs.push(...t.hit); });
    this.ray.set(this.camera.position, dir); this.ray.far = CFG.weapon.range;
    const h = this.ray.intersectObjects(objs, false)[0], muzzle = new THREE.Vector3(); this.flashM.getWorldPosition(muzzle);
    const end = h ? h.point : this.camera.position.clone().addScaledVector(dir, 60); this.tracer(muzzle, end, 0xffe9a0);
    if (h && h.object.userData.t) {
      const t = h.object.userData.t, head = h.object.userData.p === 'head', killed = t.damage(head ? CFG.weapon.head : CFG.weapon.body);
      this.ui.flash('hitmark', killed); this.beep(700, 0.05);
      if (killed) { this.score += head ? 150 : 100; w.reserve += CFG.target.killAmmo; this.player.hp = Math.min(CFG.player.hp, this.player.hp + CFG.target.killHp); }
    }
    if (w.mag === 0 && w.startReload()) this.ui.toast('Recarregando…');
  }
  /* Disparo inimigo: pode errar */
  enemyShoot(p) {
    const pl = this.player.pos, from = new THREE.Vector3(p.x, 1.5, p.z), to = new THREE.Vector3(pl.x, 1.4, pl.z);
    const hit = Math.random() < CFG.target.hit; if (!hit) to.add(new THREE.Vector3((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3));
    this.tracer(from, to, 0xff5544); this.beep(160, 0.12);
    if (hit) { this.player.hp = Math.max(0, this.player.hp - CFG.target.dmg); this.ui.flash('dmg'); if (this.player.hp <= 0) { this.player.alive = false; this.gameOver(); } }
  }

  update(dt) {
    const inp = this.input, w = this.weapon;
    this.player.update(dt, inp, this.world);
    if (inp.reloadReq) { inp.reloadReq = false; if (w.s