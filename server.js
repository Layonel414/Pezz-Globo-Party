// Servidor de Pez Globo Party: sirve la página y maneja las salas en tiempo real.
'use strict';
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room, CATS } = require('./game');

const PORT = process.env.PORT || 3000;
const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', extensions: ['html'] }));
app.get('/salud', (req, res) => res.type('text').send('ok'));
app.get('/api/info', (req, res) => res.json({ categorias: CATS.length, respuestas: CATS.reduce((n, c) => n + c.items.length, 0) }));

const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000, maxHttpBufferSize: 4096 });

const rooms = new Map();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';   // sin I ni O para no confundir
function newCode() {
  for (let n = 0; n < 1000; n++) {
    const c = Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
    if (!rooms.has(c)) return c;
  }
  throw new Error('Sin códigos libres');
}
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

io.on('connection', socket => {
  let room = null, pid = null;
  const ack = fn => (typeof fn === 'function' ? fn : () => {});

  function enter(r, name, token, cb) {
    if (room && room !== r) room.leave(pid, true);
    const res = r.join(socket, str(name, 30), str(token, 40));
    if (res.ok) { room = r; pid = res.playerId; }
    ack(cb)(res);
  }

  socket.on('create', (d = {}, cb) => {
    const r = new Room(newCode(), io);
    rooms.set(r.code, r);
    enter(r, d.name, d.token, cb);
  });

  socket.on('join', (d = {}, cb) => {
    const r = rooms.get(str(d.code, 8).toUpperCase().trim());
    if (!r) return ack(cb)({ error: 'No encontramos esa sala. Revisa el código.' });
    enter(r, d.name, d.token, cb);
  });

  socket.on('settings', (d = {}) => room && room.setSettings(pid, d));
  socket.on('start', (d, cb) => room && ack(cb)(room.start(pid)));
  socket.on('answer', (d = {}) => room && room.answer(pid, str(d.text, 60)));
  socket.on('typing', (d = {}) => room && room.typing(pid, str(d.text, 60)));
  socket.on('vote', (d = {}) => room && room.castVote(pid, str(d.id, 20), d.yes === true));
  socket.on('skip', () => room && room.skip(pid));
  socket.on('lobby', () => room && room.backToLobby(pid));
  socket.on('leaveRoom', () => { if (room) { room.leave(pid, true); socket.leave(room.code); room = null; pid = null; } });
  socket.on('disconnect', () => { if (room) room.leave(pid, false); });
});

// Limpia salas vacías o abandonadas
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    const anyone = r.players.some(p => p.connected);
    if (!anyone && now - r.lastActive > 10 * 60 * 1000) { r.destroy(); rooms.delete(code); }
    if (anyone) r.lastActive = now;
  }
}, 60 * 1000).unref();

server.listen(PORT, () => console.log(`Pez Globo Party listo en http://localhost:${PORT}`));
module.exports = { server, rooms };
