'use strict';
/*
 * 六年级数学题库生成器（人教版六年级上/下册覆盖）
 * 被 server.js 作为权威题源使用。每题产出统一结构：
 *   { topic, text, answer, value, difficulty }
 * value 为该题的唯一数值解（应用题也映射为纯数值），
 * client 提交后由 normalize+compare 容差比对，从而同时接受分数/小数/百分数书写。
 *
 * 题型分布随波次 difficulty(1..5) 动态加权，保证早期简单、后期挑战。
 */

const { inspect } = require('util');

/* ---------- 工具 ---------- */
function rnd(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { [a, b] = [b, a % b]; } return a || 1; }
function frac(n, d) { if (d === 0) d = 1; const g = gcd(n, d); n /= g; d /= g; if (d < 0) { n = -n; d = -d; } return { n, d }; }
function fstr(n, d) { const f = frac(n, d); return f.d === 1 ? `${f.n}` : `${f.n}/${f.d}`; }

// 把任意用户输入归一为数值。支持 "3/4" "0.75" "75%" "1 1/2" "-3"
function parseNumeric(raw) {
  if (raw == null) return NaN;
  let s = String(raw).trim().replace(/，/g, ',').replace(/\s+/g, ' ');
  if (s === '') return NaN;
  let pct = false;
  if (s.endsWith('%')) { pct = true; s = s.slice(0, -1).trim(); }
  s = s.replace(/[×x]/gi, '*');
  // 带分数 "1 1/2" -> "1.5"? 保留分数语义：a b/c -> (a*c+b)/c
  const mixed = s.match(/^(-?\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    let sign = mixed[1].startsWith('-') ? -1 : 1;
    const a = Math.abs(+mixed[1]), b = +mixed[2], c = +mixed[3];
    if (c === 0) return NaN;
    return sign * (a + b / c) * (pct ? 0.01 : 1);
  }
  if (s.includes('/')) {
    const parts = s.split('/');
    if (parts.length !== 2) return NaN;
    const a = Number(parts[0]), b = Number(parts[1]);
    if (!isFinite(a) || !isFinite(b) || b === 0) return NaN;
    return (a / b) * (pct ? 0.01 : 1);
  }
  const v = Number(s);
  if (!isFinite(v)) return NaN;
  return v * (pct ? 0.01 : 1);
}

function checkAnswer(raw, value) {
  const v = parseNumeric(raw);
  if (!isFinite(v)) return false;
  // 分数题用更紧容差，避免 1/3 与 0.33 抵触；这里统一 1e-4
  return Math.abs(v - value) < 1e-4;
}

/* ---------- 题型生成器 ---------- */
// 每个生成器返回 { topic, text, value }，value 为数值解

function t_fraction(diff) {
  // 分数四则（六年级上核心）
  const big = diff >= 3 ? 9 : 5;
  const a = rnd(1, big), b = rnd(2, big + 2);
  const c = rnd(1, big), d = rnd(2, big + 2);
  const op = pick(diff <= 2 ? ['+', '-'] : ['+', '-', '×', '÷']);
  let value, expr, ansStr;
  if (op === '+') { value = a / b + c / d; expr = `${fstr(a, b)} + ${fstr(c, d)}`; ansStr = fstr(a * d + c * b, b * d); }
  else if (op === '-') { value = a / b - c / d; expr = `${fstr(a, b)} - ${fstr(c, d)}`; ansStr = fstr(a * d - c * b, b * d); }
  else if (op === '×') { value = (a * c) / (b * d); expr = `${fstr(a, b)} × ${fstr(c, d)}`; ansStr = fstr(a * c, b * d); }
  else { value = (a * d) / (b * c); expr = `${fstr(a, b)} ÷ ${fstr(c, d)}`; ansStr = fstr(a * d, b * c); }
  return { topic: '分数运算', text: `计算：${expr} = ？`, value, answer: ansStr };
}

function t_percent(diff) {
  // 百分数应用：折扣 / 增长率 / 求部分
  const base = rnd(2, 9) * 10; // 20..90
  const mode = pick(diff <= 2 ? ['discount', 'part'] : ['discount', 'part', 'growth']);
  if (mode === 'discount') {
    const off = pick([10, 20, 25, 30, 40, 50, 60, 75, 80]);
    const price = rnd(5, 20) * 10;
    const paid = price * (1 - off / 100);
    return { topic: '百分数·折扣', text: `一件商品原价 ${price} 元，打 ${off}% 折，现价多少元？`, value: paid, answer: String(paid) };
  }
  if (mode === 'part') {
    const whole = rnd(4, 12) * 25; // 100/200...
    const p = pick([10, 20, 25, 40, 60, 75]);
    return { topic: '百分数·求部分', text: `${whole} 的 ${p}% 是多少？`, value: whole * p / 100, answer: String(whole * p / 100) };
  }
  // growth
  const oldv = rnd(2, 10) * 100;
  const rate = pick([10, 15, 20, 25, 30]);
  return { topic: '百分数·增长率', text: `去年产量 ${oldv} 吨，今年比去年增长 ${rate}%，今年产量多少吨？`, value: oldv * (1 + rate / 100), answer: String(oldv * (1 + rate / 100)) };
}

function t_ratio(diff) {
  // 比和比例
  if (diff <= 2 || Math.random() < 0.5) {
    // 化简比 a:b
    const k = rnd(2, 6);
    const m = rnd(2, 6);
    const a = k * rnd(1, 4), b = k * m;
    const g = gcd(a, b);
    return { topic: '比·化简', text: `把比 ${a} : ${b} 化成最简整数比，求前项（最简比 a:b 中的 a）。`, value: a / g, answer: String(a / g) };
  }
  // 比例求解 a/b = c/x
  const a = rnd(1, 6), b = rnd(2, 8), c = rnd(1, 6);
  const x = b * c;
  return { topic: '比例', text: `解比例：${a} : ${b} = ${c} : x，求 x。`, value: x, answer: String(x) };
}

function t_circle(diff) {
  const r = rnd(2, 9);
  const use = pick(diff <= 2 ? ['C', 'A'] : ['C', 'A', 'A']);
  if (use === 'C') {
    const text = pick([`已知圆的半径 r = ${r} cm，求周长 C（π 取 3.14）。`, `已知圆的半径 r = ${r} cm，求周长（π 取 3.14）。`]);
    return { topic: '圆·周长', text, value: 2 * 3.14 * r, answer: String(2 * 3.14 * r) };
  }
  return { topic: '圆·面积', text: `已知圆的半径 r = ${r} cm，求面积 S（π 取 3.14）。`, value: 3.14 * r * r, answer: String(3.14 * r * r) };
}

function t_cylinder(diff) {
  const r = rnd(2, 5), h = rnd(3, 10);
  if (Math.random() < 0.5) {
    return { topic: '圆柱·体积', text: `圆柱底面半径 ${r} cm，高 ${h} cm，求体积（π 取 3.14）。`, value: 3.14 * r * r * h, answer: String(3.14 * r * r * h) };
  }
  // 圆锥体积
  return { topic: '圆锥·体积', text: `圆锥底面半径 ${r} cm，高 ${h} cm，求体积（π 取 3.14）。`, value: 3.14 * r * r * h / 3, answer: String(3.14 * r * r * h / 3) };
}

function t_negative(diff) {
  // 负数基础：温差、数轴
  const a = -rnd(2, 15), b = rnd(2, 15);
  const mode = pick(['diff', 'sum']);
  if (mode === 'diff') {
    return { topic: '负数·温差', text: `某地中午气温 ${b}℃，夜间气温 ${a}℃，昼夜温差是多少℃？`, value: b - a, answer: String(b - a) };
  }
  const c = pick([-1, 1]) * rnd(1, 10);
  return { topic: '负数·加法', text: `计算：${a} + (${c}) = ？`, value: a + c, answer: String(a + c) };
}

function t_word(diff) {
  // 典型应用题（鸡兔同笼 / 工程问题 / 行程问题），答案数值
  const mode = pick(diff <= 2 ? ['eng', 'travel'] : ['rabbit', 'eng', 'travel']);
  if (mode === 'rabbit') {
    const head = rnd(5, 15);
    const rabbit = rnd(1, head - 1);
    const chick = head - rabbit;
    const leg = chick * 2 + rabbit * 4;
    return { topic: '鸡兔同笼', text: `鸡兔同笼，共有 ${head} 个头、${leg} 条腿，问兔有多少只？`, value: rabbit, answer: String(rabbit) };
  }
  if (mode === 'eng') {
    const t1 = rnd(3, 8), t2 = rnd(3, 8);
    const x = (t1 * t2) / (t1 + t2);
    return { topic: '工程问题', text: `甲单独做需 ${t1} 天，乙单独做需 ${t2} 天，两人合作几天完成？（结果保留两位小数或写分数）`, value: x, answer: fstr(t1 * t2, t1 + t2) };
  }
  const v1 = rnd(40, 80), v2 = rnd(40, 80), t = rnd(2, 5);
  return { topic: '行程问题', text: `甲车速度 ${v1} km/h，乙车速度 ${v2} km/h，两车同时相向而行 ${t} 小时，两地相距多少 km？`, value: (v1 + v2) * t, answer: String((v1 + v2) * t) };
}

function t_sequence(diff) {
  // 找规律（等差/等比简易）
  if (Math.random() < 0.6) {
    const a = rnd(1, 5), d = rnd(1, 6);
    const seq = [a, a + d, a + 2 * d, a + 3 * d];
    return { topic: '找规律·等差', text: `找规律填数：${seq.join('、')}、？`, value: a + 4 * d, answer: String(a + 4 * d) };
  }
  const a = rnd(1, 3);
  const seq = [a, a * 2, a * 4, a * 8];
  return { topic: '找规律·等比', text: `找规律填数：${seq.join('、')}、？`, value: a * 16, answer: String(a * 16) };
}

/* ---------- 分发 ---------- */
const TOPICS = [
  { fn: t_fraction, base: 1, max: 5 },
  { fn: t_percent, base: 1, max: 5 },
  { fn: t_ratio, base: 1, max: 4 },
  { fn: t_circle, base: 2, max: 4 },
  { fn: t_cylinder, base: 3, max: 5 },
  { fn: t_negative, base: 1, max: 4 },
  { fn: t_word, base: 2, max: 5 },
  { fn: t_sequence, base: 1, max: 3 },
];

// 根据 wave 计算本波难度档位
function difficultyForWave(wave) {
  if (wave <= 2) return 1;
  if (wave <= 4) return 2;
  if (wave <= 6) return 3;
  if (wave <= 8) return 4;
  return 5;
}

function generate(wave) {
  const diff = difficultyForWave(wave);
  // 过滤掉难度不够的题型，保证不超纲
  const pool = TOPICS.filter(t => t.max >= Math.max(1, diff - 1) && diff >= t.base - 1);
  const usable = pool.length ? pool : TOPICS;
  const chosen = pick(usable);
  const q = chosen.fn(diff);
  q.difficulty = diff;
  return q;
}

module.exports = { generate, checkAnswer, parseNumeric, difficultyForWave };
