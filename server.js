const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const COLORS = [
  { name: 'أحمر', hex: '#ef4444', dark: '#991b1b' },
  { name: 'أزرق', hex: '#3b82f6', dark: '#1e40af' },
  { name: 'أخضر', hex: '#22c55e', dark: '#166534' },
  { name: 'أصفر', hex: '#eab308', dark: '#a16207' },
  { name: 'بنفسجي', hex: '#a855f7', dark: '#6b21a8' },
  { name: 'برتقالي', hex: '#f97316', dark: '#9a3412' },
  { name: 'سماوي', hex: '#06b6d4', dark: '#155e75' },
  { name: 'وردي', hex: '#ec4899', dark: '#9d174d' },
  { name: 'أبيض', hex: '#e2e8f0', dark: '#64748b' },
  { name: 'بني', hex: '#a16207', dark: '#573204' }
];

const TASK_IDS = ['t_wires', 't_card', 't_asteroids', 't_reactor', 't_fuel'];
const EMERGENCY_BTN = { x: 800, y: 490 };

const rooms = new Map();

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? makeRoomCode() : code;
}

function getPublicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    players: Object.values(room.players).map(p => ({
      id: p.id,
      name: p.name,
      color: p.color,
      x: p.x,
      y: p.y,
      dir: p.dir,
      moving: p.moving,
      alive: p.alive,
      isImposter: room.phase === 'ended' ? p.isImposter : false,
      tasksDone: p.tasksDone
    })),
    bodies: room.bodies,
    totalTasks: room.totalTasks,
    completedTasks: room.completedTasks,
    votes: room.votes,
    meetingTitle: room.meetingTitle,
    sabotageUntil: room.sabotageUntil
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('roomState', getPublicRoom(room));
}

function checkWin(room) {
  if (room.phase !== 'playing' && room.phase !== 'meeting') return;
  const list = Object.values(room.players);
  const aliveCrew = list.filter(p => p.alive && !p.isImposter).length;
  const aliveImp = list.filter(p => p.alive && p.isImposter).length;

  if (aliveImp === 0) {
    room.phase = 'ended';
    io.to(room.code).emit('gameEnded', {
      winner: 'crew',
      reason: 'تم طرد جميع المُتخفّين!',
      imposters: list.filter(p => p.isImposter).map(p => p.name)
    });
    broadcastRoom(room);
  } else if (room.totalTasks > 0 && room.completedTasks >= room.totalTasks) {
    room.phase = 'ended';
    io.to(room.code).emit('gameEnded', {
      winner: 'crew',
      reason: 'أنجز الطاقم جميع المهام اليدوية بنجاح!',
      imposters: list.filter(p => p.isImposter).map(p => p.name)
    });
    broadcastRoom(room);
  } else if (aliveImp >= aliveCrew) {
    room.phase = 'ended';
    io.to(room.code).emit('gameEnded', {
      winner: 'imposter',
      reason: 'سيطر المُتخفّي على المركبة الفضائية!',
      imposters: list.filter(p => p.isImposter).map(p => p.name)
    });
    broadcastRoom(room);
  }
}

function resetPositions(room) {
  const list = Object.values(room.players).filter(p => p.alive);
  list.forEach((p, i) => {
    const ang = (Math.PI * 2 * i) / Math.max(1, list.length) - Math.PI / 2;
    p.x = EMERGENCY_BTN.x + Math.cos(ang) * 110;
    p.y = EMERGENCY_BTN.y + Math.sin(ang) * 95;
  });
}

function finalizeMeeting(room) {
  if (room.phase !== 'meeting') return;
  if (room.meetingTimer) {
    clearTimeout(room.meetingTimer);
    room.meetingTimer = null;
  }

  const counts = {};
  Object.values(room.votes).forEach(targetId => {
    counts[targetId] = (counts[targetId] || 0) + 1;
  });

  let topId = 'skip';
  let topCount = 0;
  let tie = false;
  Object.entries(counts).forEach(([id, c]) => {
    if (c > topCount) {
      topId = id;
      topCount = c;
      tie = false;
    } else if (c === topCount) {
      tie = true;
    }
  });

  let result = { ejected: null, text: 'لم يتم طرد أحد (تعادل أو تخطي)', sub: 'المُتخفّي لا يزال طليقًا.' };
  if (!tie && topId !== 'skip' && topCount > 0 && room.players[topId]) {
    const victim = room.players[topId];
    victim.alive = false;
    result = {
      ejected: victim.name,
      wasImposter: victim.isImposter,
      text: `تم طرد ${victim.name} خارج المركبة`,
      sub: victim.isImposter ? `${victim.name} كان هو المُتخفّي فعلًا!` : `${victim.name} لم يكن المُتخفّي...`
    };
  }

  room.votes = {};
  room.bodies = [];
  resetPositions(room);
  room.phase = 'playing';

  io.to(room.code).emit('meetingEnded', result);
  broadcastRoom(room);
  checkWin(room);
}

io.on('connection', socket => {
  let currentRoomCode = null;

  socket.on('createRoom', ({ name, colorIdx }, cb) => {
    const code = makeRoomCode();
    const color = COLORS[colorIdx % COLORS.length] || COLORS[0];
    const room = {
      code,
      hostId: socket.id,
      phase: 'lobby',
      players: {},
      bodies: [],
      votes: {},
      totalTasks: 0,
      completedTasks: 0,
      meetingTitle: '',
      meetingTimer: null,
      sabotageUntil: 0
    };
    room.players[socket.id] = {
      id: socket.id,
      name: (name || 'لاعب').trim().slice(0, 12),
      color,
      x: EMERGENCY_BTN.x,
      y: EMERGENCY_BTN.y - 105,
      dir: 1,
      moving: false,
      alive: true,
      isImposter: false,
      tasksDone: []
    };
    rooms.set(code, room);
    currentRoomCode = code;
    socket.join(code);
    if (cb) cb({ ok: true, code, you: socket.id });
    broadcastRoom(room);
  });

  socket.on('joinRoom', ({ code, name, colorIdx }, cb) => {
    const clean = (code || '').trim().toUpperCase();
    const room = rooms.get(clean);
    if (!room) return cb && cb({ ok: false, error: 'الغرفة غير موجودة!' });
    if (room.phase !== 'lobby') return cb && cb({ ok: false, error: 'الجولة بدأت بالفعل!' });
    if (Object.keys(room.players).length >= 10) return cb && cb({ ok: false, error: 'الغرفة ممتلئة!' });

    const used = new Set(Object.values(room.players).map(p => p.color.hex));
    let color = COLORS[colorIdx % COLORS.length] || COLORS[0];
    if (used.has(color.hex)) {
      color = COLORS.find(c => !used.has(c.hex)) || color;
    }

    room.players[socket.id] = {
      id: socket.id,
      name: (name || 'لاعب').trim().slice(0, 12),
      color,
      x: EMERGENCY_BTN.x + (Math.random() * 140 - 70),
      y: EMERGENCY_BTN.y + (Math.random() * 120 - 60),
      dir: 1,
      moving: false,
      alive: true,
      isImposter: false,
      tasksDone: []
    };
    currentRoomCode = clean;
    socket.join(clean);
    if (cb) cb({ ok: true, code: clean, you: socket.id });
    broadcastRoom(room);
  });

  socket.on('startGame', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== socket.id) return;
    const list = Object.values(room.players);
    if (list.length < 3) {
      return socket.emit('errorToast', 'تحتاج 3 لاعبين حقيقيين على الأقل لبدء الجولة!');
    }

    const impCount = list.length >= 7 ? 2 : 1;
    const shuffled = [...list].sort(() => Math.random() - 0.5);
    const impIds = new Set(shuffled.slice(0, impCount).map(p => p.id));

    room.phase = 'playing';
    room.bodies = [];
    room.votes = {};
    room.completedTasks = 0;
    room.sabotageUntil = 0;
    room.totalTasks = (list.length - impCount) * TASK_IDS.length;

    list.forEach(p => {
      p.alive = true;
      p.isImposter = impIds.has(p.id);
      p.tasksDone = [];
      io.to(p.id).emit('roleAssigned', { isImposter: p.isImposter });
    });

    resetPositions(room);
    broadcastRoom(room);
  });

  socket.on('move', ({ x, y, dir, moving }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || !room.players[socket.id]) return;
    const p = room.players[socket.id];
    p.x = x;
    p.y = y;
    p.dir = dir;
    p.moving = moving;
    socket.to(room.code).emit('playerMoved', { id: socket.id, x, y, dir, moving });
  });

  socket.on('completeTask', ({ taskId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || p.isImposter || !TASK_IDS.includes(taskId)) return;
    if (!p.tasksDone.includes(taskId)) {
      p.tasksDone.push(taskId);
      room.completedTasks++;
      broadcastRoom(room);
      checkWin(room);
    }
  });

  socket.on('kill', ({ targetId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing') return;
    const killer = room.players[socket.id];
    const target = room.players[targetId];
    if (!killer || !target || !killer.alive || !killer.isImposter || !target.alive || target.isImposter) return;
    const d = Math.hypot(killer.x - target.x, killer.y - target.y);
    if (d > 110) return;

    target.alive = false;
    room.bodies.push({ id: target.id, name: target.name, color: target.color, x: target.x, y: target.y });
    io.to(target.id).emit('youDied');
    broadcastRoom(room);
    checkWin(room);
  });

  socket.on('sabotage', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing') return;
    const p = room.players[socket.id];
    if (!p || !p.alive || !p.isImposter) return;
    room.sabotageUntil = Date.now() + 12000;
    broadcastRoom(room);
  });

  socket.on('startMeeting', ({ bodyName }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'playing') return;
    const caller = room.players[socket.id];
    if (!caller || !caller.alive) return;

    room.phase = 'meeting';
    room.votes = {};
    room.sabotageUntil = 0;
    room.meetingTitle = bodyName
      ? `${caller.name} أبلغ عن جثة ${bodyName}!`
      : `اجتماع طارئ بطلب من ${caller.name}`;
    resetPositions(room);
    io.to(room.code).emit('meetingStarted', { title: room.meetingTitle, seconds: 45 });
    broadcastRoom(room);

    if (room.meetingTimer) clearTimeout(room.meetingTimer);
    room.meetingTimer = setTimeout(() => finalizeMeeting(room), 45000);
  });

  socket.on('chatMessage', ({ text }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || !room.players[socket.id]) return;
    const p = room.players[socket.id];
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) return;
    io.to(room.code).emit('chatMessage', { name: p.name, color: p.color.hex, text: clean, alive: p.alive });
  });

  socket.on('vote', ({ targetId }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.phase !== 'meeting') return;
    const voter = room.players[socket.id];
    if (!voter || !voter.alive || room.votes[socket.id]) return;
    room.votes[socket.id] = targetId;
    broadcastRoom(room);

    const aliveIds = Object.values(room.players).filter(p => p.alive).map(p => p.id);
    if (aliveIds.every(id => room.votes[id])) {
      setTimeout(() => finalizeMeeting(room), 900);
    }
  });

  socket.on('returnToLobby', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.hostId !== socket.id) return;
    room.phase = 'lobby';
    room.bodies = [];
    room.votes = {};
    room.completedTasks = 0;
    room.totalTasks = 0;
    Object.values(room.players).forEach(p => {
      p.alive = true;
      p.isImposter = false;
      p.tasksDone = [];
    });
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    if (!currentRoomCode) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    delete room.players[socket.id];
    const remaining = Object.keys(room.players);
    if (remaining.length === 0) {
      if (room.meetingTimer) clearTimeout(room.meetingTimer);
      rooms.delete(currentRoomCode);
    } else {
      if (room.hostId === socket.id) room.hostId = remaining[0];
      broadcastRoom(room);
      checkWin(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Imposter Online Server running on http://localhost:${PORT}`);
});
