'use strict';
/*
 * 《三角洲行动 · 数学战场》客户端
 * 纯 Canvas 渲染 + Socket.io 状态同步。客户端只做表现层与输入采集，
 * 一切判定在服务器。题目文本来自服务器，答案提交后由服务器返回 hit/miss。
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const LINES = 5;

  /* ---------- DOM ---------- */
  const screens = { lobby: $('lobby'), game: $('game') };
  const nameInput = $('nameInput'), codeInput = $('codeInput');
  const joinBtn = $('joinBtn'), createBtn = $('createBtn');
  const lobbyMsg = $('lobbyMsg');
  const cv = $('cv'), ctx = cv.getContext('2d');
  const roomTag = $('roomTag'), waveTag = $('waveTag'), baseHp = $('baseHp');
  const roster = $('roster');
  const terminal = $('terminal'), lockTopic = $('lockTopic'), lockText = $('lockText');
  const answerForm = $('answerForm'), answerInput = $('answerInput');
  const termMsg = $('termMsg');
  const overlay = $('overlay'), ovTitle = $('ovTitle'), ovText = $('ovText');
  const endcard = $('endcard'), endTitle = $('endTitle'), endScores = $('endScores'), againBtn = $('againBtn');

  /* ---------- 状态 ---------- */
  let socket = null;
  const state = {
    me: null,
    enemies: [],          // 来自 world 快照
    roster: [],           // 来自 roster 事件
    selectedId: null,     // 当前锁定的敌人 id
    wave: 1,
    baseHp: 100,
    baseHpDisplay: 100,
    explosions: [],       // 粒子
    floatTexts: [],       // 飘字
    tracerFlash: 0,
    shake: 0,
    players: new Map(),   // id -> roster item (颜色)
  };

  /* ---------- 音效（WebAudio 合成，无外部资源） ---------- */
  let actx = null;
  function ac() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} } return actx; }
  function beep(type, freq, dur, vol = 0.15) {
    const a = ac(); if (!a) return;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + dur);
    o.connect(g); g.connect(a.destination);
    o.start(); o.stop(a.currentTime + dur);
  }
  const sfx = {
    lock: () => beep('square', 880, 0.05, 0.08),
    hit: () => { beep('sawtooth', 220, 0.18, 0.18); setTimeout(() => beep('square', 660, 0.08, 0.1), 30); },
    miss: () => beep('square', 140, 0.18, 0.12),
    breach: () => { beep('sawtooth', 90, 0.4, 0.25); },
    wave: () => { beep('triangle', 523, 0.12, 0.12); setTimeout(() => beep('triangle', 784, 0.18, 0.12), 130); },
    spawn: () => beep('sine', 1200, 0.03, 0.04),
  };

  /* ---------- 工具 ---------- */
  const lerp = (a, b, t) => a + (b - a) * t;
  function laneY(i) {
    // 顶部留出标题区，底部留给基地
    const top = 70, bottom = cv.height - 90;
    return top + (bottom - top) * (i + 0.5) / LINES;
  }
  function enemyX(progress) {
    return lerp(cv.width - 60, 80, progress); // 从右向左推进
  }
  function rectHit(mx, my) {
    // 点击命中敌人
    for (const e of state.enemies) {
      const x = enemyX(e.progress), y = laneY(e.line);
      if (Math.abs(mx - x) < 30 && Math.abs(my - y) < 26) return e.id;
    }
    return null;
  }

  /* ---------- 大厅 ---------- */
  function showLobbyMsg(msg, ok = false) {
    lobbyMsg.textContent = msg;
    lobbyMsg.style.color = ok ? 'var(--accent)' : 'var(--warn)';
  }

  joinBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    const code = codeInput.value.trim();
    if (!name) return showLobbyMsg('请输入干员代号');
    if (!code) return showLobbyMsg('加入行动需填写作战室代码（或点「新建作战室」）');
    connect(name, code);
  });
  createBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) return showLobbyMsg('请先输入干员代号');
    connect(name, '');
  });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });

  function connect(name, code) {
    showLobbyMsg('连接指挥网…');
    if (socket) { socket.disconnect(); socket = null; }
    socket = io({ transports: ['websocket', 'polling'] });
    socket.on('connect', () => { showLobbyMsg('已连接，请求加入…', true); socket.emit('join', { name, code }); });
    socket.on('connect_error', () => showLobbyMsg('无法连接服务器，请确认服务已启动'));
    socket.on('lobbyErr', (m) => showLobbyMsg(m));

    socket.on('welcome', ({ you, room }) => {
      state.me = you;
      enterGame();
      roomTag.textContent = 'ROOM ' + room.code;
      waveTag.textContent = `WAVE ${room.wave || 1}/${room.totalWaves}`;
      onRoster(room.players);
    });

    socket.on('roster', onRoster);
    socket.on('world', onWorld);
    socket.on('waveStart', ({ wave, total }) => {
      state.wave = wave; waveTag.textContent = `WAVE ${wave}/${total}`;
      showOverlay(`WAVE ${wave}`, wave === 1 ? '敌情升级，准备接敌' : '新一波敌情抵达前线');
      sfx.wave();
      setTimeout(hideOverlay, 1400);
    });
    socket.on('waveCleared', ({ wave, next }) => {
      showOverlay(`WAVE ${wave} 清场`, `装甲整备中… 下一波 ${next}`);
      setTimeout(hideOverlay, 1500);
    });
    socket.on('hit', onHit);
    socket.on('breach', onBreach);
    socket.on('end', onEnd);
    socket.on('chat', (m) => { /* 预留：显示战场喊话 */ });
    socket.on('disconnect', () => { showLobbyMsg('与服务器的连接中断'); });
  }

  function enterGame() {
    screens.lobby.classList.remove('active');
    screens.game.classList.add('active');
    resizeCanvas();
    enableInput();
  }
  againBtn.addEventListener('click', () => {
    endcard.classList.add('hidden');
    screens.game.classList.remove('active');
    screens.lobby.classList.add('active');
    if (socket) socket.disconnect();
    socket = null;
  });

  /* ---------- 画布自适应 ---------- */
  function resizeCanvas() {
    const rect = cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.floor(rect.width * dpr);
    cv.height = Math.floor(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 内部坐标使用 CSS 像素
    cv._w = rect.width; cv._h = rect.height;
  }
  window.addEventListener('resize', () => { if (screens.game.classList.contains('active')) resizeCanvas(); });

  // 覆盖 laneY/enemyX 使用 CSS 像素
  function W() { return cv._w || cv.width; }
  function H() { return cv._h || cv.height; }
  function laneY2(i) { const top = 60, bottom = H() - 80; return top + (bottom - top) * (i + 0.5) / LINES; }
  function enemyX2(p) { return lerp(W() - 50, 70, p); }

  /* ---------- 输入 ---------- */
  function enableInput() {
    cv.addEventListener('click', onCanvasClick);
    cv.addEventListener('mousemove', onCanvasMove);
    window.addEventListener('keydown', onKey);
    answerForm.addEventListener('submit', onSubmit);
  }
  function onCanvasClick(e) {
    const rect = cv.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const id = rectHit2(mx, my);
    if (id != null) select(id);
  }
  function rectHit2(mx, my) {
    for (const e of state.enemies) {
      const x = enemyX2(e.progress), y = laneY2(e.line);
      if (Math.abs(mx - x) < 32 && Math.abs(my - y) < 28) return e.id;
    }
    return null;
  }
  let hoverId = null;
  function onCanvasMove(e) {
    const rect = cv.getBoundingClientRect();
    hoverId = rectHit2(e.clientX - rect.left, e.clientY - rect.top);
    cv.style.cursor = hoverId != null ? 'crosshair' : 'default';
  }
  function onKey(e) {
    if (e.target === answerInput) {
      if (e.key === 'Escape') { deselect(); }
      return;
    }
    if (e.key === 'Enter') { answerInput.focus(); return; }
    if (e.key === 'Tab') { e.preventDefault(); cycleTarget(1); return; }
    if (/^[1-9]$/.test(e.key)) {
      const idx = parseInt(e.key, 10) - 1;
      const list = state.enemies;
      if (idx < list.length) select(list[idx].id);
    }
  }
  function cycleTarget(dir) {
    const list = state.enemies;
    if (!list.length) return;
    const i = list.findIndex(x => x.id === state.selectedId);
    const next = (i + dir + list.length) % list.length;
    select(list[next].id);
  }
  function select(id) {
    if (state.selectedId === id) return;
    state.selectedId = id;
    const e = state.enemies.find(x => x.id === id);
    if (!e) { deselect(); return; }
    lockTopic.textContent = e.topic;
    lockText.textContent = e.text;
    answerInput.disabled = false;
    answerForm.querySelector('button').disabled = false;
    answerInput.value = '';
    answerInput.focus();
    termMsg.textContent = '已锁定 — 输入答案开火';
    termMsg.className = 'term-msg';
    sfx.lock();
    socket && socket.emit('lock', { enemyId: id });
  }
  function deselect() {
    state.selectedId = null;
    lockTopic.textContent = '—';
    lockText.textContent = '等待目标…';
    answerInput.value = '';
    answerInput.disabled = true;
    answerForm.querySelector('button').disabled = true;
    socket && socket.emit('unlock');
  }
  function onSubmit(e) {
    e.preventDefault();
    if (state.selectedId == null) return;
    const raw = answerInput.value.trim();
    if (!raw) return;
    socket && socket.emit('answer', { enemyId: state.selectedId, raw });
    // 不立刻清空：等服务端 hit/miss 反馈后再处理
    answerInput.value = '';
  }

  /* ---------- 事件回调 ---------- */
  function onRoster(list) {
    state.roster = list;
    state.players.clear();
    list.forEach(p => state.players.set(p.id, p));
    roster.innerHTML = '';
    list.forEach(p => {
      const el = document.createElement('div');
      el.className = 'roster-item' + (p.dead ? ' dead' : '') + (p.id === (state.me && state.me.id) ? ' me' : '');
      el.innerHTML = `<span class="roster-dot" style="background:${p.color}"></span>
                      <span class="r-name">${escapeHtml(p.name)}</span>
                      <span class="r-score">${p.score}</span>`;
      roster.appendChild(el);
    });
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function onWorld(snap) {
    // 平滑：保留旧位置用于插值由 progress 直接给出
    state.enemies = snap.enemies;
    state.baseHp = snap.baseHp;
    state.wave = snap.wave;
    // 若选中目标已不存在，取消选择
    if (state.selectedId != null && !snap.enemies.some(e => e.id === state.selectedId)) deselect();
  }

  function onHit(h) {
    const e = state.enemies.find(x => x.id === h.enemyId);
    const line = (e && e.line != null) ? e.line : (h.line != null ? h.line : 0);
    const prog = (e && e.progress != null) ? e.progress : (h.x != null ? h.x : 0.7);
    const x = enemyX2(prog), y = laneY2(line);
    if (h.correct) {
      spawnExplosion(x, y, h.color);
      addFloat(x, y, `+${h.score}`, h.color);
      if (h.combo >= 2) addFloat(x, y - 22, `COMBO x${h.combo}`, '#ffb43c');
      sfx.hit();
      state.tracerFlash = 1;
      // 若是自己命中且正在锁它，自动取消（敌人已毁）
      if (h.byId === (state.me && state.me.id)) {
        deselect();
      }
    } else {
      addFloat(x, y, 'MISS', '#ff4d4d');
      sfx.miss();
    }
  }

  function onBreach({ count, damage }) {
    state.shake = 14;
    sfx.breach();
    addFloat(W() / 2, H() / 2, `-${damage} 装甲!`, '#ff4d4d');
    flashBase();
  }

  function onEnd({ win, scores, baseHp }) {
    state.baseHp = baseHp;
    endTitle.textContent = win ? 'HVT 撤离成功' : '基地失守';
    endcard.querySelector('.overlay-box').classList.toggle('lost', !win);
    endScores.innerHTML = '';
    scores.forEach((s, i) => {
      const row = document.createElement('div');
      row.className = 'row' + (s.id === (state.me && state.me.id) ? ' me' : '');
      row.innerHTML = `<span>${i + 1}. <span style="color:${s.color}">${escapeHtml(s.name)}</span></span>
                       <span>${s.score} · 击毁 ${s.kills || 0}</span>`;
      endScores.appendChild(row);
    });
    setTimeout(() => endcard.classList.remove('hidden'), 400);
  }

  /* ---------- 粒子 ---------- */
  function spawnExplosion(x, y, color) {
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 4;
      state.explosions.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, color });
    }
  }
  function addFloat(x, y, text, color) { state.floatTexts.push({ x, y, text, color, life: 1 }); }
  function flashBase() { state.baseFlash = 0.6; }

  /* ---------- 渲染循环 ---------- */
  let lastTs = performance.now();
  function loop(ts) {
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    update(dt);
    render();
    requestAnimationFrame(loop);
  }
  function update(dt) {
    state.baseHpDisplay = lerp(state.baseHpDisplay, state.baseHp, 0.1);
    baseHp.textContent = Math.round(state.baseHpDisplay);
    baseHp.style.color = state.baseHpDisplay < 30 ? '#ff4d4d' : 'var(--text)';
    state.tracerFlash = Math.max(0, state.tracerFlash - dt * 2);
    state.shake = Math.max(0, state.shake - dt * 40);
    state.baseFlash = Math.max(0, (state.baseFlash || 0) - dt);
    for (const p of state.explosions) { p.x += p.vx; p.y += p.vy; p.vy += 0.05; p.life -= dt * 1.6; }
    state.explosions = state.explosions.filter(p => p.life > 0);
    for (const f of state.floatTexts) { f.y -= 30 * dt; f.life -= dt * 0.9; }
    state.floatTexts = state.floatTexts.filter(f => f.life > 0);
  }

  function render() {
    const w = W(), h = H();
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    if (state.shake > 0) ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);

    drawBackground(w, h);
    drawLanes(w, h);
    drawBase(w, h);
    drawEnemies(w, h);
    drawExplosions();
    drawFloats();
    drawHUD(w, h);

    ctx.restore();
  }

  function drawBackground(w, h) {
    // 战场地面
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0a140d'); g.addColorStop(1, '#05080a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    // 网格
    ctx.strokeStyle = 'rgba(76,255,122,0.05)'; ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  }

  function drawLanes(w, h) {
    ctx.font = '10px Consolas, monospace'; ctx.textAlign = 'left';
    for (let i = 0; i < LINES; i++) {
      const y = laneY2(i);
      ctx.strokeStyle = 'rgba(76,255,122,0.10)'; ctx.lineWidth = 1;
      ctx.setLineDash([6, 8]);
      ctx.beginPath(); ctx.moveTo(70, y); ctx.lineTo(w - 50, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(126,143,126,0.5)';
      ctx.fillText(`LANE-${i + 1}`, 8, y + 3);
    }
  }

  function drawBase(w, h) {
    const bx = 40, by = 60, bh = h - 140;
    // 基地墙
    const flash = state.baseFlash > 0 ? state.baseFlash : 0;
    ctx.fillStyle = flash > 0 ? `rgba(255,77,77,${0.4 + flash * 0.4})` : 'rgba(76,255,122,0.12)';
    ctx.fillRect(bx, by, 20, bh);
    ctx.strokeStyle = '#4cff7a'; ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, 20, bh);
    // 装甲条
    const ratio = Math.max(0, state.baseHpDisplay / 100);
    ctx.fillStyle = ratio > 0.3 ? '#4cff7a' : '#ff4d4d';
    ctx.fillRect(bx + 4, by + bh - bh * ratio, 12, bh * ratio);
    ctx.fillStyle = '#7e8f7e'; ctx.font = '10px Consolas'; ctx.textAlign = 'center';
    ctx.save(); ctx.translate(bx - 6, by + bh / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText('BASE ARMOR', 0, 0); ctx.restore();
  }

  function drawEnemies(w, h) {
    const meId = state.me && state.me.id;
    for (let i = 0; i < state.enemies.length; i++) {
      const e = state.enemies[i];
      const x = enemyX2(e.progress), y = laneY2(e.line);
      const lockedByMe = state.selectedId === e.id;
      const lockedByOther = e.locked && e.locked.some(id => id !== meId);
      const hovered = hoverId === e.id;

      // 警戒框
      const boxColor = lockedByMe ? '#4cff7a' : (hovered ? '#ffb43c' : (lockedByOther ? '#4cc4ff' : '#3a4a3c'));
      ctx.strokeStyle = boxColor; ctx.lineWidth = lockedByMe ? 2 : 1;
      ctx.setLineDash(lockedByMe ? [] : [3, 3]);
      ctx.strokeRect(x - 30, y - 24, 60, 48);
      ctx.setLineDash([]);

      // 单位体（菱形+核心）
      ctx.save();
      ctx.translate(x, y);
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 200 + e.id);
      // 进度越接近基地越红
      const danger = Math.min(1, e.progress);
      const r = Math.floor(120 + danger * 135), g = Math.floor(255 - danger * 180), b = Math.floor(120 - danger * 60);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.moveTo(0, -14); ctx.lineTo(14, 0); ctx.lineTo(0, 14); ctx.lineTo(-14, 0); ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#0a0e0a'; ctx.lineWidth = 1.5; ctx.stroke();
      // 核心
      ctx.fillStyle = `rgba(255,255,255,${0.3 + pulse * 0.5})`;
      ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // 序号（快捷键）
      ctx.fillStyle = '#7e8f7e'; ctx.font = '9px Consolas'; ctx.textAlign = 'center';
      ctx.fillText(`[${i + 1}]`, x, y - 30);
      // 主题标签
      ctx.fillStyle = '#d7e6d7'; ctx.font = '10px Consolas';
      ctx.fillText(e.topic, x, y + 34);

      // 进度警示线
      if (e.progress > 0.8) {
        ctx.strokeStyle = `rgba(255,77,77,${0.3 + 0.5 * Math.sin(performance.now() / 80)})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, y - 24); ctx.lineTo(x, y + 24); ctx.stroke();
      }
    }
  }

  function drawExplosions() {
    for (const p of state.explosions) {
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, 2 + p.life * 2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function drawFloats() {
    ctx.textAlign = 'center'; ctx.font = 'bold 16px Consolas';
    for (const f of state.floatTexts) {
      ctx.globalAlpha = Math.max(0, f.life);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }

  function drawHUD(w, h) {
    // 顶部雷达圈装饰
    if (state.tracerFlash > 0) {
      ctx.fillStyle = `rgba(76,255,122,${state.tracerFlash * 0.05})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  /* ---------- overlay ---------- */
  function showOverlay(title, text) { ovTitle.textContent = title; ovText.textContent = text; overlay.classList.remove('hidden'); }
  function hideOverlay() { overlay.classList.add('hidden'); }

  /* ---------- 启动 ---------- */
  // 预填一个随机代号方便快速开始
  nameInput.value = 'Op-' + Math.floor(100 + Math.random() * 900);
  nameInput.focus();
  requestAnimationFrame(loop);
})();
