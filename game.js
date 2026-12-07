// Lógica del juego: categorías, validación de respuestas y salas.
// El servidor es la única autoridad: la mecha, las vidas y los puntos viven aquí.
'use strict';
const crypto = require('crypto');
const DATA = require('./data/categorias.json');

const TIERS = [['Plancton', 10], ['Sardina', 20], ['Cardumen', 30], ['Rara', 60], ['Abisal', 85], ['Una en un krillón', 100]];
const METER = 200;           // puntos para ganar una vida extra
const VOTE_PTS = 30;         // puntos de una respuesta aceptada por el grupo
const MAX_PLAYERS = 12;
const SCALE = Number(process.env.FUSE_SCALE || 1);   // solo para pruebas: acelera los tiempos
const FUSE = { c: [12, 26], n: [22, 45], l: [35, 65] }; // segundos de mecha (mín, máx)
const COUNTDOWN_MS = 3500 * SCALE;
const ROUND_END_MS = 8000 * SCALE;
const DROP_MS = 30000 * SCALE;  // si quien juega se desconecta tanto tiempo, queda fuera

/* ---------- respuestas ---------- */
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/^(el|la|los|las|un|una|unos|unas) /, '');

const CATS = Object.keys(DATA).map(name => {
  const items = DATA[name].map(([s, t], i) => ({ id: i, name: s.split('|')[0], keys: s.split('|').map(norm), tier: t }));
  const map = new Map();
  items.forEach(it => it.keys.forEach(k => { if (!map.has(k)) map.set(k, it); }));
  return { name, items, map };
});

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

function lookup(cat, raw) {
  const k = norm(raw);
  if (!k) return null;
  for (const v of [k, k.replace(/es$/, ''), k.replace(/s$/, ''), k + 's', k + 'es']) if (cat.map.has(v)) return cat.map.get(v);
  const max = k.length >= 9 ? 2 : k.length >= 5 ? 1 : 0;
  if (!max) return null;
  let hit = null, bestD = max + 1, tie = false;
  for (const [key, it] of cat.map) {
    const d = lev(k, key, max);
    if (d < bestD) { bestD = d; hit = it; tie = false; }
    else if (d === bestD && hit && it !== hit) tie = true;
  }
  return bestD <= max && !tie ? hit : null;
}

/* ---------- utilidades ---------- */
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const id = () => crypto.randomBytes(6).toString('hex');
const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);

/* ---------- sala ---------- */
class Room {
  constructor(code, io) {
    this.code = code;
    this.io = io;
    this.players = [];          // {id, token, name, socketId, connected, lives, meter, pts, answers, best, spectator, dropTimer}
    this.hostId = null;
    this.settings = { lives: 3, fuse: 'n', vote: true };
    this.phase = 'lobby';       // lobby | countdown | playing | roundEnd | over
    this.deck = [];
    this.cat = null;
    this.used = new Set();
    this.said = [];
    this.holder = null;
    this.vote = null;
    this.timers = {};
    this.round = 0;
    this.phaseEndsAt = 0;
    this.roundEnd = null;
    this.winnerId = null;
    this.lastActive = Date.now();
  }

  /* --- envío --- */
  emit(evt, data) { this.io.to(this.code).emit(evt, data); }
  sendTo(p, evt, data) { if (p && p.socketId) this.io.to(p.socketId).emit(evt, data); }
  publicState() {
    return {
      code: this.code, phase: this.phase, hostId: this.hostId, settings: this.settings, round: this.round,
      category: this.cat ? this.cat.name : null, holderId: this.holder,
      msLeft: this.phaseEndsAt ? Math.max(0, this.phaseEndsAt - Date.now()) : 0,
      said: this.said.slice(-14),
      players: this.players.map(p => ({ id: p.id, name: p.name, lives: p.lives, meter: p.meter, pts: p.pts, answers: p.answers,
        best: p.best, connected: p.connected, spectator: p.spectator })),
      vote: this.vote ? { id: this.vote.id, text: this.vote.text, by: this.vote.by, yes: this.vote.yes.size, need: this.vote.need, voters: [...this.vote.yes, ...this.vote.no] } : null,
      roundEnd: this.roundEnd, winnerId: this.winnerId, meterMax: METER, tiers: TIERS
    };
  }
  sync() { this.emit('state', this.publicState()); }
  clear(name) { clearTimeout(this.timers[name]); clearInterval(this.timers[name]); delete this.timers[name]; }
  clearAll() { Object.keys(this.timers).forEach(n => this.clear(n)); }

  /* --- jugadores --- */
  find(pid) { return this.players.find(p => p.id === pid); }
  activePlayers() { return this.players.filter(p => !p.spectator && p.lives > 0); }

  join(socket, name, token) {
    this.lastActive = Date.now();
    let p = token && this.players.find(x => x.token === token);
    if (p) {                                     // reconexión
      p.socketId = socket.id; p.connected = true;
      if (name) p.name = cleanName(name) || p.name;
      clearTimeout(p.dropTimer);
    } else {
      if (this.players.length >= MAX_PLAYERS) return { error: 'La sala está llena (máximo 12).' };
      const nm = cleanName(name) || `Jugador ${this.players.length + 1}`;
      const inGame = this.phase !== 'lobby';
      p = { id: id(), token: token || id(), name: nm, socketId: socket.id, connected: true,
        lives: inGame ? 0 : this.settings.lives, meter: 0, pts: 0, answers: 0, best: null, spectator: inGame };
      this.players.push(p);
    }
    if (!this.hostId || !this.find(this.hostId)?.connected) this.hostId = p.id;
    socket.join(this.code);
    this.sync();
    return { ok: true, playerId: p.id, code: this.code };
  }

  leave(pid, hard) {
    const p = this.find(pid);
    if (!p) return;
    p.connected = false; p.socketId = null;
    if (hard || this.phase === 'lobby') {
      this.players = this.players.filter(x => x !== p);
    } else if (!p.spectator && p.lives > 0) {
      p.dropTimer = setTimeout(() => {          // no volvió a tiempo: queda fuera de la partida
        if (p.connected || this.phase === 'lobby' || this.phase === 'over') return;
        p.lives = 0; this.afterElimination(p);
      }, DROP_MS);
      if (this.holder === p.id && this.phase === 'playing') this.passTo(this.nextHolder(p.id));
    }
    if (this.hostId === pid) this.hostId = (this.players.find(x => x.connected) || {}).id || null;
    this.sync();
  }

  /* --- anfitrión --- */
  setSettings(pid, s) {
    if (pid !== this.hostId || this.phase !== 'lobby') return;
    if ([1, 2, 3, 4, 5].includes(s.lives)) this.settings.lives = s.lives;
    if (FUSE[s.fuse]) this.settings.fuse = s.fuse;
    if (typeof s.vote === 'boolean') this.settings.vote = s.vote;
    this.players.forEach(p => { p.lives = this.settings.lives; });
    this.sync();
  }

  start(pid) {
    if (pid !== this.hostId) return { error: 'Solo quien creó la sala puede empezar.' };
    if (this.phase !== 'lobby' && this.phase !== 'over') return { error: 'La partida ya empezó.' };
    const ready = this.players.filter(p => p.connected);
    if (ready.length < 2) return { error: 'Se necesitan al menos 2 jugadores conectados.' };
    this.players = ready;
    this.players.forEach(p => Object.assign(p, { lives: this.settings.lives, meter: 0, pts: 0, answers: 0, best: null, spectator: false }));
    this.deck = shuffle(CATS.map((_, i) => i));
    this.round = 0; this.winnerId = null; this.roundEnd = null;
    this.holder = this.players[crypto.randomInt(this.players.length)].id;
    this.newRound();
    return { ok: true };
  }

  backToLobby(pid) {
    if (pid !== this.hostId || this.phase !== 'over') return;
    this.clearAll();
    this.phase = 'lobby'; this.cat = null; this.holder = null; this.said = []; this.roundEnd = null; this.winnerId = null; this.phaseEndsAt = 0;
    this.players = this.players.filter(p => p.connected);
    this.players.forEach(p => Object.assign(p, { lives: this.settings.lives, meter: 0, pts: 0, answers: 0, best: null, spectator: false }));
    this.sync();
  }

  /* --- rondas --- */
  newRound() {
    this.clearAll();
    if (!this.deck.length) this.deck = shuffle(CATS.map((_, i) => i));
    this.cat = CATS[this.deck.pop()];
    this.used = new Set(); this.said = []; this.vote = null; this.roundEnd = null; this.round++;
    const h = this.find(this.holder);
    if (!h || h.lives <= 0 || !h.connected) this.holder = this.nextHolder(this.holder);
    this.phase = 'countdown'; this.phaseEndsAt = Date.now() + COUNTDOWN_MS;
    this.timers.phase = setTimeout(() => this.play(), COUNTDOWN_MS);
    this.sync();
  }

  play() {
    const [a, b] = FUSE[this.settings.fuse];
    this.fuse = (a + Math.random() * (b - a)) * 1000 * SCALE;
    this.startedAt = Date.now();
    this.phase = 'playing'; this.phaseEndsAt = 0;
    this.timers.fuse = setTimeout(() => this.explode(), this.fuse);
    // pistas del inflado: aproximadas y con ruido, para que nadie sepa el tiempo exacto
    this.timers.heat = setInterval(() => {
      const f = (Date.now() - this.startedAt) / this.fuse;
      const noisy = Math.min(1, Math.max(0, f + (Math.random() - .5) * .12));
      this.emit('heat', { f: Math.round(noisy * 100) / 100 });
    }, 500);
    this.sync();
  }

  nextHolder(fromId) {
    const n = this.players.length;
    const start = Math.max(0, this.players.findIndex(p => p.id === fromId));
    for (let k = 1; k <= n; k++) {
      const p = this.players[(start + k) % n];
      if (!p.spectator && p.lives > 0 && p.connected) return p.id;
    }
    for (let k = 1; k <= n; k++) {                 // nadie conectado: cualquiera con vida
      const p = this.players[(start + k) % n];
      if (!p.spectator && p.lives > 0) return p.id;
    }
    return fromId;
  }

  passTo(pid) { this.holder = pid; this.vote = null; this.emit('typing', { by: pid, text: '' }); }

  answer(pid, raw) {
    if (this.phase !== 'playing' || pid !== this.holder) return;
    const p = this.find(pid);
    const text = String(raw || '').slice(0, 40).trim();
    if (!text) return;
    const now = Date.now();                        // límite simple contra el spam
    p.hits = (p.hits || []).filter(t => now - t < 1000); p.hits.push(now);
    if (p.hits.length > 6) return;
    const it = lookup(this.cat, text);
    if (it) {
      if (this.used.has(it.id)) return this.sendTo(p, 'result', { ok: false, reason: 'repeat', text: it.name });
      this.used.add(it.id);
      return this.award(p, it.name, it.tier, false);
    }
    const k = norm(text);
    if (this.said.some(s => norm(s.name) === k)) return this.sendTo(p, 'result', { ok: false, reason: 'repeat', text });
    if (!this.settings.vote) return this.sendTo(p, 'result', { ok: false, reason: 'unknown', text });
    const voters = this.players.filter(x => x.connected && x.id !== pid).length;
    this.vote = { id: id(), text, by: pid, yes: new Set(), no: new Set(), need: Math.max(1, Math.ceil(voters / 2)), voters };
    this.sendTo(p, 'result', { ok: false, reason: 'vote', text });
    this.sync();
  }

  castVote(pid, voteId, yes) {
    const v = this.vote;
    if (!v || v.id !== voteId || pid === v.by || this.phase !== 'playing') return;
    if (!this.find(pid)?.connected) return;
    v.yes.delete(pid); v.no.delete(pid);
    (yes ? v.yes : v.no).add(pid);
    if (v.yes.size >= v.need) {
      this.vote = null;
      if (this.holder === v.by) return this.award(this.find(v.by), v.text, -1, true);
    } else if (v.no.size > v.voters - v.need) {
      this.vote = null;
      this.sendTo(this.find(v.by), 'result', { ok: false, reason: 'rejected', text: v.text });
    }
    this.sync();
  }

  typing(pid, text) {
    if (this.phase === 'playing' && pid === this.holder) this.emit('typing', { by: pid, text: String(text || '').slice(0, 40) });
  }

  award(p, name, tier, voted) {
    const pts = voted ? VOTE_PTS : TIERS[tier][1];
    p.pts += pts; p.answers++; p.meter += pts;
    if (!p.best || pts > p.best.pts) p.best = { name, pts, tier };
    let extra = false;
    if (p.meter >= METER) { p.meter -= METER; p.lives = Math.min(p.lives + 1, this.settings.lives + 2); extra = true; }
    this.said.push({ name, tier, voted, by: p.id, pts });
    this.emit('award', { by: p.id, name, tier, pts, voted, extra });
    this.passTo(this.nextHolder(p.id));
    this.sync();
  }

  explode() {
    if (this.phase !== 'playing') return;
    this.clear('heat'); this.clear('fuse');
    const p = this.find(this.holder);
    p.lives = Math.max(0, p.lives - 1);
    const missed = shuffle(this.cat.items.filter(it => it.tier >= 4 && !this.used.has(it.id))).slice(0, 6).map(it => ({ name: it.name, tier: it.tier }));
    this.roundEnd = { loserId: p.id, livesLeft: p.lives, missed };
    this.vote = null;
    this.emit('pop', { by: p.id });
    if (p.lives <= 0) this.holder = this.nextHolder(p.id);
    this.endOrContinue();
  }

  afterElimination(p) {
    if (this.holder === p.id && this.phase === 'playing') this.passTo(this.nextHolder(p.id));
    if (this.activePlayers().length <= 1 && this.phase !== 'over' && this.phase !== 'lobby') { this.clearAll(); this.endOrContinue(); }
    else this.sync();
  }

  endOrContinue() {
    const alive = this.activePlayers();
    if (alive.length <= 1) {
      this.phase = 'roundEnd'; this.phaseEndsAt = Date.now() + ROUND_END_MS / 2;
      this.timers.phase = setTimeout(() => this.finish(), ROUND_END_MS / 2);
    } else {
      this.phase = 'roundEnd'; this.phaseEndsAt = Date.now() + ROUND_END_MS;
      this.timers.phase = setTimeout(() => this.newRound(), ROUND_END_MS);
    }
    this.sync();
  }

  skip(pid) {
    if (pid !== this.hostId || this.phase !== 'roundEnd') return;
    this.clear('phase');
    if (this.activePlayers().length <= 1) this.finish(); else this.newRound();
  }

  finish() {
    this.clearAll();
    const alive = this.activePlayers();
    const ranked = [...this.players].filter(p => !p.spectator).sort((a, b) => b.lives - a.lives || b.pts - a.pts);
    this.winnerId = (alive[0] || ranked[0] || {}).id || null;
    this.phase = 'over'; this.phaseEndsAt = 0; this.holder = null;
    this.sync();
  }

  destroy() { this.clearAll(); this.players.forEach(p => clearTimeout(p.dropTimer)); }
}

module.exports = { Room, CATS, lookup, norm, TIERS };
