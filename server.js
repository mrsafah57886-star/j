"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const MODES = new Set(["classic", "oneShot", "juggernaut", "capture"]);

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"]
};

const GUNS = {
  rapid: { max: 20, delay: 140, damage: 12, range: 2.5, reload: 1300 },
  rail: { max: 4, delay: 1000, damage: 55, range: 2.5, reload: 1700 },
  scatter: { max: 6, delay: 650, damage: 16, range: 1.0, reload: 1500 }
};

const SPAWNS = [
  [-0.75, -0.55],
  [0.75, 0.55],
  [-0.72, 0.48],
  [0.72, -0.47],
  [0, -0.7],
  [0, 0.7],
  [-0.45, 0],
  [0.45, 0]
];

const rooms = new Map();

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  const entry = FILES[pathname];

  if (!entry) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  fs.readFile(path.join(__dirname, entry[0]), (error, data) => {
    if (error) {
      res.writeHead(500);
      res.end("Server error");
      return;
    }

    res.writeHead(200, {
      "Content-Type": entry[1],
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 2048 });

function send(ws, message) {
  if (ws.readyState !== WebSocket.OPEN) return;

  try {
    ws.send(JSON.stringify(message));
  } catch (error) {
    console.error("WebSocket send:", error);
  }
}

function broadcast(room, message) {
  for (const player of room.players.values()) {
    send(player.ws, message);
  }
}

function coordinate(value) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -1 &&
    value <= 1
    ? value
    : null;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function newCode() {
  let code;

  do {
    code = String(crypto.randomInt(0, 10000)).padStart(4, "0");
  } while (rooms.has(code));

  return code;
}

function newPlayer(ws, index, mode) {
  const [x, y] = SPAWNS[index % SPAWNS.length];

  return {
    ws,
    id: crypto.randomUUID(),
    x,
    y,
    aim: { x: 0, y: 0 },
    hp: mode === "oneShot" ? 1 : 100,
    alive: true,
    respawnAt: 0,
    score: 0,
    kills: 0,
    shots: 0,
    hits: 0,
    shieldUntil: 0,
    shieldReady: 0,
    empUntil: 0,
    empReady: 0,
    ammo: { rapid: 20, rail: 4, scatter: 6 },
    reloadAt: { rapid: 0, rail: 0, scatter: 0 },
    lastShot: { rapid: 0, rail: 0, scatter: 0 },
    holding: false,
    holdUntil: 0
  };
}

function snapshot(room) {
  const now = Date.now();

  return {
    type: "state",
    code: room.code,
    mode: room.mode,
    started: room.started,
    ended: room.ended,
    endsAt: room.endsAt,
    jugId: room.jugId,
    capture: room.capture,
    players: [...room.players.values()].map(player => ({
      id: player.id,
      x: player.x,
      y: player.y,
      hp: player.hp,
      alive: player.alive,
      score: player.score,
      kills: player.kills,
      shots: player.shots,
      hits: player.hits,
      shield: player.shieldUntil > now,
      shieldReady: player.shieldReady,
      empUntil: player.empUntil,
      empReady: player.empReady,
      ammo: player.ammo,
      reloadAt: player.reloadAt
    }))
  };
}

function startIfReady(room) {
  if (room.started || room.ended || room.players.size < 2) return;

  room.started = true;
  room.endsAt = Date.now() + 90000;
  broadcast(room, { type: "notice", text: "بدأت الجولة!" });
}

function endRound(room, reason) {
  if (room.ended) return;

  room.ended = true;
  room.started = false;

  for (const player of room.players.values()) {
    player.holding = false;
  }

  broadcast(room, {
    type: "end",
    reason,
    players: snapshot(room).players
  });
}

function checkElimination(room) {
  if (!room.started || room.mode !== "oneShot") return;

  const survivors = [...room.players.values()].filter(player => player.alive);

  if (survivors.length <= 1) {
    endRound(
      room,
      survivors.length
        ? `فاز اللاعب ${survivors[0].id.slice(0, 5)}`
        : "لا يوجد ناجٍ"
    );
  }
}

function resetRoom(room) {
  if (!room.ended) return;

  room.ended = false;
  room.started = false;
  room.endsAt = 0;
  room.capture = { owner: null, progress: 0 };

  let index = 0;

  for (const player of room.players.values()) {
    const replacement = newPlayer(player.ws, index++, room.mode);
    Object.assign(player, replacement, { id: player.id });
  }

  room.jugId = room.mode === "juggernaut"
    ? room.players.values().next().value?.id || null
    : null;

  if (room.jugId) {
    room.players.get(room.jugId).hp = 200;
  }

  startIfReady(room);
  broadcast(room, { type: "notice", text: "جولة جديدة" });
}

function leaveRoom(ws) {
  const room = ws.room;
  if (!room) return;

  ws.room = null;
  room.players.delete(ws.playerId);

  if (room.players.size === 0) {
    clearInterval(room.interval);
    rooms.delete(room.code);
    return;
  }

  if (room.jugId === ws.playerId) {
    const next = room.players.values().next().value;
    room.jugId = next.id;
    next.hp = 200;
  }

  if (room.capture.owner === ws.playerId) {
    room.capture = { owner: null, progress: 0 };
  }

  if (room.started && room.mode === "oneShot") {
    checkElimination(room);
  }

  broadcast(room, { type: "notice", text: "غادر لاعب الغرفة" });
}

function tick(room) {
  const now = Date.now();

  for (const player of room.players.values()) {
    for (const gun of Object.keys(GUNS)) {
      if (player.reloadAt[gun] && now >= player.reloadAt[gun]) {
        player.ammo[gun] = GUNS[gun].max;
        player.reloadAt[gun] = 0;
      }
    }

    if (
      room.started &&
      room.mode !== "oneShot" &&
      !player.alive &&
      player.respawnAt &&
      now >= player.respawnAt
    ) {
      player.alive = true;
      player.hp = player.id === room.jugId ? 200 : 100;
      player.respawnAt = 0;
      player.empUntil = 0;
      send(player.ws, { type: "notice", text: "عدت إلى الساحة!" });
    }
  }

  if (room.started && room.mode === "capture") {
    const owner = room.players.get(room.capture.owner);

    const valid = owner &&
      owner.alive &&
      owner.holding &&
      owner.holdUntil > now &&
      owner.empUntil <= now &&
      distance(owner.aim, { x: 0, y: 0 }) <= 0.15;

    if (valid) {
      room.capture.progress = Math.min(5000, room.capture.progress + 100);

      if (room.capture.progress >= 5000) {
        owner.score += 100;
        endRound(room, `سيطر اللاعب ${owner.id.slice(0, 5)} على القاعدة`);
      }
    } else if (room.capture.owner) {
      room.capture = { owner: null, progress: 0 };
    }
  }

  if (room.started && now >= room.endsAt) {
    endRound(room, "انتهى الوقت");
  }

  broadcast(room, snapshot(room));
}

function joinRoom(ws, room) {
  if (ws.room) {
    send(ws, { type: "error", text: "أنت داخل غرفة بالفعل" });
    return;
  }

  if (room.players.size >= SPAWNS.length || room.ended) {
    send(ws, { type: "error", text: "الغرفة ممتلئة أو انتهت الجولة" });
    return;
  }

  const player = newPlayer(ws, room.players.size, room.mode);

  room.players.set(player.id, player);
  ws.room = room;
  ws.playerId = player.id;

  if (room.mode === "juggernaut" && !room.jugId) {
    room.jugId = player.id;
    player.hp = 200;
  }

  send(ws, {
    type: "welcome",
    id: player.id,
    code: room.code,
    mode: room.mode
  });

  startIfReady(room);
  broadcast(room, {
    type: "notice",
    text: `اللاعبون: ${room.players.size}`
  });
}

function createRoom(ws, mode) {
  const code = newCode();

  const room = {
    code,
    mode,
    players: new Map(),
    started: false,
    ended: false,
    endsAt: 0,
    jugId: null,
    capture: { owner: null, progress: 0 },
    interval: null
  };

  rooms.set(code, room);
  room.interval = setInterval(() => tick(room), 100);
  joinRoom(ws, room);
}

function reload(player, gun, now) {
  const spec = GUNS[gun];

  if (
    !spec ||
    !player.alive ||
    player.ammo[gun] === spec.max ||
    player.reloadAt[gun]
  ) {
    return;
  }

  player.reloadAt[gun] = now + spec.reload;
  send(player.ws, { type: "notice", text: "جاري إعادة التعبئة" });
}

function shoot(room, player, gun, aim, now) {
  const spec = GUNS[gun];

  if (
    !spec ||
    !room.started ||
    room.ended ||
    !player.alive ||
    player.empUntil > now ||
    player.reloadAt[gun] ||
    now - player.lastShot[gun] < spec.delay
  ) {
    return;
  }

  if (player.ammo[gun] <= 0) {
    reload(player, gun, now);
    return;
  }

  player.lastShot[gun] = now;
  player.ammo[gun]--;
  player.shots++;
  player.aim = aim;

  broadcast(room, {
    type: "shot",
    id: player.id,
    x: aim.x,
    y: aim.y,
    gun
  });

  broadcast(room, {
    type: "pulse",
    x: player.x,
    y: player.y
  });

  let anyHit = false;

  for (const target of room.players.values()) {
    if (target.id === player.id || !target.alive) continue;
    if (distance(player, target) > spec.range) continue;

    const offsets = gun === "scatter" ? [-0.09, 0, 0.09] : [0];
    const radius = gun === "rail" ? 0.19 : 0.13;

    const pellets = offsets.filter(offset =>
      distance({ x: aim.x + offset, y: aim.y }, target) <= radius
    ).length;

    if (!pellets) continue;

    anyHit = true;

    if (target.shieldUntil > now) {
      send(target.ws, {
        type: "notice",
        text: "الدرع صدّ الإصابة"
      });
      continue;
    }

    const damage = room.mode === "oneShot"
      ? 1
      : spec.damage * pellets;

    target.hp = Math.max(0, target.hp - damage);

    send(target.ws, {
      type: "damage",
      amount: damage,
      from: player.id
    });

    if (target.hp === 0) {
      target.alive = false;
      target.respawnAt = now + 2200;
      player.kills++;
      player.score += target.id === room.jugId ? 50 : 25;

      broadcast(room, {
        type: "notice",
        text: "إقصاء!"
      });

      if (room.mode === "juggernaut" && target.id === room.jugId) {
        room.jugId = player.id;
        player.hp = 200;

        broadcast(room, {
          type: "notice",
          text: "انتقل لقب Juggernaut!"
        });
      }
    }
  }

  if (anyHit) {
    player.hits++;
    player.score += 10;
    send(player.ws, { type: "hitConfirm" });
  }

  if (room.mode === "oneShot") {
    checkElimination(room);
  }

  if (player.ammo[gun] === 0) {
    reload(player, gun, now);
  }
}

function handle(ws, message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return;
  }

  if (message.type === "create") {
    if (!MODES.has(message.mode)) {
      send(ws, { type: "error", text: "طور غير معروف" });
      return;
    }

    if (!ws.room) createRoom(ws, message.mode);
    return;
  }

  if (message.type === "join") {
    const code = typeof message.code === "string"
      ? message.code
      : "";

    if (!/^\d{4}$/.test(code) || !rooms.has(code)) {
      send(ws, {
        type: "error",
        text: "رمز الغرفة غير صحيح"
      });
      return;
    }

    joinRoom(ws, rooms.get(code));
    return;
  }

  const room = ws.room;
  const player = room?.players.get(ws.playerId);

  if (!room || !player) return;

  const now = Date.now();
  const x = coordinate(message.x);
  const y = coordinate(message.y);

  switch (message.type) {
    case "aim":
      if (x !== null && y !== null) {
        player.aim = { x, y };
      }
      break;

    case "fire":
      if (x !== null && y !== null) {
        shoot(room, player, message.gun, { x, y }, now);
      }
      break;

    case "reload":
      if (typeof message.gun === "string") {
        reload(player, message.gun, now);
      }
      break;

    case "shield":
      if (
        room.started &&
        player.alive &&
        player.shieldReady <= now
      ) {
        player.shieldUntil = now + 3000;
        player.shieldReady = now + 12000;

        send(player.ws, {
          type: "notice",
          text: "الدرع مفعل: 3 ثوانٍ"
        });
      }
      break;

    case "emp":
      if (
        room.started &&
        player.alive &&
        player.empReady <= now
      ) {
        player.empReady = now + 15000;

        for (const other of room.players.values()) {
          if (other.id !== player.id && other.alive) {
            other.empUntil = Math.max(other.empUntil, now + 2000);
            send(other.ws, { type: "empHit" });
          }
        }

        broadcast(room, {
          type: "pulse",
          x: player.x,
          y: player.y
        });
      }
      break;

    case "hold":
      if (
        room.mode !== "capture" ||
        !room.started ||
        !player.alive
      ) {
        break;
      }

      player.holding = message.active === true;
      player.holdUntil = player.holding ? now + 350 : 0;

      if (x !== null && y !== null) {
        player.aim = { x, y };
      }

      if (
        player.holding &&
        distance(player.aim, { x: 0, y: 0 }) <= 0.15 &&
        room.capture.owner !== player.id
      ) {
        room.capture = {
          owner: player.id,
          progress: 0
        };
      }

      if (
        !player.holding &&
        room.capture.owner === player.id
      ) {
        room.capture = {
          owner: null,
          progress: 0
        };
      }
      break;

    case "restart":
      resetRoom(room);
      break;

    default:
      break;
  }
}

wss.on("connection", ws => {
  ws.on("message", raw => {
    try {
      handle(ws, JSON.parse(raw.toString()));
    } catch (error) {
      console.error("WebSocket message:", error);
      send(ws, {
        type: "error",
        text: "رسالة غير صالحة"
      });
    }
  });

  ws.on("close", () => leaveRoom(ws));

  ws.on("error", error => {
    console.error("WebSocket client:", error.message);
  });
});

server.on("error", error => {
  console.error("HTTP server:", error);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NEON TAG: http://localhost:${PORT}`);
});
