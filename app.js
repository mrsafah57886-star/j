"use strict";

(() => {
  const $ = id => document.getElementById(id);

  const el = {
    camera: $("camera"),
    fallback: $("fallback"),
    canvas: $("arena"),
    radar: $("radar"),
    drag: $("dragArea"),
    crosshair: $("crosshair"),
    flash: $("damageFlash"),
    menu: $("menu"),
    result: $("result"),
    top: $("topHud"),
    bottom: $("bottomHud"),
    utility: $("utility"),
    notice: $("notice"),
    callout: $("callout"),
    room: $("roomLabel"),
    mode: $("modeLabel"),
    timer: $("timerLabel"),
    hp: $("healthText"),
    hpFill: $("healthFill"),
    shieldText: $("shieldText"),
    shieldFill: $("shieldFill"),
    score: $("scoreText"),
    hits: $("hitsText"),
    status: $("statusText"),
    ammo: $("ammoText"),
    shieldBtn: $("shieldBtn"),
    empBtn: $("empBtn"),
    fire: $("fireBtn"),
    reload: $("reloadBtn"),
    night: $("nightBtn"),
    gyro: $("gyroBtn"),
    center: $("centerBtn"),
    sensitivity: $("sensitivity"),
    select: $("modeSelect"),
    code: $("roomInput"),
    menuMessage: $("menuMessage")
  };

  const ctx = el.canvas.getContext("2d");
  const radarCtx = el.radar.getContext("2d");

  if (!ctx || !radarCtx) {
    el.menuMessage.textContent = "هذا المتصفح لا يدعم Canvas.";
    return;
  }

  const GUNS = {
    rapid: {
      max: 20,
      delay: 140,
      damage: 12,
      reload: 1300
    },
    rail: {
      max: 4,
      delay: 1000,
      damage: 55,
      reload: 1700
    },
    scatter: {
      max: 6,
      delay: 650,
      damage: 16,
      reload: 1500
    }
  };

  const MODE_NAMES = {
    classic: "Classic",
    oneShot: "One-Shot",
    juggernaut: "Juggernaut",
    capture: "Base Capture"
  };

  const state = {
    stage: "menu",
    mode: "classic",
    code: null,
    id: null,
    ws: null,
    players: [],
    serverState: null,

    weapon: "rapid",
    ammo: { rapid: 20, rail: 4, scatter: 6 },
    reloadAt: { rapid: 0, rail: 0, scatter: 0 },
    lastShot: 0,
    shots: 0,
    hits: 0,
    score: 0,

    hp: 100,
    shieldUntil: 0,
    shieldReady: 0,
    empUntil: 0,
    empReady: 0,
    jug: false,

    endsAt: 0,
    started: false,
    finished: false,

    aim: { x: 0, y: 0 },
    smooth: { x: 0, y: 0 },
    drag: { x: 0, y: 0 },
    pointer: null,
    firing: false,

    gyro: {
      active: false,
      listening: false,
      base: null,
      alpha: 0,
      beta: 0,
      gamma: 0
    },

    lastAimSent: 0,
    lastHeartbeat: 0,
    capture: 0,
    bots: [],
    effects: [],
    pulseAt: 0,
    stream: null,
    audio: null,
    lastFrame: 0,
    toastTimer: 0
  };

  const size = {
    w: innerWidth,
    h: innerHeight,
    dpr: 1
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function formatTime(milliseconds) {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));

    return (
      `${String(Math.floor(seconds / 60)).padStart(2, "0")}:` +
      String(seconds % 60).padStart(2, "0")
    );
  }

  function showNotice(text, duration = 2800) {
    el.notice.textContent = text;
    el.notice.classList.remove("hidden");

    clearTimeout(state.toastTimer);

    state.toastTimer = setTimeout(() => {
      el.notice.classList.add("hidden");
    }, duration);
  }

  function badge(text) {
    el.callout.textContent = text;
    el.callout.classList.remove("hidden");

    clearTimeout(badge.timer);

    badge.timer = setTimeout(() => {
      el.callout.classList.add("hidden");
    }, 950);
  }

  function initAudio() {
    try {
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;

      if (AudioContextClass && !state.audio) {
        state.audio = new AudioContextClass();
      }

      if (state.audio?.state === "suspended") {
        void state.audio.resume().catch(() => {});
      }
    } catch (_) {
      showNotice("الصوت غير متاح، ويمكنك متابعة اللعب.");
    }
  }

  function sound(kind) {
    try {
      const audio = state.audio;
      if (!audio) return;

      if (audio.state === "suspended") {
        void audio.resume().catch(() => {});
      }

      const frequencies = {
        rapid: [900, 190],
        rail: [180, 1100],
        scatter: [410, 85],
        hit: [1200, 620],
        reload: [320, 690],
        emp: [95, 35],
        heartbeat: [70, 48]
      };

      const pair = frequencies[kind] || frequencies.rapid;
      const length =
        kind === "emp" ? .45 :
        kind === "heartbeat" ? .18 :
        .12;

      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      const time = audio.currentTime;

      oscillator.type = kind === "heartbeat"
        ? "sine"
        : "sawtooth";

      oscillator.frequency.setValueAtTime(pair[0], time);
      oscillator.frequency.exponentialRampToValueAtTime(
        pair[1],
        time + length
      );

      gain.gain.setValueAtTime(.0001, time);
      gain.gain.exponentialRampToValueAtTime(.07, time + .008);
      gain.gain.exponentialRampToValueAtTime(
        .0001,
        time + length
      );

      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(time);
      oscillator.stop(time + length + .01);
    } catch (_) {
      // تعطّل الصوت لا يوقف اللعب.
    }
  }

  function vibrate(milliseconds) {
    try {
      navigator.vibrate?.(milliseconds);
    } catch (_) {
      // الاهتزاز اختياري.
    }
  }

  async function startCamera() {
    stopCamera();

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("الكاميرا غير متاحة في هذا السياق");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });

      if (state.stage === "menu") {
        stream.getTracks().forEach(track => track.stop());
        return;
      }

      state.stream = stream;
      el.camera.srcObject = stream;

      await el.camera.play();

      el.camera.style.display = "block";
      el.fallback.style.display = "none";
    } catch (error) {
      stopCamera();

      showNotice(
        `وضع المحاكاة: ${error.message || "الكاميرا غير متاحة"}`,
        4800
      );
    }
  }

  function stopCamera() {
    state.stream?.getTracks().forEach(track => track.stop());

    state.stream = null;
    el.camera.srcObject = null;
    el.camera.style.display = "none";
    el.fallback.style.display = "block";
  }

  function onOrientation(event) {
    if (
      !Number.isFinite(event.alpha) ||
      !Number.isFinite(event.beta)
    ) {
      return;
    }

    const gyro = state.gyro;

    gyro.alpha = event.alpha;
    gyro.beta = event.beta;
    gyro.gamma = Number.isFinite(event.gamma) ? event.gamma : 0;

    if (!gyro.base) {
      gyro.base = {
        alpha: gyro.alpha,
        beta: gyro.beta,
        gamma: gyro.gamma
      };
    }

    gyro.active = true;
    el.gyro.textContent = "جيروسكوب: مفعل";
  }

  function attachOrientation() {
    try {
      if (!("DeviceOrientationEvent" in window)) {
        showNotice("لا يوجد جيروسكوب؛ استخدم السحب للتصويب.");
        return;
      }

      if (state.gyro.listening) return;

      window.addEventListener(
        "deviceorientation",
        onOrientation,
        true
      );

      state.gyro.listening = true;
    } catch (error) {
      showNotice(`تعذّر تشغيل الجيروسكوب: ${error.message}`);
    }
  }

  async function requestGyro() {
    try {
      if (!("DeviceOrientationEvent" in window)) {
        throw new Error("غير متوفر على هذا الجهاز");
      }

      const request =
        window.DeviceOrientationEvent.requestPermission;

      if (typeof request === "function") {
        const permission = await request.call(
          window.DeviceOrientationEvent
        );

        if (permission !== "granted") {
          throw new Error("تم رفض الإذن");
        }
      }

      attachOrientation();

      showNotice(
        "حرّك الهاتف. يمكنك السحب أيضًا لتعديل التصويب."
      );
    } catch (error) {
      state.gyro.active = false;
      showNotice(
        `السحب مفعّل بدلًا من الجيروسكوب: ${error.message}`
      );
    }
  }

  function angleDelta(current, origin) {
    return ((current - origin + 540) % 360) - 180;
  }

  function updateAim() {
    const gyro = state.gyro;
    const sensitivity = Number(el.sensitivity.value) || 1;

    const angle =
      screen.orientation?.angle ??
      window.orientation ??
      0;

    const rawX = gyro.active && gyro.base
      ? angleDelta(gyro.alpha, gyro.base.alpha) / 45
      : 0;

    const rawY = gyro.active && gyro.base
      ? (gyro.beta - gyro.base.beta) / 35
      : 0;

    const tiltX = gyro.active && gyro.base
      ? (gyro.gamma - gyro.base.gamma) / 55
      : 0;

    const isLandscape = Math.abs(angle) === 90;
    const gyroX = isLandscape ? rawY : rawX + tiltX * 0.35;
    const gyroY = isLandscape ? -rawX : rawY;

    state.aim.x = clamp(
      (gyroX + state.drag.x) * sensitivity,
      -1,
      1
    );

    state.aim.y = clamp(
      (gyroY + state.drag.y) * sensitivity,
      -1,
      1
    );

    state.smooth.x +=
      (state.aim.x - state.smooth.x) * .18;

    state.smooth.y +=
      (state.aim.y - state.smooth.y) * .18;

    el.crosshair.style.left =
      `${50 + state.smooth.x * 40}%`;

    el.crosshair.style.top =
      `${50 + state.smooth.y * 38}%`;
  }

  function closeSocket() {
    const ws = state.ws;
    state.ws = null;

    try {
      ws?.close();
    } catch (_) {
      // الاتصال مغلق بالفعل.
    }
  }

  function resetGame(mode, stage) {
    state.stage = stage;
    state.mode = mode;
    state.code = null;
    state.id = null;
    state.players = [];
    state.serverState = null;

    state.weapon = "rapid";
    state.ammo = { rapid: 20, rail: 4, scatter: 6 };
    state.reloadAt = { rapid: 0, rail: 0, scatter: 0 };
    state.lastShot = 0;
    state.shots = 0;
    state.hits = 0;
    state.score = 0;

    state.hp = mode === "oneShot" ? 1 : 100;
    state.shieldUntil = 0;
    state.shieldReady = 0;
    state.empUntil = 0;
    state.empReady = 0;
    state.jug = false;

    state.endsAt = Date.now() + 90000;
    state.started = stage === "solo";
    state.finished = false;
    state.capture = 0;
    state.firing = false;

    state.drag = { x: 0, y: 0 };
    state.smooth = { x: 0, y: 0 };
    state.aim = { x: 0, y: 0 };
    state.gyro.base = null;

    state.effects = [];
    state.bots = [];

    el.menu.classList.add("hidden");
    el.result.classList.add("hidden");
    el.top.classList.remove("hidden");
    el.bottom.classList.remove("hidden");
    el.utility.classList.remove("hidden");

    el.mode.textContent = MODE_NAMES[mode];
    el.room.textContent =
      stage === "solo" ? "تدريب فردي" : "جارٍ الاتصال…";

    document.querySelectorAll(".weapon").forEach(button => {
      button.classList.toggle(
        "selected",
        button.dataset.weapon === "rapid"
      );
    });

    initAudio();
    void startCamera();

    if (!state.gyro.active) {
      attachOrientation();
    }
  }

  function makeBots() {
    state.bots = [
      {
        id: "drone-1",
        x: -.62,
        y: -.29,
        hp: 100,
        alive: true,
        until: 0,
        phase: 0
      },
      {
        id: "drone-2",
        x: .55,
        y: .25,
        hp: 100,
        alive: true,
        until: 0,
        phase: 2
      },
      {
        id: "drone-3",
        x: .05,
        y: -.57,
        hp: 100,
        alive: true,
        until: 0,
        phase: 4
      }
    ];

    if (state.mode === "juggernaut") {
      state.bots[0].hp = 200;
    }
  }

  function startSolo() {
    closeSocket();
    resetGame(el.select.value, "solo");
    makeBots();

    showNotice(
      "اسحب للتصويب، واضغط إطلاق. التدريب يعمل دون خادم."
    );
  }

  function send(message) {
    try {
      if (state.ws?.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify(message));
        return true;
      }
    } catch (error) {
      showNotice(`تعذّر الإرسال: ${error.message}`);
    }

    return false;
  }

  function connect(kind) {
    const code = el.code.value.trim();

    if (kind === "join" && !/^\d{4}$/.test(code)) {
      el.menuMessage.textContent =
        "اكتب رمز غرفة مكونًا من 4 أرقام.";
      return;
    }

    closeSocket();
    resetGame(el.select.value, "multi");

    let ws;

    try {
      const protocol =
        location.protocol === "https:" ? "wss:" : "ws:";

      ws = new WebSocket(
        `${protocol}//${location.host}`
      );

      state.ws = ws;
    } catch (error) {
      home();
      el.menuMessage.textContent =
        `تعذّر إنشاء الاتصال: ${error.message}`;
      return;
    }

    ws.addEventListener("open", () => {
      if (state.ws !== ws) return;

      send(
        kind === "create"
          ? { type: "create", mode: state.mode }
          : { type: "join", code }
      );
    });

    ws.addEventListener("message", event => {
      if (state.ws !== ws) return;

      try {
        handleMessage(JSON.parse(event.data));
      } catch (error) {
        showNotice(
          `رسالة غير صالحة من الخادم: ${error.message}`
        );
      }
    });

    ws.addEventListener("error", () => {
      if (state.ws === ws) {
        showNotice("فشل اتصال WebSocket.");
      }
    });

    ws.addEventListener("close", () => {
      if (state.ws !== ws) return;

      state.ws = null;

      if (state.stage === "multi" && !state.finished) {
        home();
        el.menuMessage.textContent =
          "انقطع اتصال الخادم. يمكنك تجربة التدريب الفردي.";
      }
    });
  }

  function handleMessage(message) {
    if (!message || typeof message !== "object") return;

    const now = Date.now();

    switch (message.type) {
      case "welcome":
        state.id = message.id;
        state.code = message.code;
        state.mode = message.mode;
        el.mode.textContent = MODE_NAMES[message.mode];
        el.room.textContent = `الغرفة ${message.code}`;

        showNotice(
          `رمز الغرفة: ${message.code} — شاركه مع صديقك.`
        );
        break;

      case "state": {
        state.serverState = message;
        state.players = Array.isArray(message.players)
          ? message.players
          : [];

        state.started = !!message.started;
        state.endsAt = message.endsAt || 0;

        const me = state.players.find(
          player => player.id === state.id
        );

        if (me) {
          state.hp = me.hp;
          state.score = me.score;
          state.shots = me.shots;
          state.hits = me.hits;
          state.ammo = me.ammo;
          state.reloadAt = me.reloadAt;
          if (me.shield) {
            state.shieldUntil = Math.max(state.shieldUntil, now + 450);
          } else if (state.shieldUntil <= now) {
            state.shieldUntil = 0;
          }
          state.shieldReady = me.shieldReady;
          state.empUntil = me.empUntil;
          state.empReady = me.empReady;
          state.jug = message.jugId === state.id;
        }

        state.capture =
          message.capture?.owner === state.id
            ? message.capture.progress
            : 0;
        break;
      }

      case "notice":
        showNotice(String(message.text || ""));
        break;

      case "error":
        showNotice(
          String(message.text || "حدث خطأ")
        );

        if (!state.id) {
          home();
          el.menuMessage.textContent =
            String(message.text || "فشل الانضمام");
        }
        break;

      case "shot":
        state.effects.push({
          x: message.x,
          y: message.y,
          gun: message.gun,
          time: performance.now()
        });

        state.pulseAt = performance.now();
        break;

      case "pulse":
        state.pulseAt = performance.now();
        break;

      case "hitConfirm":
        badge("إصابة مؤكدة +10");
        sound("hit");
        break;

      case "damage":
        damageEffect();
        break;

      case "empHit":
        state.empUntil = now + 2000;
        badge("EMP: السلاح معطل");
        sound("emp");
        break;

      case "end":
        finish(message.reason || "انتهت الجولة");
        break;

      default:
        break;
    }
  }

  function damageEffect() {
    el.flash.classList.remove("flash");
    void el.flash.offsetWidth;
    el.flash.classList.add("flash");
    vibrate(85);
  }

  function reload() {
    if (state.stage === "menu" || state.finished) return;

    const gun = state.weapon;
    const now = Date.now();

    if (
      state.reloadAt[gun] > now ||
      state.ammo[gun] >= GUNS[gun].max
    ) {
      return;
    }

    if (state.stage === "multi") {
      send({ type: "reload", gun });
    } else {
      state.reloadAt[gun] =
        now + GUNS[gun].reload;
    }

    sound("reload");
  }

  function fire() {
    if (
      !state.started ||
      state.finished ||
      state.hp <= 0
    ) {
      return;
    }

    const now = Date.now();
    const gun = state.weapon;
    const spec = GUNS[gun];

    if (
      state.empUntil > now ||
      state.reloadAt[gun] > now ||
      now - state.lastShot < spec.delay
    ) {
      return;
    }

    if (state.ammo[gun] <= 0) {
      reload();
      return;
    }

    state.lastShot = now;

    sound(gun);
    vibrate(gun === "rail" ? 65 : 20);

    if (state.stage === "multi") {
      send({
        type: "fire",
        gun,
        x: state.smooth.x,
        y: state.smooth.y
      });
      return;
    }

    state.ammo[gun]--;
    state.shots++;

    state.effects.push({
      x: state.smooth.x,
      y: state.smooth.y,
      gun,
      time: performance.now()
    });

    state.pulseAt = performance.now();

    let hit = false;

    for (const bot of state.bots) {
      if (!bot.alive) continue;

      const offsets =
        gun === "scatter" ? [-.09, 0, .09] : [0];

      const pellets = offsets.filter(offset =>
        Math.hypot(
          bot.x - state.smooth.x - offset,
          bot.y - state.smooth.y
        ) < (gun === "rail" ? .18 : .12)
      ).length;

      if (!pellets) continue;

      hit = true;

      bot.hp -= state.mode === "oneShot"
        ? 999
        : spec.damage * pellets;

      if (bot.hp <= 0) {
        bot.alive = false;
        bot.until = now + 2300;

        const wasJug =
          state.mode === "juggernaut" &&
          bot.id === "drone-1" &&
          !state.jug;

        state.score += wasJug ? 50 : 25;

        if (wasJug) {
          state.jug = true;
          state.hp = 200;
          badge("أنت Juggernaut!");
        } else {
          badge("إقصاء +25");
        }
      }
    }

    if (hit) {
      state.hits++;
      state.score += 10;
      sound("hit");
    }

    if (
      state.mode === "oneShot" &&
      state.bots.every(bot => !bot.alive)
    ) {
      finish("قضيت على جميع الدرونات!");
    }

    if (state.ammo[gun] === 0) {
      reload();
    }
  }

  function useShield() {
    const now = Date.now();

    if (
      !state.started ||
      state.hp <= 0 ||
      state.shieldReady > now ||
      state.finished
    ) {
      return;
    }

    if (state.stage === "multi") {
      send({ type: "shield" });
    } else {
      state.shieldUntil = now + 3000;
      state.shieldReady = now + 12000;
    }

    badge("درع الطاقة");
  }

  function useEmp() {
    const now = Date.now();

    if (
      !state.started ||
      state.hp <= 0 ||
      state.empReady > now ||
      state.finished
    ) {
      return;
    }

    if (state.stage === "multi") {
      send({ type: "emp" });
    } else {
      state.empReady = now + 15000;

      for (const bot of state.bots) {
        bot.jammedUntil = now + 2000;
      }
    }

    sound("emp");
    state.pulseAt = performance.now();
    badge("EMP GLITCH");
  }

  function setFiring(active) {
    state.firing = active;

    if (
      state.stage === "multi" &&
      state.mode === "capture"
    ) {
      send({
        type: "hold",
        active,
        x: state.smooth.x,
        y: state.smooth.y
      });
    }

    if (active) {
      fire();
    }
  }

  function tickSolo(delta, now) {
    for (const gun of Object.keys(GUNS)) {
      if (
        state.reloadAt[gun] &&
        now >= state.reloadAt[gun]
      ) {
        state.ammo[gun] = GUNS[gun].max;
        state.reloadAt[gun] = 0;
        badge("الذخيرة جاهزة");
      }
    }

    if (state.finished) return;

    if (now >= state.endsAt) {
      finish("انتهى الوقت");
      return;
    }

    const time = now / 1000;

    for (const bot of state.bots) {
      if (!bot.alive) {
        if (
          state.mode !== "oneShot" &&
          now >= bot.until
        ) {
          bot.alive = true;
          bot.hp = 100;
        }

        continue;
      }

      bot.x =
        Math.sin(time * .75 + bot.phase) * .69;

      bot.y =
        Math.cos(time * .62 + bot.phase) * .52;

      if (
        now >= (bot.nextAttack || 0) &&
        now >= (bot.jammedUntil || 0)
      ) {
        bot.nextAttack =
          now + 2000 + Math.random() * 1000;

        if (
          Math.random() < .65 &&
          state.shieldUntil < now
        ) {
          state.hp = Math.max(
            0,
            state.hp -
              (state.mode === "oneShot" ? 1 : 9)
          );

          damageEffect();

          if (state.hp === 0) {
            finish("تم إقصاؤك");
            return;
          }
        }
      }
    }

    if (state.mode === "capture") {
      const aimed =
        distance(
          state.smooth,
          { x: 0, y: 0 }
        ) < .15;

      state.capture =
        state.firing && aimed
          ? Math.min(5000, state.capture + delta)
          : 0;

      if (state.capture >= 5000) {
        state.score += 100;
        finish("سيطرت على القاعدة!");
      }
    }
  }

  function finish(reason) {
    if (state.finished) return;

    state.finished = true;
    state.started = false;
    setFiring(false);

    $("resultReason").textContent = reason;
    $("finalScore").textContent =
      String(state.score);
    $("finalHits").textContent =
      String(state.hits);

    $("finalAccuracy").textContent =
      `${
        state.shots
          ? Math.round(
              state.hits * 100 / state.shots
            )
          : 0
      }%`;

    el.result.classList.remove("hidden");
    el.bottom.classList.add("hidden");
    el.utility.classList.add("hidden");
  }

  function home() {
    setFiring(false);
    closeSocket();
    stopCamera();

    state.stage = "menu";
    state.started = false;
    state.finished = false;

    el.menu.classList.remove("hidden");
    el.result.classList.add("hidden");
    el.top.classList.add("hidden");
    el.bottom.classList.add("hidden");
    el.utility.classList.add("hidden");
  }

  function resize() {
    size.w = innerWidth;
    size.h = innerHeight;
    size.dpr = Math.min(devicePixelRatio || 1, 2);

    el.canvas.width =
      Math.round(size.w * size.dpr);

    el.canvas.height =
      Math.round(size.h * size.dpr);

    ctx.setTransform(
      size.dpr,
      0,
      0,
      size.dpr,
      0,
      0
    );
  }

  function point(x, y) {
    return {
      x: size.w * (.5 + x * .4),
      y: size.h * (.5 + y * .38)
    };
  }

  function targets() {
    if (state.stage === "solo") {
      return state.bots.filter(bot => bot.alive);
    }

    return state.players.filter(
      player =>
        player.id !== state.id &&
        player.alive
    );
  }

  function drawTarget(target, color, radius = 19) {
    const position = point(target.x, target.y);

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 20;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;

    ctx.beginPath();
    ctx.arc(
      position.x,
      position.y,
      radius,
      0,
      Math.PI * 2
    );

    ctx.moveTo(
      position.x - radius - 9,
      position.y
    );

    ctx.lineTo(
      position.x - radius + 2,
      position.y
    );

    ctx.moveTo(
      position.x + radius - 2,
      position.y
    );

    ctx.lineTo(
      position.x + radius + 9,
      position.y
    );

    ctx.stroke();
    ctx.fillStyle = color;

    ctx.fillRect(
      position.x - 3,
      position.y - 3,
      6,
      6
    );

    ctx.restore();
  }

  function drawRadar(now) {
    const radar = radarCtx;

    radar.clearRect(0, 0, 110, 110);

    radar.fillStyle = "#061b28ba";
    radar.strokeStyle = "#42dbf799";
    radar.lineWidth = 1;

    radar.beginPath();
    radar.arc(55, 55, 48, 0, Math.PI * 2);
    radar.fill();
    radar.stroke();

    radar.beginPath();
    radar.arc(55, 55, 24, 0, Math.PI * 2);
    radar.stroke();

    const pulse =
      (now - state.pulseAt) / 600;

    if (pulse >= 0 && pulse < 1) {
      radar.strokeStyle =
        `rgba(67,234,255,${1 - pulse})`;

      radar.beginPath();
      radar.arc(
        55,
        55,
        5 + pulse * 43,
        0,
        Math.PI * 2
      );
      radar.stroke();
    }

    radar.fillStyle = "#43eaff";
    radar.beginPath();
    radar.arc(55, 55, 4, 0, Math.PI * 2);
    radar.fill();

    radar.fillStyle = "#ff477e";

    for (const target of targets()) {
      radar.beginPath();

      radar.arc(
        55 + target.x * 36,
        55 + target.y * 36,
        3,
        0,
        Math.PI * 2
      );

      radar.fill();
    }
  }

  function draw(now) {
    ctx.clearRect(
      0,
      0,
      size.w,
      size.h
    );

    if (state.stage === "menu") return;

    if (state.mode === "capture") {
      const base = point(0, 0);

      ctx.strokeStyle = "#ffd85d";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(
        base.x,
        base.y,
        31,
        0,
        Math.PI * 2
      );
      ctx.stroke();

      ctx.strokeStyle = "#43eaff";
      ctx.beginPath();

      ctx.arc(
        base.x,
        base.y,
        38,
        -Math.PI / 2,
        -Math.PI / 2 +
          Math.PI * 2 *
          state.capture / 5000
      );

      ctx.stroke();

      ctx.fillStyle = "white";
      ctx.font = "12px system-ui";
      ctx.textAlign = "center";
      ctx.fillText(
        "القاعدة",
        base.x,
        base.y + 54
      );
    }

    for (const target of targets()) {
      const juggernaut =
        target.id === state.serverState?.jugId ||
        (
          target.id === "drone-1" &&
          state.mode === "juggernaut" &&
          !state.jug
        );

      drawTarget(
        target,
        juggernaut ? "#ffb347" : "#ff477e",
        juggernaut ? 25 : 19
      );
    }

    state.effects = state.effects.filter(
      effect => now - effect.time < 260
    );

    for (const effect of state.effects) {
      const position = point(
        effect.x,
        effect.y
      );

      const fraction =
        1 - (now - effect.time) / 260;

      ctx.save();
      ctx.globalAlpha =
        Math.max(0, fraction);

      ctx.strokeStyle =
        effect.gun === "rail"
          ? "#fff3a1"
          : "#43eaff";

      ctx.lineWidth =
        effect.gun === "rail" ? 12 : 4;

      ctx.shadowBlur = 18;
      ctx.shadowColor =
        ctx.strokeStyle;

      ctx.beginPath();
      ctx.moveTo(
        size.w / 2,
        size.h + 15
      );

      ctx.lineTo(
        position.x,
        position.y
      );

      ctx.stroke();
      ctx.restore();
    }

    const locked =
      (
        state.mode === "capture" &&
        distance(
          state.smooth,
          { x: 0, y: 0 }
        ) < .15
      ) ||
      targets().some(
        target =>
          distance(
            state.smooth,
            target
          ) < .13
      );

    el.crosshair.classList.toggle(
      "locked",
      locked
    );

    drawRadar(now);
  }

  function renderHud(now) {
    if (state.stage === "menu") return;

    const maxHp = state.jug
      ? 200
      : state.mode === "oneShot"
        ? 1
        : 100;

    el.hp.textContent =
      String(state.hp);

    el.hpFill.style.width =
      `${
        clamp(
          state.hp / maxHp * 100,
          0,
          100
        )
      }%`;

    const shield =
      state.shieldUntil > now;

    el.shieldFill.style.width =
      shield ? "100%" : "0%";

    el.shieldText.textContent =
      shield ? "مفعّل" : "غير مفعّل";

    el.score.textContent =
      String(state.score);

    el.hits.textContent =
      String(state.hits);

    el.timer.textContent =
      state.started
        ? formatTime(
            state.endsAt - now
          )
        : "--:--";

    if (!state.started && !state.finished) {
      el.status.textContent =
        "بانتظار لاعب ثانٍ";
    } else if (state.empUntil > now) {
      el.status.textContent =
        "تشويش EMP";
    } else if (state.mode === "capture") {
      el.status.textContent =
        `السيطرة ${
          Math.round(
            state.capture / 50
          )
        }%`;
    } else if (state.jug) {
      el.status.textContent =
        "Juggernaut";
    } else {
      el.status.textContent =
        state.hp <= 0
          ? "بانتظار العودة"
          : "جاهز";
    }

    const gun = state.weapon;

    el.ammo.textContent =
      state.reloadAt[gun] > now
        ? "إعادة تعبئة…"
        : `${state.ammo[gun]} / ${GUNS[gun].max}`;

    for (const [button, ready] of [
      [el.shieldBtn, state.shieldReady],
      [el.empBtn, state.empReady]
    ]) {
      const remaining = Math.max(
        0,
        Math.ceil(
          (ready - now) / 1000
        )
      );

      button.querySelector("small").textContent =
        remaining
          ? `${remaining} ث`
          : "جاهز";

      button.disabled =
        remaining > 0 ||
        !state.started ||
        state.hp <= 0;
    }

    if (
      state.stage === "solo" &&
      state.hp < maxHp * .3 &&
      state.hp > 0 &&
      now - state.lastHeartbeat > 850
    ) {
      state.lastHeartbeat = now;
      sound("heartbeat");
    }
  }

  function frame(time) {
    const now = Date.now();

    const delta = Math.min(
      50,
      time - (
        state.lastFrame || time
      )
    );

    state.lastFrame = time;

    updateAim();

    if (
      state.stage === "solo" &&
      state.started
    ) {
      tickSolo(delta, now);
    }

    if (
      state.stage === "multi" &&
      state.started &&
      time - state.lastAimSent > 100
    ) {
      state.lastAimSent = time;

      send({
        type: "aim",
        x: state.smooth.x,
        y: state.smooth.y
      });

      if (
        state.firing &&
        state.mode === "capture"
      ) {
        send({
          type: "hold",
          active: true,
          x: state.smooth.x,
          y: state.smooth.y
        });
      }
    }

    if (state.firing) {
      fire();
    }

    renderHud(now);
    draw(time);
    requestAnimationFrame(frame);
  }

  el.drag.addEventListener(
    "pointerdown",
    event => {
      if (state.stage === "menu") return;

      state.pointer = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY
      };

      try {
        el.drag.setPointerCapture(
          event.pointerId
        );
      } catch (_) {
        // المتصفح لا يدعم الالتقاط.
      }
    }
  );

  el.drag.addEventListener(
    "pointermove",
    event => {
      if (
        !state.pointer ||
        event.pointerId !== state.pointer.id
      ) {
        return;
      }

      state.drag.x = clamp(
        state.drag.x +
          (
            event.clientX -
            state.pointer.x
          ) / (size.w * .4),
        -1.6,
        1.6
      );

      state.drag.y = clamp(
        state.drag.y +
          (
            event.clientY -
            state.pointer.y
          ) / (size.h * .38),
        -1.6,
        1.6
      );

      state.pointer.x =
        event.clientX;

      state.pointer.y =
        event.clientY;
    }
  );

  function releasePointer(event) {
    if (
      state.pointer?.id ===
      event.pointerId
    ) {
      state.pointer = null;
    }
  }

  el.drag.addEventListener(
    "pointerup",
    releasePointer
  );

  el.drag.addEventListener(
    "pointercancel",
    releasePointer
  );

  el.fire.addEventListener(
    "pointerdown",
    event => {
      event.preventDefault();

      try {
        el.fire.setPointerCapture(
          event.pointerId
        );
      } catch (_) {
        // المتصفح لا يدعم الالتقاط.
      }

      setFiring(true);
    }
  );

  for (const type of [
    "pointerup",
    "pointercancel",
    "lostpointercapture"
  ]) {
    el.fire.addEventListener(
      type,
      () => setFiring(false)
    );
  }

  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        setFiring(false);
      }
    }
  );

  document.addEventListener("keydown", event => {
    if (state.stage === "menu" || state.finished) return;

    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.tagName === "INPUT" || target.tagName === "SELECT")
    ) {
      return;
    }

    if (event.code === "Space") {
      event.preventDefault();
      if (!event.repeat) setFiring(true);
    } else if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      reload();
    }
  });

  document.addEventListener("keyup", event => {
    if (event.code === "Space") {
      setFiring(false);
    }
  });

  document
    .querySelectorAll(".weapon")
    .forEach(button => {
      button.addEventListener(
        "click",
        () => {
          state.weapon =
            button.dataset.weapon;

          document
            .querySelectorAll(".weapon")
            .forEach(item => {
              item.classList.toggle(
                "selected",
                item === button
              );
            });
        }
      );
    });

  el.reload.addEventListener(
    "click",
    reload
  );

  el.shieldBtn.addEventListener(
    "click",
    useShield
  );

  el.empBtn.addEventListener(
    "click",
    useEmp
  );

  el.night.addEventListener(
    "click",
    () => {
      const active =
        el.camera.classList.toggle("night") |
        el.fallback.classList.toggle("night");

      el.night.textContent =
        `رؤية ليلية: ${
          active
            ? "تشغيل"
            : "إيقاف"
        }`;
    }
  );

  el.gyro.addEventListener(
    "click",
    requestGyro
  );

  el.center.addEventListener(
    "click",
    () => {
      if (state.gyro.active) {
        state.gyro.base = {
          alpha:
            state.gyro.alpha,
          beta:
            state.gyro.beta,
          gamma:
            state.gyro.gamma
        };
      }

      state.drag = {
        x: 0,
        y: 0
      };

      showNotice(
        "تمت معايرة مركز التصويب."
      );
    }
  );

  $("soloBtn").addEventListener(
    "click",
    startSolo
  );

  $("createBtn").addEventListener(
    "click",
    () => connect("create")
  );

  $("joinBtn").addEventListener(
    "click",
    () => connect("join")
  );

  $("homeBtn").addEventListener(
    "click",
    home
  );

  $("againBtn").addEventListener(
    "click",
    () => {
      if (state.stage === "solo") {
        resetGame(
          state.mode,
          "solo"
        );

        makeBots();
      } else if (
        state.ws?.readyState ===
        WebSocket.OPEN
      ) {
        el.result.classList.add(
          "hidden"
        );

        el.bottom.classList.remove(
          "hidden"
        );

        el.utility.classList.remove(
          "hidden"
        );

        state.finished = false;

        send({
          type: "restart"
        });

        showNotice(
          "طلبت بدء جولة جديدة."
        );
      } else {
        home();
      }
    }
  );

  window.addEventListener(
    "resize",
    resize
  );

  resize();
  requestAnimationFrame(frame);
})();
