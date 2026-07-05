'use strict';
/*
 * 《三角洲行动 · 数学战场》权威服务器
 * - Socket.io 房间制联机（1~4 干员同场协作）
 * - 服务器独占战场状态：敌人推进、基地血量、波次、计分
 * - 题目数值解(value)仅存服务端，客户端只拿题面，杜绝前端作弊
 * - 30Hz 固定 tick 推进 + 状态广播
 */

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { generate, checkAnswer } = require('./mathgen');

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, { maxHttpBufferSize: 1e5 });

app.use(express.static(path.join(__dirname, 'public')));

/* ---------- 配置 ---------- */
const TICK_HZ = 30;
const TICK_MS = 1000 / TICK_HZ;
const MAX_PLAYERS = 4;
const TOTAL_WAVES = 10;
const LINES = 5;                  // 跑道条数
const WAVE_BREAK_MS = 3200;       // 波次间隔
const COLORS = ['#4cff7a', '#ffb43c', '#4cc4ff', '#ff7ad0'];

/* ---------- 房间 ---------- */
const rooms = new Map(); // code -> Room

function makeCode() {
  let c;
  do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c));
  return c;
}

function newRoom(code) {
  return {
    code,
    players: new Map(),   // id -> {id, name, color, score, combo, kills, ready, dead}
    enemies: [],          // {id, line, q, progress, speed, hp, lockedBy:Set}
    baseHp: 100,
    wave: 0,
    state: 'lobby',       // lobby | intro | playing | break | won | lost
    spawnQueue: [],       // [{q, line, delay}]
    nextSpawnAt: 0,
    waveClearedAt: 0,
    enemyIdSeq: 1,
    startedAt: 0,
  };
}

function publicRoom(r) {
  return {
    code: r.code,
    wave: r.wave,
    totalWaves: TOTAL_WAVES,
    baseHp: Math.max(0, Math.round(r.baseHp)),
    state: r.state,
    players: [...r.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, score: p.score,
      combo: p.combo, kills: p.kills, dead: p.dead,
    })),
  };
}

// 给客户端的敌人视图（剥离答案）
function enemyView(e) {
  return {
    id: e.id, line: e.line, progress: e.progress,
    topic: e.q.topic, text: e.q.text, difficulty: e.q.difficulty,
    hp: e.hp, locked: [...e.lockedBy],
  };
}

function worldSnapshot(r) {
  return {
    enemies: r.enemies.map(enemyView),
    baseHp: Math.max(0, Math.round(r.baseHp)),
    wave: r.wave, totalWaves: TOTAL_WAVES, state: r.state,
  };
}

/* ---------- 波次生成 ---------- */
function buildWave(r) {
  const wave = r.wave;
  const count = 3 + wave + Math.floor(wave / 2);          // 第1波4个，逐波增加
  const speedBase = 0.018 + wave * 0.0035;                // 每秒 progress 增量基准
  const interval = Math.max(900, 2600 - wave * 160);      // 出生间隔(ms)
  r.spawnQueue = [];
  for (let i = 0; i < count; i++) {
    const q = generate(wave);
    const line = Math.floor(Math.random() * LINES);
    r.spawnQueue.push({
      q, line,
      delay: i * interval + Math.random() * 250,
      speed: speedBase * (0.85 + Math.random() * 0.4),    // 每秒 progress
    });
  }
  r.nextSpawnAt = Date.now();
}

/* ---------- 主 tick ---------- */
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;

  for (const r of rooms.values()) {
    if (r.state === 'playing') stepPlaying(r, now, dt);
    else if (r.state === 'break') stepBreak(r, now);
  }
}, TICK_MS);

function stepPlaying(r, now, dt) {
  // 1. 出生
  while (r.spawnQueue.length && now >= r.spawnQueue[0].delay + r.startedAt) {
    const s = r.spawnQueue.shift();
    r.enemies.push({
      id: r.enemyIdSeq++, line: s.line, q: s.q,
      progress: 0, speed: s.speed, hp: 1, lockedBy: new Set(),
    });
  }

  // 2. 推进
  const damage = 8 + (r.wave) * 1.5;
  for (const e of r.enemies) e.progress += e.speed * dt;

  // 3. 撞基地
  const survivors = [];
  let breached = 0;
  for (const e of r.enemies) {
    if (e.progress >= 1) {
      breached++;
      // 锁定者重置连击
      for (const pid of e.lockedBy) {
        const p = r.players.get(pid);
        if (p) p.combo = 0;
      }
    } else survivors.push(e);
  }
  if (breached > 0) {
    r.baseHp -= breached * damage;
    io.to(r.code).emit('breach', { count: breached, damage: Math.round(breached * damage) });
  }
  r.enemies = survivors;

  // 4. 失败
  if (r.baseHp <= 0) {
    r.baseHp = 0;
    r.state = 'lost';
    io.to(r.code).emit('end', { win: false, scores: scoreBoard(r), baseHp: 0 });
    return;
  }

  // 5. 波次清空检测
  if (r.enemies.length === 0 && r.spawnQueue.length === 0) {
    if (r.wave >= TOTAL_WAVES) {
      r.state = 'won';
      io.to(r.code).emit('end', { win: true, scores: scoreBoard(r), baseHp: Math.round(r.baseHp) });
    } else {
      r.state = 'break';
      r.waveClearedAt = now;
      io.to(r.code).emit('waveCleared', { wave: r.wave, next: r.wave + 1, total: TOTAL_WAVES });
    }
  }

  broadcastWorld(r);
}

function stepBreak(r, now) {
  if (now - r.waveClearedAt >= WAVE_BREAK_MS) {
    startWave(r, r.wave + 1);
  } else {
    // break 期间也持续广播倒计时状态
    broadcastWorld(r);
  }
}

function startWave(r, n) {
  r.wave = n;
  r.state = 'playing';
  r.startedAt = Date.now();
  buildWave(r);
  io.to(r.code).emit('waveStart', { wave: n, total: TOTAL_WAVES });
}

function broadcastWorld(r) {
  io.to(r.code).emit('world', worldSnapshot(r));
}

function scoreBoard(r) {
  return [...r.players.values()]
    .map(p => ({ id: p.id, name: p.name, color: p.color, score: p.score, kills: p.kills }))
    .sort((a, b) => b.score - a.score);
}

/* ---------- Socket ---------- */
io.on('connection', (socket) => {
  let myRoom = null;

  socket.on('join', ({ name, code }) => {
    name = String(name || '').trim().slice(0, 10) || ('Op-' + Math.floor(Math.random() * 900 + 100));
    code = code ? String(code).trim().slice(0, 4) : null;

    let r;
    if (code) {
      r = rooms.get(code);
      if (!r) { return socket.emit('lobbyErr', '作战室代码不存在'); }
      if (r.state !== 'lobby' && r.state !== 'break' && r.state !== 'playing') {
        // 允许中途加入，但若已结束则拒绝
        if (r.state === 'won' || r.state === 'lost') return socket.emit('lobbyErr', '该行动已结束');
      }
      if (r.players.size >= MAX_PLAYERS) return socket.emit('lobbyErr', '作战室已满（最多 4 人）');
    } else {
      r = newRoom(makeCode());
      rooms.set(r.code, r);
    }

    const color = COLORS[r.players.size % COLORS.length];
    const player = {
      id: socket.id, name, color, score: 0, combo: 0, kills: 0, ready: false, dead: false,
    };
    r.players.set(socket.id, player);
    socket.join(r.code);
    myRoom = r;

    socket.emit('welcome', { you: player, room: publicRoom(r) });
    io.to(r.code).emit('roster', publicRoom(r).players);

    // 若对局进行中，立刻把当前战场推给它
    if (r.state === 'playing' || r.state === 'break') {
      socket.emit('waveStart', { wave: r.wave, total: TOTAL_WAVES });
      broadcastWorld(r);
    }

    // 房主（第一个）开始
    scheduleAutoStart(r);
  });

  function scheduleAutoStart(r) {
    if (r.state !== 'lobby') return;
    // 第一个进入的玩家即房主；满人或 6 秒后自动开始
    if (r._startTimer) return;
    r._startTimer = setTimeout(() => {
      r._startTimer = null;
      if (r.state === 'lobby' && r.players.size > 0) startWave(r, 1);
    }, 6000);
    // 满人立刻开
    if (r.players.size >= MAX_PLAYERS) {
      clearTimeout(r._startTimer); r._startTimer = null;
      startWave(r, 1);
    }
  }

  socket.on('start', () => {
    if (!myRoom || myRoom.state !== 'lobby') return;
    clearTimeout(myRoom._startTimer); myRoom._startTimer = null;
    startWave(myRoom, 1);
  });

  // 锁定目标（客户端可视化用，服务器记录以便多人协作显示）
  socket.on('lock', ({ enemyId }) => {
    if (!myRoom) return;
    const e = myRoom.enemies.find(x => x.id === enemyId);
    if (!e) return;
    // 清掉自己之前的锁定
    for (const o of myRoom.enemies) o.lockedBy.delete(socket.id);
    e.lockedBy.add(socket.id);
  });

  socket.on('unlock', () => {
    if (!myRoom) return;
    for (const o of myRoom.enemies) o.lockedBy.delete(socket.id);
  });

  // 答题开火
  socket.on('answer', ({ enemyId, raw }) => {
    if (!myRoom || myRoom.state !== 'playing') return;
    const e = myRoom.enemies.find(x => x.id === enemyId);
    if (!e) return;
    const player = myRoom.players.get(socket.id);
    if (!player) return;

    const ok = checkAnswer(raw, e.q.value);
    if (ok) {
      // 命中摧毁
      player.combo += 1;
      const base = 100 + (e.q.difficulty || 1) * 20;
      const comboBonus = Math.floor(base * Math.min(player.combo - 1, 5) * 0.15);
      const gain = base + comboBonus;
      player.score += gain;
      player.kills += 1;
      myRoom.enemies = myRoom.enemies.filter(x => x.id !== enemyId);
      io.to(myRoom.code).emit('hit', {
        enemyId, byId: socket.id, byName: player.name, color: player.color,
        score: gain, combo: player.combo, correct: true, x: e.progress, line: e.line,
      });
      io.to(myRoom.code).emit('roster', publicRoom(myRoom).players);
    } else {
      player.combo = 0;
      io.to(myRoom.code).emit('hit', {
        enemyId, byId: socket.id, byName: player.name, color: player.color,
        correct: false, answer: String(raw).slice(0, 24),
      });
      io.to(myRoom.code).emit('roster', publicRoom(myRoom).players);
    }
  });

  socket.on('chat', (msg) => {
    if (!myRoom) return;
    const p = myRoom.players.get(socket.id);
    if (!p) return;
    io.to(myRoom.code).emit('chat', { name: p.name, color: p.color, msg: String(msg).slice(0, 80) });
  });

  socket.on('disconnect', () => {
    if (!myRoom) return;
    myRoom.players.delete(socket.id);
    for (const o of myRoom.enemies) o.lockedBy.delete(socket.id);
    if (myRoom.players.size === 0) {
      clearTimeout(myRoom._startTimer);
      rooms.delete(myRoom.code);
    } else {
      io.to(myRoom.code).emit('roster', publicRoom(myRoom).players);
      // 房间仍可继续
    }
    myRoom = null;
  });

  /* ---------- 测试钩子（仅当显式开启时注册，生产零影响） ---------- */
  if (process.env.TEST_HOOK) {
    socket.on('__peek', ({ enemyId }) => {
      if (!myRoom) return;
      const e = myRoom.enemies.find(x => x.id === enemyId);
      if (e) socket.emit('__peek', { enemyId, value: e.q.value, answer: e.q.answer });
    });
  }
});

/* ---------- 启动 ---------- */
const PORT = process.env.PORT || 3999;
httpServer.listen(PORT, () => {
  console.log(`▲ DELTA MATH OPS  server up  →  http://localhost:${PORT}`);
});
