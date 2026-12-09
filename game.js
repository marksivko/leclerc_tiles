(() => {
  "use strict";

  const RANDOM_TOTAL_NOTES = 50;
  const LANE_COUNT = 4;
  const KEYBINDS_STORAGE_KEY = "piano_tiles_keybinds_v1";
  const DEFAULT_KEY_CODES = ["KeyF", "KeyG", "KeyH", "KeyJ"];

  function formatKeyCodeLabel(code) {
    if (!code) return "?";
    if (code.startsWith("Key") && code.length === 4) return code.slice(3);
    if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
    if (code.startsWith("Numpad")) return `N${code.slice(6)}`;
    const map = {
      Space: "SPC",
      Semicolon: ";",
      Quote: "'",
      Comma: ",",
      Period: ".",
      Slash: "/",
      BracketLeft: "[",
      BracketRight: "]",
      Backslash: "\\",
      Minus: "-",
      Equal: "=",
      Backquote: "`",
      ArrowLeft: "←",
      ArrowRight: "→",
      ArrowUp: "↑",
      ArrowDown: "↓",
      ShiftLeft: "SHF",
      ShiftRight: "SHF",
      ControlLeft: "CTL",
      ControlRight: "CTL",
      AltLeft: "ALT",
      AltRight: "ALT",
      Enter: "ENT",
      Tab: "TAB",
    };
    return map[code] || code.slice(0, 3).toUpperCase();
  }

  function loadLaneKeys() {
    try {
      const raw = localStorage.getItem(KEYBINDS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          Array.isArray(parsed) &&
          parsed.length === LANE_COUNT &&
          parsed.every((c) => typeof c === "string" && c.length > 0)
        ) {
          return parsed.map((code) => ({ code, label: formatKeyCodeLabel(code) }));
        }
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_KEY_CODES.map((code) => ({ code, label: formatKeyCodeLabel(code) }));
  }

  function saveLaneKeys(keys) {
    try {
      localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(keys.map((k) => k.code)));
    } catch {
      // ignore storage errors
    }
  }

  let LANE_KEYS = loadLaneKeys();

  // Visual & timing constants
  const MAX_LIVES = 3;
  const FALL_TIME_SECONDS = 1.333; // Consistent travel time from top to target line on any screen
  const HOLD_THRESHOLD_MS = 240;
  const LEAD_IN_SECONDS = 1.45;
  const HIT_WINDOW_MS = 185;
  const MISTAKE_GRACE_SECONDS = 0.28;
  const HOLD_MIN_RATIO = 0.5;
  const PERFECT_WINDOW_MS = 60;
  const GREAT_WINDOW_MS = 120;

  let layout = {
    left: 0,
    width: 480,
    height: 680,
    hitLineY: 560,
    tapTileHeight: 96,
    holdHeadHeight: 96,
    fallSpeed: 420,
    isTouch: false,
  };

  const tgWebApp = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const isTelegramApp = Boolean(
    tgWebApp && (tgWebApp.initData || (tgWebApp.platform && tgWebApp.platform !== "unknown"))
  );

  function triggerTgHaptic(kind) {
    if (!isTelegramApp || !tgWebApp || !tgWebApp.HapticFeedback) return;
    try {
      if (kind === "error" || kind === "success") {
        tgWebApp.HapticFeedback.notificationOccurred(kind);
      } else {
        tgWebApp.HapticFeedback.impactOccurred("light");
      }
    } catch {
      // ignore haptic errors on unsupported platforms
    }
  }

  function syncTelegramBackButton() {
    if (!isTelegramApp || !tgWebApp || !tgWebApp.BackButton) return;
    try {
      const onMainSongsMenu =
        !songsOverlayEl.classList.contains("hidden") &&
        settingsOverlayEl.classList.contains("hidden") &&
        !window.PianoEditor.isOpen();
      if (onMainSongsMenu) {
        tgWebApp.BackButton.hide();
      } else {
        tgWebApp.BackButton.show();
      }
    } catch {
      // ignore
    }
  }

  function initTelegramWebApp() {
    if (!isTelegramApp || !tgWebApp) return;
    document.body.classList.add("is-telegram");
    try {
      tgWebApp.ready();
      tgWebApp.expand();
      if (typeof tgWebApp.disableVerticalSwipes === "function") {
        tgWebApp.disableVerticalSwipes();
      }
      if (typeof tgWebApp.setHeaderColor === "function") {
        tgWebApp.setHeaderColor("#000000");
      }
      if (typeof tgWebApp.setBackgroundColor === "function") {
        tgWebApp.setBackgroundColor("#000000");
      }
      if (typeof tgWebApp.setBottomBarColor === "function") {
        tgWebApp.setBottomBarColor("#000000");
      }
      if (typeof tgWebApp.onEvent === "function") {
        tgWebApp.onEvent("viewportChanged", () => {
          if (!window.PianoEditor.isOpen()) {
            updateCanvasLayout();
          }
        });
      }
      if (tgWebApp.BackButton && typeof tgWebApp.BackButton.onClick === "function") {
        tgWebApp.BackButton.onClick(() => {
          if (window.PianoEditor.isOpen()) {
            closeEditorView(true);
          } else if (!settingsOverlayEl.classList.contains("hidden")) {
            closeSettingsMenu({ reopenSongsIfIdle: true });
          } else if (state.phase === "playing" || !overlayEl.classList.contains("hidden")) {
            hideOverlay();
            openSongsMenu();
          }
        });
      }
    } catch {
      // ignore unsupported Telegram WebApp methods
    }
  }

  function detectTouchMode() {
    if (isTelegramApp && tgWebApp && (tgWebApp.platform === "ios" || tgWebApp.platform === "android")) {
      return true;
    }
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
      return true;
    }
    return window.innerWidth <= 640 || (navigator.maxTouchPoints > 0 && window.innerWidth <= 900);
  }

  function updateCanvasLayout() {
    const isTouch = detectTouchMode();
    document.body.classList.toggle("is-touch", isTouch);

    const container = canvas.parentElement;
    const rect = container ? container.getBoundingClientRect() : { left: 0, width: 480, height: 680 };
    const cssW = Math.max(240, Math.round(rect.width || 480));
    const cssH = Math.max(360, Math.round(rect.height || 680));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const hitLineY = isTouch ? Math.round(cssH * 0.84) : Math.round(cssH * (560 / 680));
    const tapTileHeight = Math.max(64, Math.round(cssH * (96 / 680)));
    const holdHeadHeight = tapTileHeight;
    const fallSpeed = hitLineY / FALL_TIME_SECONDS;

    layout = {
      left: rect.left || 0,
      width: cssW,
      height: cssH,
      hitLineY,
      tapTileHeight,
      holdHeadHeight,
      fallSpeed,
      isTouch,
    };
  }

  function setPlayingUi(isPlaying) {
    document.body.classList.toggle("is-playing", Boolean(isPlaying));
    updateCanvasLayout();
  }

  const PIANO_SCALE_HZ = [
    261.63, // C4
    293.66, // D4
    329.63, // E4
    392.0,  // G4
    440.0,  // A4
    523.25, // C5
    587.33, // D5
    659.25, // E5
  ];

  // DOM elements
  const appRootEl = document.getElementById("app-root");
  const gameViewEl = document.getElementById("game-view");
  const editorViewEl = document.getElementById("editor-view");
  const currentSongBadgeEl = document.getElementById("current-song-badge");

  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d", { alpha: false });

  // Pre-rendered judgment text bitmaps so iOS Safari never parses ctx.font / fillText during gameplay
  const judgmentSprites = new Map();
  function getJudgmentSprite(text, color) {
    const key = `${text}|${color}`;
    if (judgmentSprites.has(key)) return judgmentSprites.get(key);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const spriteW = 140;
    const spriteH = 26;
    const off = document.createElement("canvas");
    off.width = spriteW * dpr;
    off.height = spriteH * dpr;
    const octx = off.getContext("2d");
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.font = "600 15px -apple-system, system-ui, 'Segoe UI', sans-serif";
    octx.textAlign = "center";
    octx.textBaseline = "middle";
    octx.fillStyle = color;
    octx.fillText(text, spriteW / 2, spriteH / 2);
    const entry = { canvas: off, width: spriteW, height: spriteH };
    judgmentSprites.set(key, entry);
    return entry;
  }

  // Warm up judgment sprites once on startup
  [
    ["Идеально", "#ffffff"],
    ["Отлично", "#d4d4d4"],
    ["Хорошо", "#a3a3a3"],
    ["Удерживайте", "#d4d4d4"],
    ["Ошибка", "#ef4444"],
  ].forEach(([label, color]) => getJudgmentSprite(label, color));

  // Pre-rendered digit sprites for top-left translucent note counter (zero fillText lag on iOS)
  const counterDigitSprites = { lg: new Map(), sm: new Map() };
  function buildCounterDigitSprites(sizeKey, fontSize, fontWeight) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const chars = "0123456789/";
    const charW = Math.ceil(fontSize * 0.62);
    const charH = Math.ceil(fontSize * 1.15);
    for (const ch of chars) {
      const off = document.createElement("canvas");
      off.width = charW * dpr;
      off.height = charH * dpr;
      const octx = off.getContext("2d");
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.font = `${fontWeight} ${fontSize}px -apple-system, system-ui, 'Segoe UI', sans-serif`;
      octx.textAlign = "center";
      octx.textBaseline = "middle";
      octx.fillStyle = "#ffffff";
      octx.fillText(ch, charW / 2, charH / 2);
      counterDigitSprites[sizeKey].set(ch, { canvas: off, width: charW, height: charH });
    }
  }
  buildCounterDigitSprites("lg", 36, "600");
  buildCounterDigitSprites("sm", 17, "500");

  function drawNoteCounter() {
    const countStr = String(state.hitsCount);
    const totalStr = `/${state.totalNotes}`;
    let x = 14;
    const y = 10;

    ctx.globalAlpha = 0.22;
    for (let i = 0; i < countStr.length; i++) {
      const sp = counterDigitSprites.lg.get(countStr[i]);
      if (!sp) continue;
      ctx.drawImage(sp.canvas, x, y, sp.width, sp.height);
      x += sp.width - 1;
    }

    ctx.globalAlpha = 0.14;
    x += 3;
    const smY = y + 17;
    for (let i = 0; i < totalStr.length; i++) {
      const sp = counterDigitSprites.sm.get(totalStr[i]);
      if (!sp) continue;
      ctx.drawImage(sp.canvas, x, smY, sp.width, sp.height);
      x += sp.width - 1;
    }
    ctx.globalAlpha = 1;
  }
  const ADMIN_PASS_SALT = "pt_adm_s7k9q2:";
  const ADMIN_PASS_SHA256 = "f2b8213f3edcbedec48c6c4e7ad1e62faced928c5409fa2ebe09a8d69a95d89b";
  const VOLUME_STORAGE_KEY = "piano_tiles_volume_v1";
  let isAdmin = false;
  let isLoadingBuiltinSongs = true;

  function loadMasterVolume() {
    try {
      const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return Math.max(0, Math.min(1, parsed));
        }
      }
    } catch {
      // ignore storage errors
    }
    return 1;
  }

  function saveMasterVolume(vol) {
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(vol));
    } catch {
      // ignore storage errors
    }
  }

  function sha256FallbackHex(ascii) {
    const rightRotate = (v, a) => (v >>> a) | (v << (32 - a));
    const maxWord = Math.pow(2, 32);
    const words = [];
    const utf8 = unescape(encodeURIComponent(ascii));
    const asciiBitLength = utf8.length * 8;
    const hash = [];
    const k = [];
    let primeCounter = 0;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    let msg = utf8 + "\x80";
    while ((msg.length % 64) - 56) msg += "\x00";
    for (let i = 0; i < msg.length; i++) {
      const j = msg.charCodeAt(i);
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (let j = 0; j < words.length; ) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const a = hash[0];
        const e = hash[4];
        const temp1 =
          hash[7] +
          (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
          ((e & hash[5]) ^ (~e & hash[6])) +
          k[i] +
          (w[i] =
            i < 16
              ? w[i]
              : (w[i - 16] +
                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                  w[i - 7] +
                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                0);
        const temp2 =
          (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
          ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash.unshift((temp1 + temp2) | 0);
        hash[4] = (hash[4] + temp1) | 0;
        hash.pop();
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    let result = "";
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += (b < 16 ? "0" : "") + b.toString(16);
      }
    }
    return result;
  }

  async function hashAdminInput(rawPassword) {
    const payload = ADMIN_PASS_SALT + rawPassword;
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== "undefined") {
      try {
        const data = new TextEncoder().encode(payload);
        const digest = await window.crypto.subtle.digest("SHA-256", data);
        return Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
      } catch {
        // fallback below
      }
    }
    return sha256FallbackHex(payload);
  }

  const songsMenuBtn = document.getElementById("songs-menu-btn");
  const openEditorBtn = document.getElementById("open-editor-btn");
  const settingsMenuBtn = document.getElementById("settings-menu-btn");

  const overlayEl = document.getElementById("overlay");
  const modalTitleEl = document.getElementById("modal-title");
  const modalDescEl = document.getElementById("modal-desc");
  const modalSummaryEl = document.getElementById("modal-summary");
  const summaryNotesEl = document.getElementById("summary-notes");
  const summaryLivesEl = document.getElementById("summary-lives");
  const summaryStarsEl = document.getElementById("summary-stars");
  const startBtn = document.getElementById("start-btn");
  const modalSongsBtn = document.getElementById("modal-songs-btn");

  const songsOverlayEl = document.getElementById("songs-overlay");
  const songsHeaderRowEl = document.getElementById("songs-header-row");
  const songsMenuSubtextEl = document.getElementById("songs-menu-subtext");
  const closeSongsBtn = document.getElementById("close-songs-btn");
  const songsListEl = document.getElementById("songs-list");
  const songsIoRowEl = document.getElementById("songs-io-row");
  const importSongsInput = document.getElementById("import-songs-input");
  const importSongsBtn = document.getElementById("import-songs-btn");
  const exportAllSongsBtn = document.getElementById("export-all-songs-btn");
  const newSongFromMenuBtn = document.getElementById("new-song-from-menu-btn");

  const settingsOverlayEl = document.getElementById("settings-overlay");
  const closeSettingsBtn = document.getElementById("close-settings-btn");
  const volumeSliderEl = document.getElementById("volume-slider");
  const volumeValueEl = document.getElementById("volume-value");
  const keybindSlotsEl = document.getElementById("keybind-slots");
  const keybindStatusEl = document.getElementById("keybind-status");
  const resetKeysBtn = document.getElementById("reset-keys-btn");
  const adminLoginRowEl = document.getElementById("admin-login-row");
  const adminPasswordInput = document.getElementById("admin-password-input");
  const adminLoginBtn = document.getElementById("admin-login-btn");
  const adminActiveRowEl = document.getElementById("admin-active-row");
  const adminLogoutBtn = document.getElementById("admin-logout-btn");
  const adminStatusEl = document.getElementById("admin-status");

  let listeningLaneIndex = -1;

  // Audio state
  let audioCtx = null;
  let masterVolume = loadMasterVolume();
  let soundEnabled = masterVolume > 0;
  const gameAudio = new Audio();
  gameAudio.preload = "auto";
  gameAudio.playsInline = true;
  gameAudio.volume = masterVolume;

  function setMasterVolume(vol) {
    masterVolume = Math.max(0, Math.min(1, Number(vol) || 0));
    soundEnabled = masterVolume > 0;
    saveMasterVolume(masterVolume);
    if (volumeSliderEl) volumeSliderEl.value = String(Math.round(masterVolume * 100));
    if (volumeValueEl) volumeValueEl.textContent = `${Math.round(masterVolume * 100)}%`;

    gameAudio.volume = masterVolume;
    gameAudio.muted = !soundEnabled;
    if (state.musicGain && audioCtx) {
      state.musicGain.gain.setValueAtTime(masterVolume, audioCtx.currentTime);
    }
    if (window.PianoEditor && window.PianoEditor.setSoundEnabled) {
      window.PianoEditor.setSoundEnabled(soundEnabled);
    }
    if (!soundEnabled) {
      stopAllHeldVoices();
    }
  }

  // Tiny silent WAV (0.1s 8kHz mono PCM) to force iOS AVAudioSession into Playback mode
  // so Web Audio API plays even when the iPhone hardware Silent/Ringer switch is ON.
  const SILENT_WAV_DATA_URL = (() => {
    const sampleRate = 8000;
    const numSamples = 800;
    const buf = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buf);
    const writeStr = (off, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return `data:audio/wav;base64,${btoa(bin)}`;
  })();

  const iosSessionAudio = new Audio(SILENT_WAV_DATA_URL);
  iosSessionAudio.loop = true;
  iosSessionAudio.playsInline = true;
  iosSessionAudio.preload = "auto";

  // Game state
  const state = {
    mode: "random", // "random" | "custom"
    activeCustomSongId: null,
    activeSongTitle: "Случайная",
    totalNotes: RANDOM_TOTAL_NOTES,
    hasCustomAudio: false,
    gameAudioUrl: null,
    gameAudioSongId: null,
    gameAudioUpdatedAt: 0,
    gameAudioStarted: false,
    decodedAudioBuffer: null,
    musicSource: null,
    musicGain: null,
    useWebAudioMusic: false,
    songStartCtxTime: 0,
    audioDurationSec: 0,
    audioEndSongTime: 0,
    startFromMs: 0,
    musicEnded: false,
    allNotesCleared: false,
    sessionToken: 0,

    phase: "idle", // "idle" | "playing" | "lost" | "won"
    notes: [],
    bpmBeatTimes: [],
    songTime: 0,
    lastFrameMs: 0,
    hitsCount: 0,
    resolvedCount: 0,
    lives: MAX_LIVES,
    mistakes: 0,
    lastMistakeSongTime: -Infinity,
    earnedStars: 0,
    laneFlash: [0, 0, 0, 0],
    keyPressed: [false, false, false, false],
    pointerLaneById: new Map(),
    lanePressed: [false, false, false, false],
    laneBadFlash: [0, 0, 0, 0],
    holdingByLane: [null, null, null, null],
    judgments: [],
    missedNote: null,
    wrongLane: -1,
    rafId: null,
  };

  function ensureAudioContext(forceCreate = false) {
    if (!soundEnabled && !forceCreate) return null;
    try {
      if (navigator.audioSession && navigator.audioSession.type !== "playback") {
        navigator.audioSession.type = "playback";
      }
    } catch {
      // ignore if audioSession API is unavailable
    }
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockIosAudioGesture(ac) {
    // 1. Synchronously play a 1-sample silent Web Audio buffer inside the user gesture
    //    so iOS Safari keeps AudioContext unlocked across async IndexedDB/decode awaits.
    if (ac) {
      try {
        if (ac.state === "suspended") {
          ac.resume().catch(() => {});
        }
        const silentBuf = ac.createBuffer(1, 1, 22050);
        const src = ac.createBufferSource();
        src.buffer = silentBuf;
        src.connect(ac.destination);
        src.start(0);
      } catch {
        // ignore
      }
    }
    // 2. Start silent HTMLAudioElement inside the user gesture to switch iOS AVAudioSession
    //    to Playback category (audible even with hardware Silent switch ON).
    if (soundEnabled) {
      try {
        iosSessionAudio.muted = false;
        iosSessionAudio.volume = 0.01;
        const p = iosSessionAudio.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {
        // ignore
      }
    }
  }

  function decodeAudioDataCompat(ac, arrayBuffer) {
    return new Promise((resolve, reject) => {
      try {
        const ret = ac.decodeAudioData(
          arrayBuffer,
          (decoded) => resolve(decoded),
          (err) => reject(err || new Error("decodeAudioData failed"))
        );
        if (ret && typeof ret.then === "function") {
          ret.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  function playNoteSound(freqHz) {
    const ac = ensureAudioContext();
    if (!ac) return;

    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const subOsc = ac.createOscillator();
    const gain = ac.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(freqHz, now);

    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(freqHz * 2, now);

    const subGain = ac.createGain();
    subGain.gain.setValueAtTime(0.08 * masterVolume, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, 0.24 * masterVolume), now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

    osc.connect(gain);
    subOsc.connect(subGain);
    subGain.connect(gain);
    gain.connect(ac.destination);

    osc.start(now);
    subOsc.start(now);
    osc.stop(now + 0.44);
    subOsc.stop(now + 0.28);
  }

  function startSustainNoteSound(freqHz) {
    const ac = ensureAudioContext();
    if (!ac) return null;

    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const subOsc = ac.createOscillator();
    const gain = ac.createGain();
    const subGain = ac.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(freqHz, now);

    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(freqHz * 2, now);
    subGain.gain.setValueAtTime(0.06 * masterVolume, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, 0.2 * masterVolume), now + 0.015);

    osc.connect(gain);
    subOsc.connect(subGain);
    subGain.connect(gain);
    gain.connect(ac.destination);

    osc.start(now);
    subOsc.start(now);
    return { osc, subOsc, gain, ac };
  }

  function stopSustainNoteSound(voice) {
    if (!voice) return;
    const { osc, subOsc, gain, ac } = voice;
    const now = ac.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
      osc.stop(now + 0.07);
      subOsc.stop(now + 0.07);
    } catch {
      // ignore if already stopped
    }
  }

  function stopAllHeldVoices() {
    for (let i = 0; i < LANE_COUNT; i++) {
      const held = state.holdingByLane[i];
      if (held && held.voice) {
        stopSustainNoteSound(held.voice);
        held.voice = null;
      }
      state.holdingByLane[i] = null;
    }
  }

  function stopGameAudio() {
    state.gameAudioStarted = false;
    state.useWebAudioMusic = false;
    state.musicEnded = false;
    if (state.musicSource) {
      state.musicSource.onended = null;
      try {
        state.musicSource.stop();
        state.musicSource.disconnect();
      } catch {
        // ignore if already stopped
      }
      state.musicSource = null;
    }
    if (state.musicGain) {
      try {
        state.musicGain.disconnect();
      } catch {
        // ignore
      }
      state.musicGain = null;
    }
    gameAudio.pause();
    try {
      gameAudio.currentTime = 0;
    } catch {
      // ignore if media not ready
    }
    try {
      iosSessionAudio.pause();
    } catch {
      // ignore
    }
  }

  function clearGameAudio() {
    stopGameAudio();
    state.decodedAudioBuffer = null;
    gameAudio.removeAttribute("src");
    gameAudio.load();
    if (state.gameAudioUrl) {
      URL.revokeObjectURL(state.gameAudioUrl);
      state.gameAudioUrl = null;
    }
    state.gameAudioSongId = null;
    state.gameAudioUpdatedAt = 0;
  }

  async function ensureGameAudioLoaded(songId, updatedAt = 0, { decodeNow = false } = {}) {
    if (!songId) {
      clearGameAudio();
      return false;
    }
    const alreadyLoaded =
      state.gameAudioSongId === songId &&
      state.gameAudioUpdatedAt === updatedAt &&
      (state.decodedAudioBuffer || state.gameAudioUrl);

    if (alreadyLoaded && (!decodeNow || state.decodedAudioBuffer)) {
      return true;
    }

    const token = state.sessionToken;
    const record = await window.PianoSongs.loadSongAudio(songId);
    if (token !== state.sessionToken) return false;
    if (!record || !record.blob) {
      clearGameAudio();
      return false;
    }

    clearGameAudio();
    state.gameAudioSongId = songId;
    state.gameAudioUpdatedAt = updatedAt;

    // Decode into Web Audio AudioBuffer for sample-accurate zero-drift playback on iOS & desktop
    const ac = decodeNow ? ensureAudioContext(true) : audioCtx;
    if (ac && typeof record.blob.arrayBuffer === "function") {
      try {
        const arrayBuf = await record.blob.arrayBuffer();
        if (token !== state.sessionToken) return false;
        const decoded = await decodeAudioDataCompat(ac, arrayBuf.slice(0));
        if (token !== state.sessionToken) return false;
        state.decodedAudioBuffer = decoded;
        return true;
      } catch {
        // Fall back to HTMLAudioElement below if codec cannot be decoded via Web Audio
      }
    }

    const url = URL.createObjectURL(record.blob);
    state.gameAudioUrl = url;
    gameAudio.src = url;
    gameAudio.load();
    return true;
  }

  function unlockGameAudio() {
    if (!state.gameAudioUrl) return;
    gameAudio.muted = true;
    const p = gameAudio.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        if (!state.gameAudioStarted) {
          gameAudio.pause();
          gameAudio.currentTime = 0;
          gameAudio.muted = !soundEnabled;
        }
      }).catch(() => {});
    }
  }

  function playMissSound() {
    const ac = ensureAudioContext();
    if (!ac) return;

    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();

    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.linearRampToValueAtTime(95, now + 0.28);

    gain.gain.setValueAtTime(Math.max(0.001, 0.16 * masterVolume), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    osc.connect(gain);
    gain.connect(ac.destination);

    osc.start(now);
    osc.stop(now + 0.31);
  }

  /**
   * Default 50-note random song generator.
   */
  function generateRandomSong(count = RANDOM_TOTAL_NOTES) {
    const notes = [];
    let currentTime = LEAD_IN_SECONDS;
    let prevLane = -1;
    let sameLaneStreak = 0;
    let scaleIndex = Math.floor(Math.random() * PIANO_SCALE_HZ.length);

    const noteIntervals = [
      { dt: 0.25, weight: 24 },
      { dt: 0.32, weight: 30 },
      { dt: 0.40, weight: 28 },
      { dt: 0.58, weight: 12 },
      { dt: 0.78, weight: 6 },
    ];
    const totalWeight = noteIntervals.reduce((sum, item) => sum + item.weight, 0);

    function pickRandomInterval() {
      let r = Math.random() * totalWeight;
      for (const item of noteIntervals) {
        r -= item.weight;
        if (r <= 0) return item.dt;
      }
      return 0.32;
    }

    for (let i = 0; i < count; i++) {
      let lane = Math.floor(Math.random() * LANE_COUNT);
      if (lane === prevLane) {
        sameLaneStreak += 1;
        if (sameLaneStreak >= 2) {
          lane = (lane + 1 + Math.floor(Math.random() * (LANE_COUNT - 1))) % LANE_COUNT;
          sameLaneStreak = 0;
        }
      } else {
        sameLaneStreak = 0;
      }
      prevLane = lane;

      const step = Math.floor(Math.random() * 5) - 2;
      scaleIndex = Math.max(0, Math.min(PIANO_SCALE_HZ.length - 1, scaleIndex + step));
      const freq = PIANO_SCALE_HZ[(scaleIndex + lane) % PIANO_SCALE_HZ.length];

      notes.push({
        id: i + 1,
        lane,
        startTime: currentTime,
        duration: 0.14,
        endTime: currentTime + 0.14,
        isHold: false,
        freq,
        hit: false,
        holding: false,
        missed: false,
        voice: null,
      });

      const baseDt = pickRandomInterval();
      const jitter = (Math.random() - 0.5) * 0.04;
      currentTime += Math.max(0.22, baseDt + jitter);
    }

    return notes;
  }

  /**
   * Builds playable notes from a saved custom song.
   * Uses pre-recorded 4-lane assignments when laneMode is "fixed" (default),
   * or assigns random available lanes when laneMode is "random" or a legacy note has no lane.
   */
  function buildNotesFromCustomSong(customSong, startOffsetSec = 0) {
    const sorted = window.PianoSongs.normalizeNotes(customSong.notes || []);
    const useFixedLanes = customSong.laneMode !== "random";
    const laneBusyUntil = [0, 0, 0, 0];
    let prevLane = -1;
    let sameLaneStreak = 0;

    const result = [];
    for (let index = 0; index < sorted.length; index++) {
      const raw = sorted[index];
      const rawStartSec = raw.startMs / 1000;
      if (startOffsetSec > 0 && rawStartSec < startOffsetSec - 0.02) {
        continue;
      }

      const startTime = LEAD_IN_SECONDS + Math.max(0, rawStartSec - startOffsetSec);
      const duration = raw.durationMs / 1000;
      const endTime = startTime + duration;
      const isHold = raw.durationMs > HOLD_THRESHOLD_MS;

      let lane;
      if (useFixedLanes && typeof raw.lane === "number" && raw.lane >= 0 && raw.lane < LANE_COUNT) {
        lane = raw.lane;
      } else {
        // Prefer lanes not currently holding an overlapping note
        const availableLanes = [];
        for (let l = 0; l < LANE_COUNT; l++) {
          if (laneBusyUntil[l] <= startTime + 0.02) {
            availableLanes.push(l);
          }
        }
        const pool = availableLanes.length > 0 ? availableLanes : [0, 1, 2, 3];

        lane = pool[Math.floor(Math.random() * pool.length)];
        if (pool.length > 1 && lane === prevLane) {
          sameLaneStreak += 1;
          if (sameLaneStreak >= 2) {
            const altPool = pool.filter((l) => l !== prevLane);
            lane = altPool[Math.floor(Math.random() * altPool.length)];
            sameLaneStreak = 0;
          }
        } else {
          sameLaneStreak = 0;
        }
      }
      prevLane = lane;
      laneBusyUntil[lane] = endTime;

      const freq = PIANO_SCALE_HZ[lane % PIANO_SCALE_HZ.length];

      result.push({
        id: result.length + 1,
        lane,
        startTime,
        duration,
        endTime,
        isHold,
        freq,
        hit: false,
        holding: false,
        missed: false,
        voice: null,
      });
    }
    return result;
  }

  function syncCurrentSongHeader() {
    if (state.mode === "custom" && state.activeCustomSongId) {
      const song = window.PianoSongs.getCustomSongById(state.activeCustomSongId);
      if (song && song.notes.length > 0) {
        state.activeSongTitle = song.name;
        state.totalNotes = song.notes.length;
        if (currentSongBadgeEl) currentSongBadgeEl.textContent = song.name;
        return;
      }
      state.activeCustomSongId = null;
    }

    if (state.mode === "random" && isAdmin) {
      state.activeSongTitle = "Случайная песня";
      state.totalNotes = RANDOM_TOTAL_NOTES;
      if (currentSongBadgeEl) currentSongBadgeEl.textContent = "Случайная песня";
      return;
    }

    state.activeSongTitle = "";
    state.totalNotes = 0;
    if (currentSongBadgeEl) currentSongBadgeEl.textContent = "";
  }

  function resetGameState({ skipAudioPreload = false } = {}) {
    state.sessionToken += 1;
    stopAllHeldVoices();
    stopGameAudio();
    syncCurrentSongHeader();

    if (state.mode === "custom" && state.activeCustomSongId) {
      const customSong = window.PianoSongs.getCustomSongById(state.activeCustomSongId);
      const startOffsetSec = Math.max(0, state.startFromMs || 0) / 1000;
      state.notes = customSong
        ? buildNotesFromCustomSong(customSong, startOffsetSec)
        : generateRandomSong(RANDOM_TOTAL_NOTES);
      state.bpmBeatTimes =
        customSong && Array.isArray(customSong.bpmBeats)
          ? window.PianoSongs.normalizeBpmBeats(customSong.bpmBeats)
              .filter((ms) => ms / 1000 >= startOffsetSec - 0.02)
              .map((ms) => LEAD_IN_SECONDS + Math.max(0, ms / 1000 - startOffsetSec))
          : [];
      state.hasCustomAudio = Boolean(customSong && customSong.hasAudio);
      state.audioDurationSec =
        customSong && customSong.audioDurationMs > 0 ? customSong.audioDurationMs / 1000 : 0;
      state.audioEndSongTime =
        state.hasCustomAudio && state.audioDurationSec > 0
          ? LEAD_IN_SECONDS + Math.max(0, state.audioDurationSec - startOffsetSec)
          : 0;
      if (state.hasCustomAudio) {
        if (!skipAudioPreload) {
          ensureGameAudioLoaded(customSong.id, customSong.updatedAt || 0);
        }
      } else {
        clearGameAudio();
      }
    } else if (state.mode === "random" && isAdmin) {
      state.notes = generateRandomSong(RANDOM_TOTAL_NOTES);
      state.bpmBeatTimes = [];
      state.hasCustomAudio = false;
      state.audioDurationSec = 0;
      state.audioEndSongTime = 0;
      clearGameAudio();
    } else {
      state.notes = [];
      state.bpmBeatTimes = [];
      state.hasCustomAudio = false;
      state.audioDurationSec = 0;
      state.audioEndSongTime = 0;
      clearGameAudio();
    }

    state.totalNotes = state.notes.length;
    state.songTime = 0;
    state.lastFrameMs = 0;
    state.hitsCount = 0;
    state.resolvedCount = 0;
    state.allNotesCleared = false;
    state.musicEnded = false;
    state.lives = MAX_LIVES;
    state.mistakes = 0;
    state.lastMistakeSongTime = -Infinity;
    state.earnedStars = 0;
    state.laneFlash = [0, 0, 0, 0];
    state.keyPressed = [false, false, false, false];
    state.pointerLaneById.clear();
    state.lanePressed = [false, false, false, false];
    state.laneBadFlash = [0, 0, 0, 0];
    state.judgments = [];
    state.missedNote = null;
    state.wrongLane = -1;
    updateHud();
  }

  function updateHud() {
    // Progress HUD removed for minimalist UI
  }

  function showOverlay({ title, isCross = false, desc = "", buttonText, showSummary = false, isLost = false }) {
    modalTitleEl.textContent = title;
    modalTitleEl.classList.toggle("modal-title-cross", Boolean(isCross));
    if (desc) {
      modalDescEl.innerHTML = desc;
      modalDescEl.classList.remove("hidden");
    } else {
      modalDescEl.innerHTML = "";
      modalDescEl.classList.add("hidden");
    }
    startBtn.textContent = layout.isTouch ? buttonText.replace(/\s*\(Space\)/i, "") : buttonText;
    overlayEl.classList.toggle("overlay-lost", Boolean(isLost));

    if (showSummary) {
      modalSummaryEl.classList.remove("hidden");
      summaryNotesEl.textContent = `${state.hitsCount} / ${state.totalNotes}`;
      summaryLivesEl.textContent = `${state.lives} / ${MAX_LIVES}`;
      summaryStarsEl.textContent = window.PianoSongs.formatStarsText(state.earnedStars);
    } else {
      modalSummaryEl.classList.add("hidden");
    }

    overlayEl.classList.remove("hidden");
    syncTelegramBackButton();
  }

  function hideOverlay() {
    overlayEl.classList.remove("overlay-lost");
    overlayEl.classList.add("hidden");
    syncTelegramBackButton();
  }

  async function startGame({ startFromMs } = {}) {
    closeSongsMenu();
    closeSettingsMenu();
    if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }
    if (typeof startFromMs === "number" && Number.isFinite(startFromMs)) {
      state.startFromMs = Math.max(0, Math.round(startFromMs));
    }
    const startOffsetSec = Math.max(0, state.startFromMs || 0) / 1000;
    const ac = ensureAudioContext(true);
    resetGameState({ skipAudioPreload: true });
    unlockIosAudioGesture(ac);
    const token = state.sessionToken;

    if (state.totalNotes === 0) {
      setPlayingUi(false);
      showOverlay({
        title: "Нет нот",
        desc:
          startOffsetSec > 0
            ? "После позиции курсора нет нот. Поставьте курсор раньше в редакторе."
            : "В этой песне пока нет нот. Добавьте их в редакторе ритма.",
        buttonText: "Начать",
        showSummary: false,
      });
      return;
    }

    if (state.hasCustomAudio && state.activeCustomSongId) {
      const customSong = window.PianoSongs.getCustomSongById(state.activeCustomSongId);
      const updatedAt = (customSong && customSong.updatedAt) || 0;
      const needsLoad =
        state.gameAudioSongId !== state.activeCustomSongId ||
        state.gameAudioUpdatedAt !== updatedAt ||
        (!state.decodedAudioBuffer && !state.gameAudioUrl);

      if (needsLoad) {
        startBtn.textContent = "Загрузка аудио...";
        await ensureGameAudioLoaded(state.activeCustomSongId, updatedAt, { decodeNow: true });
        if (token !== state.sessionToken) return;
      }

      if (state.decodedAudioBuffer && ac) {
        if (ac.state === "suspended") {
          await ac.resume().catch(() => {});
          if (token !== state.sessionToken) return;
        }
        const bufDur = state.decodedAudioBuffer.duration || state.audioDurationSec;
        const clampedOffset = Math.min(startOffsetSec, Math.max(0, bufDur - 0.05));
        const source = ac.createBufferSource();
        source.buffer = state.decodedAudioBuffer;
        const gain = ac.createGain();
        gain.gain.setValueAtTime(masterVolume, ac.currentTime);
        source.connect(gain);
        gain.connect(ac.destination);

        const startCtxTime = ac.currentTime + 0.04;
        source.onended = () => {
          if (state.musicSource === source) {
            state.musicEnded = true;
          }
        };
        if (startOffsetSec < bufDur) {
          source.start(startCtxTime + LEAD_IN_SECONDS, clampedOffset);
        } else {
          state.musicEnded = true;
        }
        state.musicSource = source;
        state.musicGain = gain;
        state.songStartCtxTime = startCtxTime;
        state.audioDurationSec = bufDur;
        state.audioEndSongTime =
          bufDur > 0 ? LEAD_IN_SECONDS + Math.max(0, bufDur - startOffsetSec) : state.audioEndSongTime;
        state.musicEnded = startOffsetSec >= bufDur;
        state.useWebAudioMusic = true;
      } else if (state.gameAudioUrl) {
        unlockGameAudio();
      }
    }

    state.phase = "playing";
    state.lastFrameMs = performance.now();
    hideOverlay();
    setPlayingUi(true);
    if (!state.rafId) {
      state.rafId = requestAnimationFrame(gameLoop);
    }
  }

  function registerMistake(missedNote, wrongLaneIndex, reasonText, { isEarlyRelease = false } = {}) {
    if (state.phase !== "playing") return;

    const eventTime = missedNote && !isEarlyRelease ? missedNote.startTime : state.songTime;
    const withinGrace = Math.abs(eventTime - state.lastMistakeSongTime) <= MISTAKE_GRACE_SECONDS;

    if (missedNote) {
      missedNote.missed = true;
      missedNote.holding = false;
      if (missedNote.voice) {
        stopSustainNoteSound(missedNote.voice);
        missedNote.voice = null;
      }
      if (state.holdingByLane[missedNote.lane] === missedNote) {
        state.holdingByLane[missedNote.lane] = null;
      }
      state.resolvedCount += 1;
      state.laneBadFlash[missedNote.lane] = 1;
      if (!withinGrace) {
        addJudgment(missedNote.lane, "Ошибка", "#ef4444");
      }
    } else if (wrongLaneIndex >= 0) {
      state.laneBadFlash[wrongLaneIndex] = 1;
      if (!withinGrace) {
        addJudgment(wrongLaneIndex, "Ошибка", "#ef4444");
      }
    }

    if (!withinGrace) {
      state.lastMistakeSongTime = eventTime;
      state.lives = Math.max(0, state.lives - 1);
      state.mistakes += 1;
      updateHud();
      playMissSound();
      triggerTgHaptic("error");
    }

    if (state.lives <= 0) {
      loseGame(missedNote, reasonText, wrongLaneIndex);
      return;
    }

    if (state.resolvedCount >= state.totalNotes) {
      checkWinCondition();
    }
  }

  function checkWinCondition() {
    if (state.phase !== "playing") return;
    if (state.resolvedCount < state.totalNotes || state.lives <= 0) return;

    state.allNotesCleared = true;

    if (!state.hasCustomAudio) {
      winGame();
      return;
    }

    if (
      !state.useWebAudioMusic &&
      Number.isFinite(gameAudio.duration) &&
      gameAudio.duration > 0
    ) {
      state.audioDurationSec = gameAudio.duration;
      state.audioEndSongTime = LEAD_IN_SECONDS + gameAudio.duration;
    }

    const targetEnd = state.audioEndSongTime;
    const audioFinished = state.useWebAudioMusic
      ? state.musicEnded || (targetEnd > 0 && state.songTime >= targetEnd - 0.04)
      : gameAudio.ended || (targetEnd > 0 && state.songTime >= targetEnd - 0.04);

    if (audioFinished || (targetEnd <= 0 && !state.useWebAudioMusic && !state.gameAudioUrl)) {
      winGame();
    }
  }

  function loseGame(missedNote, reasonText, wrongLaneIndex = -1) {
    stopAllHeldVoices();
    stopGameAudio();
    state.phase = "lost";
    state.earnedStars = 0;
    if (missedNote) {
      missedNote.missed = true;
      missedNote.holding = false;
      state.missedNote = missedNote;
    } else {
      state.missedNote = null;
    }
    state.wrongLane = wrongLaneIndex;
    setPlayingUi(false);
    updateHud();

    showOverlay({
      title: "✕",
      isCross: true,
      desc: "",
      buttonText: "Сыграть заново",
      showSummary: false,
      isLost: true,
    });
  }

  function winGame() {
    stopAllHeldVoices();
    stopGameAudio();
    state.phase = "won";
    state.earnedStars = Math.max(1, Math.min(3, state.lives));

    if (state.startFromMs === 0) {
      const songKey =
        state.mode === "custom" && state.activeCustomSongId ? state.activeCustomSongId : "random";
      window.PianoSongs.recordSongStars(songKey, state.earnedStars);
    }

    setPlayingUi(false);
    updateHud();
    triggerTgHaptic("success");
    showOverlay({
      title: window.PianoSongs.formatStarsText(state.earnedStars),
      isCross: false,
      desc: escapeHtml(state.activeSongTitle),
      buttonText: "Сыграть ещё раз",
      showSummary: true,
    });
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function addJudgment(lane, text, color) {
    const laneWidth = layout.width / LANE_COUNT;
    state.judgments.push({
      x: lane * laneWidth + laneWidth / 2,
      y: layout.hitLineY - layout.tapTileHeight * 0.65,
      text,
      color,
      alpha: 1,
    });
  }

  function completeNoteHit(note, judgmentLabel, judgmentColor) {
    note.hit = true;
    note.holding = false;
    if (note.voice) {
      stopSustainNoteSound(note.voice);
      note.voice = null;
    }
    if (state.holdingByLane[note.lane] === note) {
      state.holdingByLane[note.lane] = null;
    }

    state.hitsCount += 1;
    state.resolvedCount += 1;

    addJudgment(note.lane, judgmentLabel, judgmentColor);
    updateHud();

    if (state.resolvedCount >= state.totalNotes) {
      checkWinCondition();
    }
  }

  function getTimingFeedback(absDiffMs) {
    if (absDiffMs <= PERFECT_WINDOW_MS) {
      return { label: "Идеально", color: "#ffffff" };
    }
    if (absDiffMs <= GREAT_WINDOW_MS) {
      return { label: "Отлично", color: "#d4d4d4" };
    }
    return { label: "Хорошо", color: "#a3a3a3" };
  }

  function handleLanePress(laneIndex) {
    if (state.phase !== "playing") return;

    state.laneFlash[laneIndex] = 1;
    if (state.allNotesCleared) return;

    let candidate = null;
    let bestAbsDiffMs = Infinity;

    for (const note of state.notes) {
      if (note.hit || note.missed || note.holding || note.lane !== laneIndex) continue;
      const diffMs = (state.songTime - note.startTime) * 1000;
      const absDiffMs = Math.abs(diffMs);
      if (absDiffMs <= HIT_WINDOW_MS && absDiffMs < bestAbsDiffMs) {
        candidate = note;
        bestAbsDiffMs = absDiffMs;
      }
      if (note.startTime - state.songTime > HIT_WINDOW_MS / 1000) {
        break;
      }
    }

    if (!candidate) {
      const laneHint = layout.isTouch
        ? `на дорожке ${laneIndex + 1}`
        : `на линии <strong>${LANE_KEYS[laneIndex].label}</strong>`;
      registerMistake(
        null,
        laneIndex,
        `Лишнее нажатие ${laneHint} — в этот момент на ней не было ноты.`
      );
      return;
    }

    const feedback = getTimingFeedback(bestAbsDiffMs);

    if (!candidate.isHold) {
      if (!state.hasCustomAudio) {
        playNoteSound(candidate.freq);
      }
      completeNoteHit(candidate, feedback.label, feedback.color);
      return;
    }

    // Start holding a long note (silent if song has its own audio file)
    candidate.holding = true;
    candidate.pressedAtSongTime = state.songTime;
    candidate.holdFeedback = feedback;
    candidate.voice = state.hasCustomAudio ? null : startSustainNoteSound(candidate.freq);
    state.holdingByLane[laneIndex] = candidate;
    addJudgment(laneIndex, "Удерживайте", "#d4d4d4");
  }

  function handleLaneRelease(laneIndex) {
    if (state.phase !== "playing") return;
    const held = state.holdingByLane[laneIndex];
    if (!held || !held.holding) return;

    const heldDuration = Math.max(
      state.songTime - held.startTime,
      state.songTime - (held.pressedAtSongTime !== undefined ? held.pressedAtSongTime : held.startTime)
    );
    if (heldDuration < held.duration * HOLD_MIN_RATIO) {
      const laneHint = layout.isTouch
        ? `на дорожке ${laneIndex + 1}`
        : `на линии <strong>${LANE_KEYS[laneIndex].label}</strong>`;
      registerMistake(
        held,
        -1,
        `Длинная нота №${held.id} ${laneHint} отпущена слишком рано (удерживайте минимум 50% длины).`,
        { isEarlyRelease: true }
      );
      return;
    }

    const feedback = held.holdFeedback || { label: "Отлично", color: "#ffffff" };
    completeNoteHit(held, feedback.label, feedback.color);
  }

  function update(dt) {
    for (let i = 0; i < LANE_COUNT; i++) {
      state.laneFlash[i] = Math.max(0, state.laneFlash[i] - dt * 5.5);
      state.laneBadFlash[i] = Math.max(0, state.laneBadFlash[i] - dt * 4.5);
    }

    for (let i = state.judgments.length - 1; i >= 0; i--) {
      const j = state.judgments[i];
      j.y -= dt * 42;
      j.alpha -= dt * 1.9;
      if (j.alpha <= 0) {
        state.judgments.splice(i, 1);
      }
    }

    if (state.phase !== "playing") return;

    if (state.useWebAudioMusic && audioCtx && audioCtx.state === "running") {
      // Sample-accurate hardware DAC clock: zero stutter, zero teleporting, zero drift
      state.songTime = Math.max(0, audioCtx.currentTime - state.songStartCtxTime);
    } else if (state.hasCustomAudio && state.gameAudioUrl) {
      // Smooth fallback if Web Audio decoding was unavailable (never stalls on coarse currentTime)
      const startOffsetSec = Math.max(0, state.startFromMs || 0) / 1000;
      state.songTime += dt;
      if (state.songTime >= LEAD_IN_SECONDS && !state.gameAudioStarted) {
        state.gameAudioStarted = true;
        gameAudio.volume = masterVolume;
        gameAudio.muted = !soundEnabled;
        gameAudio.currentTime = startOffsetSec + Math.max(0, state.songTime - LEAD_IN_SECONDS);
        gameAudio.play().catch(() => {});
      } else if (state.gameAudioStarted && !gameAudio.paused && !gameAudio.ended && gameAudio.currentTime > 0) {
        const audioSongTime = LEAD_IN_SECONDS + Math.max(0, gameAudio.currentTime - startOffsetSec);
        const drift = audioSongTime - state.songTime;
        if (Math.abs(drift) > 0.08) {
          state.songTime += drift * 0.1;
        }
      }
    } else {
      state.songTime += dt;
    }

    // Auto-complete held notes once songTime reaches endTime
    for (let i = 0; i < LANE_COUNT; i++) {
      const held = state.holdingByLane[i];
      if (held && held.holding && state.songTime >= held.endTime - 0.02) {
        const feedback = held.holdFeedback || { label: "Идеально", color: "#ffffff" };
        completeNoteHit(held, feedback.label, feedback.color);
        if (state.phase !== "playing") return;
      }
    }

    if (state.allNotesCleared) {
      checkWinCondition();
      return;
    }

    const maxLateSeconds = HIT_WINDOW_MS / 1000;
    for (const note of state.notes) {
      if (note.hit || note.missed || note.holding) continue;
      if (state.songTime - note.startTime > maxLateSeconds) {
        registerMistake(
          note,
          -1,
          `Пропущена нота №${note.id}${layout.isTouch ? "" : ` на линии <strong>${LANE_KEYS[note.lane].label}</strong>`}.`
        );
        if (state.phase !== "playing") return;
      }
    }
  }

  function render() {
    const W = layout.width;
    const H = layout.height;
    const hitLineY = layout.hitLineY;
    const tapTileH = layout.tapTileHeight;
    const holdHeadH = layout.holdHeadHeight;
    const fallSpeed = layout.fallSpeed;
    const laneWidth = W / LANE_COUNT;

    // 1. Pure black track background
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, W, H);

    // Subtle neutral lane press feedback & red error flashes
    for (let i = 0; i < LANE_COUNT; i++) {
      if (state.laneFlash[i] > 0 || state.lanePressed[i]) {
        const alpha = Math.max(state.laneFlash[i] * 0.14, state.lanePressed[i] ? 0.08 : 0);
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.fillRect(i * laneWidth, 0, laneWidth, H);
      }

      if (state.laneBadFlash[i] > 0) {
        ctx.fillStyle = `rgba(220, 38, 38, ${state.laneBadFlash[i] * 0.35})`;
        ctx.fillRect(i * laneWidth, 0, laneWidth, H);
        ctx.fillStyle = `rgba(220, 38, 38, ${state.laneBadFlash[i] * 0.65})`;
        ctx.fillRect(i * laneWidth + 6, hitLineY - tapTileH / 2, laneWidth - 12, tapTileH);
      }

      if (state.phase === "lost" && state.wrongLane === i) {
        ctx.fillStyle = "rgba(220, 38, 38, 0.22)";
        ctx.fillRect(i * laneWidth, 0, laneWidth, H);

        ctx.fillStyle = "#dc2626";
        ctx.fillRect(i * laneWidth + 6, hitLineY - tapTileH / 2, laneWidth - 12, tapTileH);
        ctx.strokeStyle = "#fca5a5";
        ctx.lineWidth = 2;
        ctx.strokeRect(
          i * laneWidth + 7,
          hitLineY - tapTileH / 2 + 1,
          laneWidth - 14,
          tapTileH - 2
        );
      }
    }

    // 2. Neutral hit zone & target line near the bottom
    const tolerancePx = (HIT_WINDOW_MS / 1000) * fallSpeed;
    ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
    ctx.fillRect(0, hitLineY - tapTileH / 2, W, tapTileH);

    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, hitLineY - tolerancePx * 0.5);
    ctx.lineTo(W, hitLineY - tolerancePx * 0.5);
    ctx.moveTo(0, hitLineY + tolerancePx * 0.5);
    ctx.lineTo(W, hitLineY + tolerancePx * 0.5);
    ctx.stroke();
    ctx.restore();

    // Main horizontal target line
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, hitLineY - 1.5, W, 3);

    // 3. Vertical lane dividers
    ctx.strokeStyle = "#262626";
    ctx.lineWidth = 1;
    for (let i = 1; i < LANE_COUNT; i++) {
      ctx.beginPath();
      ctx.moveTo(i * laneWidth + 0.5, 0);
      ctx.lineTo(i * laneWidth + 0.5, H);
      ctx.stroke();
    }

    // 3b. Recorded BPM downbeat horizontal background lines (visual only, no sound in gameplay)
    if (state.bpmBeatTimes.length > 0) {
      ctx.strokeStyle = "#3a3a3a";
      ctx.lineWidth = 1.5;
      for (const beatTime of state.bpmBeatTimes) {
        const y = hitLineY - (beatTime - state.songTime) * fallSpeed;
        if (y < -4 || y > H + 4) continue;
        const lineY = Math.round(y) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, lineY);
        ctx.lineTo(W, lineY);
        ctx.stroke();
      }
    }

    // 4. Falling white rectangular notes (tap & hold)
    const tileMarginX = Math.max(4, Math.round(laneWidth * 0.05));
    const tileWidth = laneWidth - tileMarginX * 2;

    for (const note of state.notes) {
      if (note.hit) continue;

      const headCenterY = hitLineY - (note.startTime - state.songTime) * fallSpeed;
      const x = note.lane * laneWidth + tileMarginX;

      if (!note.isHold) {
        const topY = headCenterY - tapTileH / 2;
        const bottomY = headCenterY + tapTileH / 2;
        if (bottomY < -20 || topY > H + 20) continue;

        if (note.missed) {
          ctx.fillStyle = "#dc2626";
          ctx.fillRect(x, topY, tileWidth, tapTileH);
          ctx.strokeStyle = "#fca5a5";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, topY + 1, tileWidth - 2, tapTileH - 2);
        } else {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x, topY, tileWidth, tapTileH);
          // Crisp dark outer contour so adjacent notes on the same lane never merge
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = 2.5;
          ctx.strokeRect(x + 1.25, topY + 1.25, tileWidth - 2.5, tapTileH - 2.5);
          ctx.strokeStyle = "#666666";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 3.5, topY + 3.5, tileWidth - 7, tapTileH - 7);
        }

        ctx.fillStyle = note.missed ? "rgba(255, 255, 255, 0.75)" : "rgba(0, 0, 0, 0.35)";
        ctx.fillRect(x + 14, headCenterY - 1, Math.max(8, tileWidth - 28), 2);
      } else {
        const tailY = hitLineY - (note.endTime - state.songTime) * fallSpeed;
        const headBottomY = headCenterY + holdHeadH / 2;
        const visibleBottomY = note.holding ? hitLineY : headBottomY;
        const visibleTopY = Math.min(tailY, visibleBottomY - 4);

        if (headBottomY < -20 || visibleTopY > H + 20) continue;

        // Hold body bar extending from tailY to visibleBottomY
        const bodyMargin = Math.max(10, Math.round(tileWidth * 0.15));
        const bodyX = x + bodyMargin;
        const bodyW = Math.max(10, tileWidth - bodyMargin * 2);
        const bodyH = Math.max(4, visibleBottomY - visibleTopY);

        if (note.missed) {
          ctx.fillStyle = "#991b1b";
          ctx.fillRect(bodyX, visibleTopY, bodyW, bodyH);
          ctx.strokeStyle = "#fca5a5";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(bodyX + 0.75, visibleTopY + 0.75, bodyW - 1.5, bodyH - 1.5);
        } else {
          ctx.fillStyle = note.holding ? "#e5e5e5" : "#a3a3a3";
          ctx.fillRect(bodyX, visibleTopY, bodyW, bodyH);
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = 2;
          ctx.strokeRect(bodyX + 1, visibleTopY + 1, Math.max(1, bodyW - 2), Math.max(1, bodyH - 2));
        }

        // Head block aligned at headCenterY (or anchored at hitLineY while holding)
        const headDrawCenterY = note.holding ? hitLineY : headCenterY;
        const headTopY = headDrawCenterY - holdHeadH / 2;

        if (note.missed) {
          ctx.fillStyle = "#dc2626";
          ctx.fillRect(x, headTopY, tileWidth, holdHeadH);
          ctx.strokeStyle = "#fca5a5";
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, headTopY + 1, tileWidth - 2, holdHeadH - 2);
        } else {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x, headTopY, tileWidth, holdHeadH);
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = 2.5;
          ctx.strokeRect(x + 1.25, headTopY + 1.25, tileWidth - 2.5, holdHeadH - 2.5);
          ctx.strokeStyle = "#666666";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 3.5, headTopY + 3.5, tileWidth - 7, holdHeadH - 7);
        }

        ctx.fillStyle = note.missed ? "rgba(255, 255, 255, 0.75)" : "rgba(0, 0, 0, 0.4)";
        ctx.fillRect(x + 14, headDrawCenterY - 1, Math.max(8, tileWidth - 28), 2);
      }
    }

    // 5. Bottom key labels bar (desktop keyboard mode only; hidden on touch/phones)
    if (!layout.isTouch) {
      const footerTop = hitLineY + tapTileH / 2 + 8;
      const footerHeight = Math.max(44, H - footerTop);
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, footerTop, W, footerHeight);

      ctx.fillStyle = "#333333";
      ctx.fillRect(0, footerTop, W, 1);

      for (let i = 0; i < LANE_COUNT; i++) {
        const cx = i * laneWidth + laneWidth / 2;
        const cy = footerTop + footerHeight / 2;
        const isErrorLane =
          (state.phase === "lost" &&
            (state.wrongLane === i || (state.missedNote && state.missedNote.lane === i))) ||
          state.laneBadFlash[i] > 0.25;
        const isActive = state.lanePressed[i] || state.laneFlash[i] > 0.3;

        ctx.fillStyle = isErrorLane ? "#dc2626" : isActive ? "#ffffff" : "#0a0a0a";
        ctx.fillRect(cx - 21, cy - 19, 42, 38);

        ctx.strokeStyle = isErrorLane ? "#fca5a5" : isActive ? "#ffffff" : "#525252";
        ctx.lineWidth = isErrorLane ? 1.5 : 1;
        ctx.strokeRect(cx - 20.5, cy - 18.5, 41, 37);

        ctx.fillStyle = isErrorLane ? "#ffffff" : isActive ? "#000000" : "#ffffff";
        ctx.font = "600 17px 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(LANE_KEYS[i].label, cx, cy + 1);
      }
    }

    // 5b. Minimal 3-lives indicator (top-right) & translucent note counter (top-left) while playing
    if (state.phase === "playing") {
      drawNoteCounter();

      const boxSize = 11;
      const gap = 6;
      const totalW = MAX_LIVES * boxSize + (MAX_LIVES - 1) * gap;
      const startX = W - totalW - 14;
      const startY = 14;
      for (let i = 0; i < MAX_LIVES; i++) {
        const lx = startX + i * (boxSize + gap);
        if (i < state.lives) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(lx, startY, boxSize, boxSize);
        } else {
          ctx.fillStyle = "#000000";
          ctx.fillRect(lx, startY, boxSize, boxSize);
          ctx.strokeStyle = "#404040";
          ctx.lineWidth = 1;
          ctx.strokeRect(lx + 0.5, startY + 0.5, boxSize - 1, boxSize - 1);
        }
      }
    }

    // 6. Floating hit judgments (drawn from pre-rendered sprites for zero text-rasterization lag on iOS)
    if (state.judgments.length > 0) {
      for (const j of state.judgments) {
        const sprite = getJudgmentSprite(j.text, j.color);
        ctx.globalAlpha = Math.max(0, j.alpha);
        ctx.drawImage(
          sprite.canvas,
          j.x - sprite.width / 2,
          j.y - sprite.height / 2,
          sprite.width,
          sprite.height
        );
      }
      ctx.globalAlpha = 1;
    }
  }

  function gameLoop(nowMs) {
    if (!state.lastFrameMs) state.lastFrameMs = nowMs;
    const dt = Math.min(0.05, Math.max(0, (nowMs - state.lastFrameMs) / 1000));
    state.lastFrameMs = nowMs;

    update(dt);
    render();

    state.rafId = requestAnimationFrame(gameLoop);
  }

  function applyAdminUi() {
    songsMenuBtn.classList.toggle("hidden", !isAdmin);
    openEditorBtn.classList.toggle("hidden", !isAdmin);
    songsIoRowEl.classList.toggle("hidden", !isAdmin);
    newSongFromMenuBtn.classList.toggle("hidden", !isAdmin);

    adminLoginRowEl.classList.toggle("hidden", isAdmin);
    adminActiveRowEl.classList.toggle("hidden", !isAdmin);

    if (!isAdmin) {
      if (window.PianoEditor.isOpen()) {
        closeEditorView();
      }
      if (state.mode === "random") {
        state.mode = "custom";
        state.activeCustomSongId = null;
        resetGameState();
      }
    }

    syncCurrentSongHeader();
    if (!songsOverlayEl.classList.contains("hidden")) {
      renderSongsMenu();
    }
  }

  async function tryAdminLogin() {
    const entered = (adminPasswordInput.value || "").trim();
    if (!entered) {
      adminStatusEl.textContent = "Введите пароль.";
      adminStatusEl.classList.remove("hidden");
      return;
    }
    const digest = await hashAdminInput(entered);
    if (digest === ADMIN_PASS_SHA256) {
      isAdmin = true;
      adminPasswordInput.value = "";
      adminStatusEl.textContent = "Доступны редактор, импорт/экспорт и случайная песня.";
      adminStatusEl.classList.remove("hidden");
      applyAdminUi();
    } else {
      adminStatusEl.textContent = "Неверный пароль.";
      adminStatusEl.classList.remove("hidden");
    }
  }

  // Song Menu UI
  function renderSongsMenu() {
    const customSongs = window.PianoSongs.loadCustomSongs();
    songsListEl.innerHTML = "";

    const canClose = state.phase === "won" || state.phase === "lost";
    if (songsHeaderRowEl) {
      songsHeaderRowEl.classList.toggle("hidden", !canClose);
    }

    // Built-in Random 50-note song row (Admin Mode only for testing)
    if (isAdmin) {
      const randomStars = window.PianoSongs.getSongStars("random");
      const randomRow = document.createElement("div");
      randomRow.className = `song-row ${state.mode === "random" ? "active" : ""}`;
      randomRow.innerHTML = `
        <div class="song-info">
          <div class="song-title-row">
            <div class="song-title">Случайная песня (тест)</div>
            <span class="song-stars ${randomStars === 0 ? "empty" : ""}">${window.PianoSongs.formatStarsText(randomStars)}</span>
          </div>
          <div class="song-meta">50 нот · случайные дорожки и ритм</div>
        </div>
        <div class="song-row-actions">
          <button class="btn btn-secondary btn-compact" type="button" data-action="play-random">Играть</button>
        </div>
      `;
      const playRandomBtn = randomRow.querySelector('[data-action="play-random"]');
      if (playRandomBtn) {
        playRandomBtn.addEventListener("click", () => {
          state.mode = "random";
          state.activeCustomSongId = null;
          startGame({ startFromMs: 0 });
        });
      }
      songsListEl.appendChild(randomRow);
    }

    if (customSongs.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "songs-empty";
      emptyEl.textContent = isLoadingBuiltinSongs
        ? "Загрузка песен..."
        : isAdmin
          ? "Сохранённых песен пока нет. Создайте песню в редакторе."
          : "Нет доступных песен.";
      songsListEl.appendChild(emptyEl);
      return;
    }

    for (const song of customSongs) {
      const isCurrent = state.mode === "custom" && state.activeCustomSongId === song.id;
      const row = document.createElement("div");
      row.className = `song-row ${isCurrent ? "active" : ""} ${isAdmin ? "song-row-admin" : ""}`;

      const info = document.createElement("div");
      info.className = "song-info";

      const titleRow = document.createElement("div");
      titleRow.className = "song-title-row";

      const title = document.createElement("div");
      title.className = "song-title";
      title.textContent = song.name;

      const starsCount = window.PianoSongs.getSongStars(song.id);
      const starsEl = document.createElement("span");
      starsEl.className = `song-stars ${starsCount === 0 ? "empty" : ""}`;
      starsEl.textContent = window.PianoSongs.formatStarsText(starsCount);

      titleRow.appendChild(title);
      titleRow.appendChild(starsEl);

      const meta = document.createElement("div");
      meta.className = "song-meta";
      const durText = window.PianoSongs.formatDurationSeconds(song.notes, song.audioDurationMs);
      if (isAdmin) {
        const laneModeLabel = song.laneMode === "random" ? "случ. дорожки" : "4 клавиши";
        const audioLabel = song.hasAudio && song.audioFileName ? ` · аудио: ${song.audioFileName}` : "";
        meta.textContent = `${song.notes.length} нот · ${laneModeLabel} · ${durText}${audioLabel}`;
      } else {
        meta.textContent = `${song.notes.length} нот · ${durText}`;
      }

      info.appendChild(titleRow);
      info.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "song-row-actions";

      const playBtn = document.createElement("button");
      playBtn.className = "btn btn-secondary btn-compact";
      playBtn.type = "button";
      playBtn.textContent = "Играть";
      playBtn.addEventListener("click", () => {
        selectCustomSongAndPlay(song.id);
      });
      actions.appendChild(playBtn);

      if (isAdmin) {
        const editBtn = document.createElement("button");
        editBtn.className = "btn btn-secondary btn-compact";
        editBtn.type = "button";
        editBtn.textContent = "Изм.";
        editBtn.addEventListener("click", () => {
          openEditorForSong(song);
        });

        const exportBtn = document.createElement("button");
        exportBtn.className = "btn btn-secondary btn-compact";
        exportBtn.type = "button";
        exportBtn.textContent = "Эксп.";
        exportBtn.title = "Экспортировать песню в .json";
        exportBtn.addEventListener("click", async () => {
          exportBtn.disabled = true;
          try {
            const payload = await window.PianoSongs.exportSongsToPayload([song.id]);
            const safeName = song.name.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 40) || "song";
            downloadJsonFile(payload, `${safeName}.json`);
          } finally {
            exportBtn.disabled = false;
          }
        });

        const delBtn = document.createElement("button");
        delBtn.className = "btn btn-secondary btn-compact";
        delBtn.type = "button";
        delBtn.textContent = "Удалить";
        delBtn.addEventListener("click", () => {
          window.PianoSongs.deleteCustomSong(song.id);
          if (state.mode === "custom" && state.activeCustomSongId === song.id) {
            state.activeCustomSongId = null;
            resetGameState();
          }
          renderSongsMenu();
        });

        actions.appendChild(editBtn);
        actions.appendChild(exportBtn);
        actions.appendChild(delBtn);
      }

      row.appendChild(info);
      row.appendChild(actions);
      songsListEl.appendChild(row);
    }
  }

  function selectCustomSongAndPlay(songId) {
    state.mode = "custom";
    state.activeCustomSongId = songId;
    startGame({ startFromMs: 0 });
  }

  function syncKeybindDisplays() {
    // Key hints are configured in Settings and shown on the canvas footer on desktop
  }

  function renderKeybindSlots() {
    keybindSlotsEl.innerHTML = "";
    for (let i = 0; i < LANE_COUNT; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `keybind-slot ${listeningLaneIndex === i ? "listening" : ""}`;
      btn.dataset.lane = String(i);
      btn.innerHTML = `
        <span class="keybind-slot-lane">Линия ${i + 1}</span>
        <span class="keybind-slot-key">${listeningLaneIndex === i ? "..." : escapeHtml(LANE_KEYS[i].label)}</span>
      `;
      btn.addEventListener("click", () => {
        listeningLaneIndex = i;
        keybindStatusEl.textContent = `Нажмите любую клавишу для Линии ${i + 1} (Esc — отмена)...`;
        renderKeybindSlots();
      });
      keybindSlotsEl.appendChild(btn);
    }
  }

  function openSettingsMenu() {
    if (window.PianoEditor.isOpen()) {
      closeEditorView();
    }
    stopAllHeldVoices();
    stopGameAudio();
    if (state.phase === "playing") {
      state.phase = "idle";
      setPlayingUi(false);
      resetGameState();
    }
    closeSongsMenu();
    listeningLaneIndex = -1;
    keybindStatusEl.textContent = "Нажмите на нужную линию, затем нажмите любую клавишу (Esc — отмена).";
    adminStatusEl.textContent = "";
    adminStatusEl.classList.add("hidden");
    adminPasswordInput.value = "";
    renderKeybindSlots();
    applyAdminUi();
    settingsOverlayEl.classList.remove("hidden");
    syncTelegramBackButton();
  }

  function closeSettingsMenu({ reopenSongsIfIdle = false } = {}) {
    listeningLaneIndex = -1;
    settingsOverlayEl.classList.add("hidden");
    if (
      reopenSongsIfIdle &&
      state.phase === "idle" &&
      overlayEl.classList.contains("hidden") &&
      songsOverlayEl.classList.contains("hidden") &&
      !window.PianoEditor.isOpen()
    ) {
      openSongsMenu();
    }
    syncTelegramBackButton();
  }

  function openSongsMenu() {
    if (window.PianoEditor.isOpen()) {
      closeEditorView();
    }
    listeningLaneIndex = -1;
    settingsOverlayEl.classList.add("hidden");
    stopAllHeldVoices();
    stopGameAudio();
    if (state.phase === "playing") {
      state.phase = "idle";
      setPlayingUi(false);
      resetGameState();
    }
    songsMenuSubtextEl.textContent = "";
    songsMenuSubtextEl.classList.add("hidden");
    renderSongsMenu();
    songsOverlayEl.classList.remove("hidden");
    syncTelegramBackButton();
  }

  function closeSongsMenu() {
    songsOverlayEl.classList.add("hidden");
    syncTelegramBackButton();
  }

  // View switching: Game <-> Rhythm Editor (Admin Mode only)
  function openEditorForSong(song) {
    if (!isAdmin) return;
    closeSongsMenu();
    listeningLaneIndex = -1;
    settingsOverlayEl.classList.add("hidden");
    hideOverlay();
    stopAllHeldVoices();
    clearGameAudio();
    state.phase = "idle";
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }

    appRootEl.classList.add("editor-open");
    gameViewEl.classList.add("hidden");
    editorViewEl.classList.remove("hidden");

    window.PianoEditor.open(song, {
      isSoundEnabled: () => soundEnabled,
      getLaneKeys: () => LANE_KEYS,
      onSave: (savedSong) => {
        state.mode = "custom";
        state.activeCustomSongId = savedSong.id;
        syncCurrentSongHeader();
      },
      onSaveAndPlay: (savedSong) => {
        state.mode = "custom";
        state.activeCustomSongId = savedSong.id;
        closeEditorView(false);
        startGame({ startFromMs: 0 });
      },
      onPlayFromCursor: (savedSong, cursorMs) => {
        state.mode = "custom";
        state.activeCustomSongId = savedSong.id;
        closeEditorView(false);
        startGame({ startFromMs: cursorMs });
      },
      onBack: () => {
        closeEditorView(true);
      },
    });
  }

  function closeEditorView(showSongs = true) {
    window.PianoEditor.close();
    editorViewEl.classList.add("hidden");
    gameViewEl.classList.remove("hidden");
    appRootEl.classList.remove("editor-open");

    setPlayingUi(false);
    resetGameState();
    if (showSongs) {
      hideOverlay();
      openSongsMenu();
    }
    if (!state.rafId) {
      state.lastFrameMs = 0;
      state.rafId = requestAnimationFrame(gameLoop);
    }
  }

  function syncLanePressedState(lane) {
    let anyPointer = false;
    for (const pLane of state.pointerLaneById.values()) {
      if (pLane === lane) {
        anyPointer = true;
        break;
      }
    }
    state.lanePressed[lane] = state.keyPressed[lane] || anyPointer;
  }

  function resolveLaneFromKeyEvent(event) {
    return LANE_KEYS.findIndex((k) => k.code === event.code);
  }

  // Global keyboard controls for Game View
  window.addEventListener("keydown", (event) => {
    if (window.PianoEditor.isOpen()) return;

    if (!settingsOverlayEl.classList.contains("hidden")) {
      const inPasswordInput = document.activeElement === adminPasswordInput;
      if (event.code === "Escape") {
        event.preventDefault();
        if (listeningLaneIndex !== -1) {
          listeningLaneIndex = -1;
          keybindStatusEl.textContent = "Назначение отменено. Выберите линию или закройте окно.";
          renderKeybindSlots();
        } else {
          closeSettingsMenu({ reopenSongsIfIdle: true });
        }
        return;
      }

      if (inPasswordInput) {
        if (event.code === "Enter") {
          event.preventDefault();
          tryAdminLogin();
        }
        return;
      }

      if (listeningLaneIndex !== -1 && event.code) {
        event.preventDefault();
        const newCode = event.code;
        const existingIdx = LANE_KEYS.findIndex((k) => k.code === newCode);
        if (existingIdx !== -1 && existingIdx !== listeningLaneIndex) {
          const prev = LANE_KEYS[listeningLaneIndex];
          LANE_KEYS[listeningLaneIndex] = LANE_KEYS[existingIdx];
          LANE_KEYS[existingIdx] = prev;
        } else {
          LANE_KEYS[listeningLaneIndex] = {
            code: newCode,
            label: formatKeyCodeLabel(newCode),
          };
        }
        saveLaneKeys(LANE_KEYS);
        const boundLane = listeningLaneIndex + 1;
        const boundLabel = LANE_KEYS[listeningLaneIndex].label;
        listeningLaneIndex = -1;
        keybindStatusEl.textContent = `Линия ${boundLane} назначена на клавишу ${boundLabel}.`;
        renderKeybindSlots();
        syncKeybindDisplays();
      }
      return;
    }

    if (!songsOverlayEl.classList.contains("hidden")) {
      if (event.code === "Escape" && songsHeaderRowEl && !songsHeaderRowEl.classList.contains("hidden")) {
        closeSongsMenu();
      }
      return;
    }

    if (event.code === "Escape" && state.phase === "playing") {
      event.preventDefault();
      hideOverlay();
      openSongsMenu();
      return;
    }

    if (event.code === "Space" || event.code === "Enter") {
      if ((state.phase === "won" || state.phase === "lost") && !overlayEl.classList.contains("hidden")) {
        event.preventDefault();
        startGame();
        return;
      }
    }

    if (event.code === "KeyR" && (state.phase === "won" || state.phase === "lost")) {
      startGame();
      return;
    }

    const lane = resolveLaneFromKeyEvent(event);
    if (lane === -1) return;

    event.preventDefault();
    if (event.repeat) return;

    state.keyPressed[lane] = true;
    syncLanePressedState(lane);
    handleLanePress(lane);
  });

  window.addEventListener("keyup", (event) => {
    if (window.PianoEditor.isOpen()) return;
    const lane = resolveLaneFromKeyEvent(event);
    if (lane !== -1) {
      state.keyPressed[lane] = false;
      syncLanePressedState(lane);
      if (!state.lanePressed[lane]) {
        handleLaneRelease(lane);
      }
    }
  });

  canvas.addEventListener("pointerdown", (event) => {
    if (state.phase !== "playing") return;
    event.preventDefault();
    const relX = event.clientX - layout.left;
    const lane = Math.max(0, Math.min(LANE_COUNT - 1, Math.floor((relX / layout.width) * LANE_COUNT)));
    state.pointerLaneById.set(event.pointerId, lane);
    syncLanePressedState(lane);
    handleLanePress(lane);
  });

  function releasePointer(event) {
    if (window.PianoEditor.isOpen()) return;
    if (!state.pointerLaneById.has(event.pointerId)) return;
    const lane = state.pointerLaneById.get(event.pointerId);
    state.pointerLaneById.delete(event.pointerId);
    syncLanePressedState(lane);
    if (!state.lanePressed[lane]) {
      handleLaneRelease(lane);
    }
  }

  window.addEventListener("pointerup", releasePointer);
  window.addEventListener("pointercancel", releasePointer);

  window.addEventListener("blur", () => {
    if (window.PianoEditor.isOpen()) return;
    for (let i = 0; i < LANE_COUNT; i++) {
      const wasPressed = state.lanePressed[i];
      state.keyPressed[i] = false;
      state.lanePressed[i] = false;
      if (wasPressed) {
        handleLaneRelease(i);
      }
    }
    state.pointerLaneById.clear();
  });

  // Buttons
  startBtn.addEventListener("click", () => {
    startGame();
  });

  songsMenuBtn.addEventListener("click", () => {
    openSongsMenu();
  });

  modalSongsBtn.addEventListener("click", () => {
    openSongsMenu();
  });

  closeSongsBtn.addEventListener("click", () => {
    closeSongsMenu();
  });

  settingsMenuBtn.addEventListener("click", () => {
    openSettingsMenu();
  });

  closeSettingsBtn.addEventListener("click", () => {
    closeSettingsMenu({ reopenSongsIfIdle: true });
  });

  if (volumeSliderEl) {
    volumeSliderEl.addEventListener("input", () => {
      setMasterVolume((Number(volumeSliderEl.value) || 0) / 100);
    });
  }

  adminLoginBtn.addEventListener("click", () => {
    tryAdminLogin();
  });

  adminLogoutBtn.addEventListener("click", () => {
    isAdmin = false;
    adminStatusEl.textContent = "Вы вышли из режима админа.";
    adminStatusEl.classList.remove("hidden");
    applyAdminUi();
  });

  resetKeysBtn.addEventListener("click", () => {
    LANE_KEYS = DEFAULT_KEY_CODES.map((code) => ({
      code,
      label: formatKeyCodeLabel(code),
    }));
    listeningLaneIndex = -1;
    saveLaneKeys(LANE_KEYS);
    keybindStatusEl.textContent = "Клавиши сброшены на F, G, H, J.";
    renderKeybindSlots();
    syncKeybindDisplays();
  });

  function downloadJsonFile(data, filename) {
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  importSongsBtn.addEventListener("click", () => {
    importSongsInput.click();
  });

  importSongsInput.addEventListener("change", async () => {
    const file = importSongsInput.files && importSongsInput.files[0];
    importSongsInput.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const count = await window.PianoSongs.importSongsFromPayload(payload, { skipExisting: false });
      renderSongsMenu();
      songsMenuSubtextEl.textContent =
        count > 0
          ? `Импортировано песен: ${count}.`
          : "В выбранном файле не найдено песен.";
      songsMenuSubtextEl.classList.remove("hidden");
    } catch {
      songsMenuSubtextEl.textContent = "Ошибка чтения файла .json.";
      songsMenuSubtextEl.classList.remove("hidden");
    }
  });

  exportAllSongsBtn.addEventListener("click", async () => {
    const customSongs = window.PianoSongs.loadCustomSongs();
    if (customSongs.length === 0) {
      songsMenuSubtextEl.textContent = "Нет сохранённых песен для экспорта.";
      songsMenuSubtextEl.classList.remove("hidden");
      return;
    }
    exportAllSongsBtn.disabled = true;
    try {
      const payload = await window.PianoSongs.exportSongsToPayload();
      downloadJsonFile(payload, "builtin_songs.json");
      songsMenuSubtextEl.textContent =
        "Скачан файл builtin_songs.json — загрузите его в корень репозитория GitHub рядом с index.html.";
      songsMenuSubtextEl.classList.remove("hidden");
    } catch {
      songsMenuSubtextEl.textContent = "Не удалось экспортировать песни.";
      songsMenuSubtextEl.classList.remove("hidden");
    } finally {
      exportAllSongsBtn.disabled = false;
    }
  });

  newSongFromMenuBtn.addEventListener("click", () => {
    openEditorForSong(null);
  });

  openEditorBtn.addEventListener("click", () => {
    if (!isAdmin) return;
    if (state.mode === "custom" && state.activeCustomSongId) {
      const current = window.PianoSongs.getCustomSongById(state.activeCustomSongId);
      openEditorForSong(current);
    } else {
      openEditorForSong(null);
    }
  });

  window.addEventListener("resize", () => {
    if (!window.PianoEditor.isOpen()) {
      updateCanvasLayout();
      syncKeybindDisplays();
    }
  });

  // Initial render: always start in User Mode showing the Song Menu directly
  initTelegramWebApp();
  setMasterVolume(masterVolume);
  state.mode = "custom";
  state.activeCustomSongId = null;
  updateCanvasLayout();
  applyAdminUi();
  resetGameState();
  hideOverlay();
  openSongsMenu();
  syncTelegramBackButton();
  state.rafId = requestAnimationFrame(gameLoop);

  // Auto-load songs bundled in builtin_songs.json (e.g. on GitHub Pages)
  window.PianoSongs.loadBuiltinSongsFromServer()
    .catch(() => 0)
    .finally(() => {
      isLoadingBuiltinSongs = false;
      syncCurrentSongHeader();
      if (!songsOverlayEl.classList.contains("hidden")) {
        renderSongsMenu();
      }
    });
})();
