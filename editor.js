(() => {
  "use strict";

  const LANE_COUNT = 4;
  const CANVAS_WIDTH = 880;
  const CANVAS_HEIGHT = 236;
  const LANE_LABEL_WIDTH = 44;
  const TIMELINE_WIDTH = CANVAS_WIDTH - LANE_LABEL_WIDTH;
  const RULER_HEIGHT = 28;
  const TRACK_TOP = 34;
  const LANE_ROW_HEIGHT = 46;
  const TRACK_BOTTOM = TRACK_TOP + LANE_COUNT * LANE_ROW_HEIGHT;
  const TRACK_HEIGHT = TRACK_BOTTOM - TRACK_TOP;
  const EDGE_GRIP_PX = 7;
  const MIN_DURATION_MS = 60;
  const DEFAULT_LANE_KEYS = [
    { code: "KeyF", label: "F" },
    { code: "KeyG", label: "G" },
    { code: "KeyH", label: "H" },
    { code: "KeyJ", label: "J" },
  ];
  const LANE_TONE_HZ = [261.63, 329.63, 392.0, 523.25];
  const LANE_PREVIEW_HZ = [329.63, 392.0, 440.0, 523.25];

  // DOM
  const songNameInput = document.getElementById("editor-song-name");
  const laneModeSelect = document.getElementById("editor-lane-mode");
  const saveBtn = document.getElementById("editor-save-btn");
  const savePlayBtn = document.getElementById("editor-save-play-btn");
  const backBtn = document.getElementById("editor-back-btn");

  const audioInput = document.getElementById("editor-audio-input");
  const audioBtn = document.getElementById("editor-audio-btn");
  const audioRemoveBtn = document.getElementById("editor-audio-remove-btn");
  const audioStatusEl = document.getElementById("editor-audio-status");

  // BPM & cursor DOM
  const bpmRecordToggleBtn = document.getElementById("bpm-record-toggle-btn");
  const bpmRecordPadBtn = document.getElementById("bpm-record-pad-btn");
  const clearBpmBeatsBtn = document.getElementById("clear-bpm-beats-btn");
  const bpmRecordStatusEl = document.getElementById("bpm-record-status");
  const bpmCursorInput = document.getElementById("bpm-cursor-input");
  const cursorZeroBtn = document.getElementById("cursor-zero-btn");

  // Note recording DOM
  const recordToggleBtn = document.getElementById("record-toggle-btn");
  const recordPadsGridEl = document.getElementById("record-pads-grid");
  const recordPadBtns = Array.from(document.querySelectorAll(".btn-record-pad-lane"));
  const recordStatusEl = document.getElementById("record-status");

  // Timeline & snap DOM
  const previewMetronomeCb = document.getElementById("preview-metronome-cb");
  const previewToggleBtn = document.getElementById("preview-toggle-btn");
  const playFromCursorBtn = document.getElementById("play-from-cursor-btn");
  const undoBtn = document.getElementById("undo-btn");
  const snapSelect = document.getElementById("snap-select");
  const quantizeNotesBtn = document.getElementById("quantize-notes-btn");

  const editorCanvas = document.getElementById("editor-canvas");
  const ctx = editorCanvas.getContext("2d");
  const scrollRange = document.getElementById("timeline-scroll");

  const editorState = {
    isOpen: false,
    songId: null,
    laneMode: "fixed", // "fixed" | "random"
    notes: [], // Array of { uid, lane, startMs, durationMs }
    bpmBeats: [], // Array of { uid, timeMs } — first beat of each measure, zero length
    nextUid: 1,
    selectedNoteUids: new Set(),
    selectedBeatUids: new Set(),
    lastSelectedKind: "note", // "note" | "beat"
    undoStack: [],
    clipboardNotes: [],
    clipboardBeats: [],
    clipboardKind: "note", // "note" | "beat"

    // Audio file state
    audioElement: new Audio(),
    audioObjectUrl: null,
    audioFileName: null,
    audioDurationMs: 0,
    pendingAudioOp: null,
    waveformPeaks: null, // Float32Array of normalized 0..1 peak amplitudes
    waveformBinsPerSec: 250,

    // Timeline view
    pxPerSec: 160,
    scrollMs: 0,
    cursorMs: 0,
    snapMode: { type: "none" }, // { type: "none" } | { type: "ms", stepMs } | { type: "bpm", division }

    // Drag interaction
    drag: null,

    // Live BPM recording (first beat of each measure, punch-in capable)
    bpmRecordPhase: "idle", // "idle" | "armed" | "recording"
    bpmRecOriginPerfMs: 0,
    bpmRecStartMs: 0,
    bpmRecCurrentMs: 0,
    bpmSessionBeatUids: new Set(),
    bpmBeatFlashes: new Map(), // uid -> 0..1
    lastTickPerfMs: 0,

    // Live 4-key note recording (polyphonic, punch-in capable)
    recordPhase: "idle", // "idle" | "armed" | "recording"
    recOriginPerfMs: 0,
    recOffsetMs: 0,
    recActiveNotes: [null, null, null, null],
    recSessionNoteUids: new Set(),
    recVoices: [null, null, null, null],
    recPointerLaneById: new Map(),
    lastMetronomeScanMs: -1,

    // Preview playback
    previewing: false,
    previewOriginPerfMs: 0,
    previewTimeMs: 0,
    previewPlayedUids: new Set(),
    lastPreviewMetronomeScanMs: -1,

    audioCtx: null,
    rafId: null,
    callbacks: {
      onSave: null,
      onSaveAndPlay: null,
      onPlayFromCursor: null,
      onBack: null,
      isSoundEnabled: () => true,
      getLaneKeys: () => DEFAULT_LANE_KEYS,
    },
  };

  function getLaneKeys() {
    const keys =
      editorState.callbacks && typeof editorState.callbacks.getLaneKeys === "function"
        ? editorState.callbacks.getLaneKeys()
        : null;
    if (Array.isArray(keys) && keys.length === LANE_COUNT) {
      return keys;
    }
    return DEFAULT_LANE_KEYS;
  }

  function escapeHtmlText(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function syncEditorKeyLabels() {
    const keys = getLaneKeys();
    for (let i = 0; i < LANE_COUNT; i++) {
      const label = keys[i] ? keys[i].label : String(i + 1);
      if (recordPadBtns[i]) {
        recordPadBtns[i].textContent = `${i + 1} · ${label}`;
      }
    }
  }

  function laneRect(lane) {
    const clamped = Math.max(0, Math.min(LANE_COUNT - 1, lane | 0));
    const visualRow = LANE_COUNT - 1 - clamped; // 0 (F) at bottom -> 3 (J) at top
    const rowTop = TRACK_TOP + visualRow * LANE_ROW_HEIGHT;
    return {
      rowTop,
      rowHeight: LANE_ROW_HEIGHT,
      noteY: rowTop + 7,
      noteH: LANE_ROW_HEIGHT - 14,
    };
  }

  function yToLane(y) {
    const visualRow = Math.max(
      0,
      Math.min(LANE_COUNT - 1, Math.floor((y - TRACK_TOP) / LANE_ROW_HEIGHT))
    );
    return LANE_COUNT - 1 - visualRow;
  }

  function clearEditorAudioElement() {
    editorState.audioElement.pause();
    editorState.audioElement.removeAttribute("src");
    editorState.audioElement.load();
    if (editorState.audioObjectUrl) {
      URL.revokeObjectURL(editorState.audioObjectUrl);
      editorState.audioObjectUrl = null;
    }
    editorState.audioFileName = null;
    editorState.audioDurationMs = 0;
    editorState.waveformPeaks = null;
    audioStatusEl.textContent = "Аудиофайл не выбран";
    audioRemoveBtn.disabled = true;
  }

  function decodeAudioCompat(ac, arrayBuffer) {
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

  async function buildWaveformFromBlob(blob, url) {
    if (!blob || typeof blob.arrayBuffer !== "function") return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;

    let tempCtx = null;
    try {
      const ac = editorState.audioCtx || (tempCtx = new AC());
      const arrayBuf = await blob.arrayBuffer();
      if (editorState.audioObjectUrl !== url) return;

      const audioBuffer = await decodeAudioCompat(ac, arrayBuf.slice(0));
      if (editorState.audioObjectUrl !== url) return;

      const binsPerSec = editorState.waveformBinsPerSec;
      const totalBins = Math.max(1, Math.ceil(audioBuffer.duration * binsPerSec));
      const peaks = new Float32Array(totalBins);
      const sampleRate = audioBuffer.sampleRate;
      const samplesPerBin = sampleRate / binsPerSec;
      const numChannels = Math.min(2, audioBuffer.numberOfChannels);
      const channels = [];
      for (let c = 0; c < numChannels; c++) {
        channels.push(audioBuffer.getChannelData(c));
      }

      let maxPeak = 0;
      const totalSamples = audioBuffer.length;
      for (let b = 0; b < totalBins; b++) {
        const startIdx = Math.floor(b * samplesPerBin);
        const endIdx = Math.min(totalSamples, Math.max(startIdx + 1, Math.floor((b + 1) * samplesPerBin)));
        const step = Math.max(1, Math.floor((endIdx - startIdx) / 64));
        let peak = 0;
        for (let s = startIdx; s < endIdx; s += step) {
          for (let c = 0; c < numChannels; c++) {
            const v = Math.abs(channels[c][s]);
            if (v > peak) peak = v;
          }
        }
        peaks[b] = peak;
        if (peak > maxPeak) maxPeak = peak;
      }

      if (maxPeak > 0.0001) {
        const inv = 1 / maxPeak;
        for (let b = 0; b < totalBins; b++) {
          peaks[b] *= inv;
        }
      }

      if (editorState.audioObjectUrl === url) {
        editorState.waveformPeaks = peaks;
      }
    } catch {
      // Ignore waveform decode errors cleanly
    } finally {
      if (tempCtx && typeof tempCtx.close === "function") {
        tempCtx.close().catch(() => {});
      }
    }
  }

  function readAudioDurationMs(url) {
    return new Promise((resolve) => {
      const probe = new Audio();
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        const ms = Number.isFinite(probe.duration) ? Math.round(probe.duration * 1000) : 0;
        resolve(ms);
      };
      probe.onerror = () => resolve(0);
      probe.src = url;
    });
  }

  async function loadEditorAudioBlob(blob, fileName, knownDurationMs = 0) {
    clearEditorAudioElement();
    const url = URL.createObjectURL(blob);
    editorState.audioObjectUrl = url;
    editorState.audioFileName = fileName || "audio";
    editorState.audioElement.src = url;
    editorState.audioElement.preload = "auto";

    let durationMs = knownDurationMs;
    if (!durationMs) {
      durationMs = await readAudioDurationMs(url);
    }
    if (editorState.audioObjectUrl !== url) return 0;

    editorState.audioDurationMs = durationMs;
    const durSuffix = durationMs > 0 ? ` (${(durationMs / 1000).toFixed(1)} с)` : "";
    audioStatusEl.textContent = `${editorState.audioFileName}${durSuffix}`;
    audioRemoveBtn.disabled = false;
    updateScrollBounds();
    buildWaveformFromBlob(blob, url);
    return durationMs;
  }

  editorState.audioElement.addEventListener("ended", () => {
    if (editorState.bpmRecordPhase === "recording") {
      stopBpmRecording();
    } else if (editorState.recordPhase === "recording") {
      stopRecording();
    } else if (editorState.previewing) {
      stopPreview();
    }
  });

  function ensureAudioContext() {
    if (!editorState.callbacks.isSoundEnabled()) return null;
    if (!editorState.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) editorState.audioCtx = new AC();
    }
    if (editorState.audioCtx && editorState.audioCtx.state === "suspended") {
      editorState.audioCtx.resume().catch(() => {});
    }
    return editorState.audioCtx;
  }

  function playMetronomeClick(accent = true) {
    const ac = ensureAudioContext();
    if (!ac) return;

    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(accent ? 1150 : 780, now);
    osc.frequency.exponentialRampToValueAtTime(accent ? 700 : 500, now + 0.032);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(accent ? 0.28 : 0.16, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);

    osc.connect(gain);
    gain.connect(ac.destination);

    osc.start(now);
    osc.stop(now + 0.045);
  }

  function startNeutralTone(lane = 0) {
    const ac = ensureAudioContext();
    if (!ac) return null;
    const now = ac.currentTime;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(LANE_TONE_HZ[lane] || 261.63, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.01);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    return { osc, gain, ac };
  }

  function stopNeutralTone(voice) {
    if (!voice) return;
    const { osc, gain, ac } = voice;
    const now = ac.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(0.001, gain.gain.value), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
      osc.stop(now + 0.05);
    } catch {
      // ignore if already stopped
    }
  }

  function stopAllRecVoices() {
    for (let i = 0; i < LANE_COUNT; i++) {
      if (editorState.recVoices[i]) {
        stopNeutralTone(editorState.recVoices[i]);
        editorState.recVoices[i] = null;
      }
    }
  }

  // Distinct crisp note sound for timeline preview (clearly different from 1150 Hz metronome click)
  function playPreviewNoteSound(durationMs, lane = 0) {
    const ac = ensureAudioContext();
    if (!ac) return;
    const durSec = Math.max(0.075, Math.min(1.6, durationMs / 1000));
    const now = ac.currentTime;
    const baseFreq = LANE_PREVIEW_HZ[lane] || 440;

    // Snappy percussive pluck + clean mid-tone sustain so note onset is unmistakable over music
    const osc = ac.createOscillator();
    const harm = ac.createOscillator();
    const gain = ac.createGain();
    const harmGain = ac.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(baseFreq, now);

    harm.type = "sine";
    harm.frequency.setValueAtTime(baseFreq * 2, now);
    harmGain.gain.setValueAtTime(0.14, now);
    harmGain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.05);
    if (durSec > 0.12) {
      gain.gain.setValueAtTime(0.11, now + durSec - 0.04);
    }
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    osc.connect(gain);
    harm.connect(harmGain);
    harmGain.connect(gain);
    gain.connect(ac.destination);

    osc.start(now);
    harm.start(now);
    osc.stop(now + durSec + 0.02);
    harm.stop(now + 0.08);
  }

  function makeEditorNotes(rawNotes) {
    return window.PianoSongs.normalizeNotes(rawNotes || []).map((n, idx) => ({
      uid: editorState.nextUid++,
      lane: typeof n.lane === "number" && n.lane >= 0 && n.lane < LANE_COUNT ? n.lane : idx % LANE_COUNT,
      startMs: n.startMs,
      durationMs: n.durationMs,
    }));
  }

  function makeEditorBpmBeats(rawBeats) {
    return window.PianoSongs.normalizeBpmBeats(rawBeats || []).map((timeMs) => ({
      uid: editorState.nextUid++,
      timeMs,
    }));
  }

  function sortNotes() {
    editorState.notes.sort((a, b) => a.startMs - b.startMs || a.lane - b.lane);
  }

  function sortBpmBeats() {
    editorState.bpmBeats.sort((a, b) => a.timeMs - b.timeMs);
  }

  function getSelectedNote() {
    if (editorState.selectedNoteUids.size !== 1) return null;
    const onlyUid = editorState.selectedNoteUids.values().next().value;
    return editorState.notes.find((n) => n.uid === onlyUid) || null;
  }

  function setSingleSelectedNote(uid) {
    editorState.selectedNoteUids.clear();
    if (uid !== null && uid !== undefined) {
      editorState.selectedNoteUids.add(uid);
    }
  }

  function setSingleSelectedBeat(uid) {
    editorState.selectedBeatUids.clear();
    if (uid !== null && uid !== undefined) {
      editorState.selectedBeatUids.add(uid);
    }
  }

  function captureSnapshot() {
    return {
      notes: editorState.notes.map((n) => ({
        uid: n.uid,
        lane: n.lane,
        startMs: n.startMs,
        durationMs: n.durationMs,
      })),
      bpmBeats: editorState.bpmBeats.map((b) => ({
        uid: b.uid,
        timeMs: b.timeMs,
      })),
      selectedNoteUids: [...editorState.selectedNoteUids],
      selectedBeatUids: [...editorState.selectedBeatUids],
    };
  }

  function updateUndoButton() {
    if (undoBtn) {
      undoBtn.disabled = editorState.undoStack.length === 0;
    }
  }

  function pushUndoSnapshot(snapshot) {
    const snap = snapshot || captureSnapshot();
    editorState.undoStack.push(snap);
    if (editorState.undoStack.length > 60) {
      editorState.undoStack.shift();
    }
    updateUndoButton();
  }

  function performUndo() {
    if (editorState.recordPhase !== "idle" || editorState.bpmRecordPhase !== "idle") return;
    if (editorState.undoStack.length === 0) return;
    stopPreview();

    const snap = editorState.undoStack.pop();
    editorState.notes = snap.notes.map((n) => ({
      uid: n.uid,
      lane: typeof n.lane === "number" ? n.lane : 0,
      startMs: n.startMs,
      durationMs: n.durationMs,
    }));
    editorState.bpmBeats = snap.bpmBeats.map((b) => ({
      uid: b.uid,
      timeMs: b.timeMs,
    }));
    editorState.selectedNoteUids = new Set(snap.selectedNoteUids || []);
    editorState.selectedBeatUids = new Set(snap.selectedBeatUids || []);

    updateUndoButton();
    syncInspector();
    updateBpmStatus();
    updateScrollBounds();
    updateRecordStatus();
  }

  /**
   * Snaps a timestamp in ms using either fixed ms grid or fluctuating BPM 1/N division.
   */
  function snapValue(ms) {
    const mode = editorState.snapMode;
    if (mode.type === "ms") {
      return Math.max(0, Math.round(ms / mode.stepMs) * mode.stepMs);
    }
    if (mode.type === "bpm") {
      return snapToBpmDivision(ms, mode.division);
    }
    return Math.max(0, Math.round(ms));
  }

  function snapToBpmDivision(ms, division) {
    const beats = editorState.bpmBeats;
    if (beats.length < 2) {
      return Math.max(0, Math.round(ms));
    }

    if (ms <= beats[0].timeMs) {
      const barMs = beats[1].timeMs - beats[0].timeMs;
      if (barMs <= 20) return Math.max(0, Math.round(ms));
      const step = barMs / division;
      const k = Math.round((ms - beats[0].timeMs) / step);
      return Math.max(0, Math.round(beats[0].timeMs + k * step));
    }

    const lastIdx = beats.length - 1;
    if (ms >= beats[lastIdx].timeMs) {
      const barMs = beats[lastIdx].timeMs - beats[lastIdx - 1].timeMs;
      if (barMs <= 20) return Math.max(0, Math.round(ms));
      const step = barMs / division;
      const k = Math.round((ms - beats[lastIdx].timeMs) / step);
      return Math.max(0, Math.round(beats[lastIdx].timeMs + k * step));
    }

    for (let i = 0; i < lastIdx; i++) {
      const b0 = beats[i].timeMs;
      const b1 = beats[i + 1].timeMs;
      if (ms >= b0 && ms <= b1) {
        const barMs = b1 - b0;
        if (barMs <= 20) return Math.max(0, Math.round(ms));
        const step = barMs / division;
        const k = Math.round((ms - b0) / step);
        return Math.max(0, Math.round(b0 + k * step));
      }
    }

    return Math.max(0, Math.round(ms));
  }

  function getMetronomeTicksForRecording() {
    return editorState.bpmBeats.map((b) => ({ timeMs: b.timeMs, accent: true }));
  }

  function getTimelineMaxMs() {
    let maxEnd = Math.max(8000, editorState.audioDurationMs + 1500);
    for (const n of editorState.notes) {
      maxEnd = Math.max(maxEnd, n.startMs + n.durationMs + 2500);
    }
    for (const b of editorState.bpmBeats) {
      maxEnd = Math.max(maxEnd, b.timeMs + 2500);
    }
    for (const active of editorState.recActiveNotes) {
      if (active) {
        maxEnd = Math.max(maxEnd, active.currentMs + 2500);
      }
    }
    if (editorState.previewing) {
      maxEnd = Math.max(maxEnd, editorState.previewTimeMs + 2500);
    }
    if (editorState.bpmRecordPhase === "recording") {
      maxEnd = Math.max(maxEnd, editorState.bpmRecCurrentMs + 2500);
    }
    return maxEnd;
  }

  function updateScrollBounds() {
    const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
    const maxScroll = Math.max(0, Math.round(getTimelineMaxMs() - visibleMs));
    scrollRange.max = String(maxScroll);
    if (editorState.scrollMs > maxScroll) {
      editorState.scrollMs = maxScroll;
    }
    scrollRange.value = String(Math.round(editorState.scrollMs));
  }

  function msToX(ms) {
    return LANE_LABEL_WIDTH + ((ms - editorState.scrollMs) / 1000) * editorState.pxPerSec;
  }

  function xToMs(x) {
    return editorState.scrollMs + ((x - LANE_LABEL_WIDTH) / editorState.pxPerSec) * 1000;
  }

  function getCurrentRecordingMs(nowPerf = performance.now()) {
    if (editorState.audioObjectUrl && !editorState.audioElement.paused) {
      return editorState.audioElement.currentTime * 1000;
    }
    return editorState.recOffsetMs + (nowPerf - editorState.recOriginPerfMs);
  }

  function getCurrentBpmRecordingMs(nowPerf = performance.now()) {
    if (editorState.audioObjectUrl && !editorState.audioElement.paused) {
      return editorState.audioElement.currentTime * 1000;
    }
    return editorState.bpmRecStartMs + (nowPerf - editorState.bpmRecOriginPerfMs);
  }

  function setCursorMs(ms, ensureVisible = false) {
    const clamped = Math.max(0, Math.round(Number(ms) || 0));
    editorState.cursorMs = clamped;
    bpmCursorInput.value = String(clamped);

    if (ensureVisible) {
      const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
      if (clamped < editorState.scrollMs || clamped > editorState.scrollMs + visibleMs * 0.9) {
        editorState.scrollMs = Math.max(0, clamped - visibleMs * 0.2);
        updateScrollBounds();
      }
    }
  }

  function sweepOldBpmBeatsUpTo(headMs) {
    const startBound = editorState.bpmRecStartMs - 15;
    let changed = false;
    editorState.bpmBeats = editorState.bpmBeats.filter((b) => {
      if (editorState.bpmSessionBeatUids.has(b.uid)) return true;
      if (b.timeMs >= startBound && b.timeMs <= headMs) {
        editorState.selectedBeatUids.delete(b.uid);
        changed = true;
        return false;
      }
      return true;
    });
    if (changed) {
      syncInspector();
    }
  }

  function sweepOldNotesUpTo(headMs) {
    const startBound = editorState.recOffsetMs - 15;
    let changed = false;
    editorState.notes = editorState.notes.filter((n) => {
      if (editorState.recSessionNoteUids.has(n.uid)) return true;
      if (n.startMs >= startBound && n.startMs <= headMs) {
        editorState.selectedNoteUids.delete(n.uid);
        changed = true;
        return false;
      }
      return true;
    });
    if (changed) {
      syncInspector();
    }
  }

  function updateBpmStatus() {
    const count = editorState.bpmBeats.length;
    if (editorState.bpmRecordPhase === "armed") {
      bpmRecordStatusEl.textContent = `Ожидание 1-й доли · Ударов: ${count}`;
    } else if (editorState.bpmRecordPhase === "recording") {
      const elapsedMs = getCurrentBpmRecordingMs();
      bpmRecordStatusEl.textContent = `Запись BPM: ${(elapsedMs / 1000).toFixed(2)} с · Ударов: ${count}`;
    } else {
      let bpmSummary = "";
      if (count >= 2) {
        const spanMs = editorState.bpmBeats[count - 1].timeMs - editorState.bpmBeats[0].timeMs;
        if (spanMs > 0) {
          const avgBarSec = spanMs / (count - 1) / 1000;
          const approxQuarterBpm = Math.round((60 / avgBarSec) * 4);
          bpmSummary = ` (~${approxQuarterBpm} BPM при 4/4)`;
        }
      }
      bpmRecordStatusEl.textContent = `Ударов BPM: ${count}${bpmSummary}`;
    }
  }

  function updateRecordStatus() {
    const count = editorState.notes.length;
    if (editorState.recordPhase === "armed") {
      recordStatusEl.textContent = `Ожидание нажатия · Ноты: ${count}`;
    } else if (editorState.recordPhase === "recording") {
      const elapsedMs = getCurrentRecordingMs();
      recordStatusEl.textContent = `Запись: ${(elapsedMs / 1000).toFixed(2)} с · Ноты: ${count}`;
    } else {
      const totalDur = window.PianoSongs.formatDurationSeconds(editorState.notes, editorState.audioDurationMs);
      recordStatusEl.textContent = `Готово · Ноты: ${count} (${totalDur})`;
    }
  }

  function syncInspector() {
    // Bottom note/BPM inspector panels removed for unified 2-panel editor
  }

  function stopPreview({ keepPosition = false } = {}) {
    if (keepPosition && editorState.previewing) {
      const pauseMs =
        editorState.audioObjectUrl && !editorState.audioElement.paused
          ? editorState.audioElement.currentTime * 1000
          : editorState.previewTimeMs;
      setCursorMs(pauseMs);
    }
    editorState.previewing = false;
    editorState.previewTimeMs = 0;
    editorState.previewPlayedUids.clear();
    if (editorState.audioObjectUrl && editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
      editorState.audioElement.pause();
      editorState.audioElement.currentTime = editorState.cursorMs / 1000;
    }
    previewToggleBtn.textContent = "Прослушать (Space)";
  }

  function startPreview() {
    if (editorState.notes.length === 0 && !editorState.audioObjectUrl && editorState.bpmBeats.length === 0) {
      return;
    }
    stopRecording();
    stopBpmRecording();
    ensureAudioContext();
    if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }
    const startFromMs = editorState.cursorMs;
    editorState.previewing = true;
    editorState.previewOriginPerfMs = performance.now() - startFromMs;
    editorState.previewTimeMs = startFromMs;
    editorState.lastPreviewMetronomeScanMs = startFromMs - 1;
    editorState.previewPlayedUids.clear();
    for (const n of editorState.notes) {
      if (n.startMs < startFromMs - 20) {
        editorState.previewPlayedUids.add(n.uid);
      }
    }
    previewToggleBtn.textContent = "Пауза (Space)";

    if (editorState.audioObjectUrl) {
      const canPlayAudio =
        editorState.audioDurationMs === 0 || startFromMs < editorState.audioDurationMs - 50;
      if (canPlayAudio) {
        editorState.audioElement.currentTime = startFromMs / 1000;
        editorState.audioElement.volume = editorState.callbacks.isSoundEnabled() ? 1 : 0;
        editorState.audioElement.play().catch(() => {});
      }
    }
  }

  // BPM Recording (1st beat of each bar, supports punch-in from cursorMs)
  function startBpmRecording() {
    stopPreview();
    stopRecording();
    ensureAudioContext();
    if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }

    const startMs = editorState.cursorMs;
    pushUndoSnapshot();
    editorState.bpmRecStartMs = startMs;
    editorState.bpmRecCurrentMs = startMs;
    editorState.bpmSessionBeatUids = new Set();

    // Ensure timeline view shows the punch-in cursor
    const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
    if (startMs < editorState.scrollMs || startMs > editorState.scrollMs + visibleMs * 0.8) {
      editorState.scrollMs = Math.max(0, startMs - visibleMs * 0.2);
    }

    bpmRecordToggleBtn.textContent = "Стоп BPM";
    bpmRecordToggleBtn.classList.add("btn-recording-on");
    bpmRecordPadBtn.disabled = false;
    bpmRecordPadBtn.classList.remove("hidden");

    const canPlayAudio =
      Boolean(editorState.audioObjectUrl) &&
      (editorState.audioDurationMs === 0 || startMs < editorState.audioDurationMs - 50);

    if (canPlayAudio) {
      editorState.bpmRecordPhase = "recording";
      editorState.bpmRecOriginPerfMs = performance.now();
      editorState.audioElement.currentTime = startMs / 1000;
      editorState.audioElement.volume = editorState.callbacks.isSoundEnabled() ? 1 : 0;
      editorState.audioElement.play().catch(() => {});
    } else {
      editorState.bpmRecordPhase = "armed";
    }

    updateBpmStatus();
    updateScrollBounds();
  }

  function stopBpmRecording() {
    if (editorState.bpmRecordPhase === "recording") {
      const stopMs = Math.max(editorState.bpmRecStartMs, Math.round(getCurrentBpmRecordingMs()));
      sweepOldBpmBeatsUpTo(stopMs);
      setCursorMs(stopMs);
    }
    if (editorState.audioObjectUrl && editorState.recordPhase === "idle") {
      editorState.audioElement.pause();
      editorState.audioElement.currentTime = editorState.cursorMs / 1000;
    }
    editorState.bpmSessionBeatUids.clear();
    editorState.bpmRecordPhase = "idle";
    bpmRecordToggleBtn.textContent = "Запись BPM";
    bpmRecordToggleBtn.classList.remove("btn-recording-on");
    bpmRecordPadBtn.classList.remove("active");
    bpmRecordPadBtn.classList.add("hidden");
    bpmRecordPadBtn.disabled = true;
    updateBpmStatus();
  }

  function handleBpmPressDown() {
    if (editorState.bpmRecordPhase === "idle") return;

    const nowPerf = performance.now();
    if (editorState.bpmRecordPhase === "armed") {
      editorState.bpmRecOriginPerfMs = nowPerf;
      editorState.bpmRecordPhase = "recording";
    }

    const timeMs = Math.max(0, Math.round(getCurrentBpmRecordingMs(nowPerf)));
    editorState.bpmRecCurrentMs = timeMs;
    sweepOldBpmBeatsUpTo(timeMs);

    const beat = {
      uid: editorState.nextUid++,
      timeMs,
    };
    editorState.bpmSessionBeatUids.add(beat.uid);
    editorState.bpmBeatFlashes.set(beat.uid, 1);
    editorState.bpmBeats.push(beat);
    sortBpmBeats();
    setSingleSelectedBeat(beat.uid);
    editorState.lastSelectedKind = "beat";

    playMetronomeClick(true);
    bpmRecordPadBtn.classList.add("active");
    syncInspector();
    updateBpmStatus();
    updateScrollBounds();
  }

  function handleBpmPressUp() {
    bpmRecordPadBtn.classList.remove("active");
  }

  // Note Recording (4-key polyphonic, supports punch-in from cursorMs, overwriting only notes inside the recorded span)
  function startRecording() {
    stopPreview();
    stopBpmRecording();
    ensureAudioContext();
    if (document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }

    const startMs = editorState.cursorMs;
    pushUndoSnapshot();
    editorState.recActiveNotes = [null, null, null, null];
    editorState.recPointerLaneById.clear();
    editorState.recOffsetMs = startMs;
    editorState.recSessionNoteUids = new Set();

    const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
    if (startMs < editorState.scrollMs || startMs > editorState.scrollMs + visibleMs * 0.8) {
      editorState.scrollMs = Math.max(0, startMs - visibleMs * 0.2);
    }

    recordToggleBtn.textContent = "Стоп запись";
    recordToggleBtn.classList.add("btn-recording-on");
    if (recordPadsGridEl) recordPadsGridEl.classList.remove("hidden");
    for (const btn of recordPadBtns) {
      btn.disabled = false;
      btn.classList.remove("active");
    }

    const canPlayAudio =
      Boolean(editorState.audioObjectUrl) &&
      (editorState.audioDurationMs === 0 || startMs < editorState.audioDurationMs - 50);
    const shouldStartImmediately = canPlayAudio || editorState.bpmBeats.length > 0;

    if (shouldStartImmediately) {
      editorState.recordPhase = "recording";
      editorState.recOriginPerfMs = performance.now();
      editorState.lastMetronomeScanMs = startMs - 1;

      if (canPlayAudio) {
        editorState.audioElement.currentTime = startMs / 1000;
        editorState.audioElement.volume = editorState.callbacks.isSoundEnabled() ? 1 : 0;
        editorState.audioElement.play().catch(() => {});
      }
    } else {
      editorState.recordPhase = "armed";
      editorState.lastMetronomeScanMs = startMs - 1;
    }

    updateRecordStatus();
    updateScrollBounds();
  }

  function commitActiveRecordedNote(lane, releaseMs) {
    const active = editorState.recActiveNotes[lane];
    if (!active) return;
    const startMs = Math.max(0, Math.round(active.startMs));
    const durationMs = Math.max(MIN_DURATION_MS, Math.round(releaseMs - startMs));
    const note = {
      uid: editorState.nextUid++,
      lane,
      startMs,
      durationMs,
    };
    editorState.recSessionNoteUids.add(note.uid);
    editorState.notes.push(note);
    sortNotes();
    setSingleSelectedNote(note.uid);
    editorState.lastSelectedKind = "note";
    editorState.recActiveNotes[lane] = null;
    if (editorState.recVoices[lane]) {
      stopNeutralTone(editorState.recVoices[lane]);
      editorState.recVoices[lane] = null;
    }
    if (recordPadBtns[lane]) {
      recordPadBtns[lane].classList.remove("active");
    }
    syncInspector();
    updateScrollBounds();
  }

  function stopRecording() {
    if (editorState.recordPhase === "recording") {
      const stopMs = Math.max(editorState.recOffsetMs, Math.round(getCurrentRecordingMs()));
      for (let i = 0; i < LANE_COUNT; i++) {
        if (editorState.recActiveNotes[i]) {
          commitActiveRecordedNote(i, stopMs);
        }
      }
      sweepOldNotesUpTo(stopMs);
      setCursorMs(editorState.recOffsetMs, true);
    }
    if (editorState.audioObjectUrl && editorState.bpmRecordPhase === "idle") {
      editorState.audioElement.pause();
      editorState.audioElement.currentTime = editorState.cursorMs / 1000;
    }
    editorState.recSessionNoteUids.clear();
    editorState.recPointerLaneById.clear();
    stopAllRecVoices();
    editorState.recActiveNotes = [null, null, null, null];
    editorState.recordPhase = "idle";
    recordToggleBtn.textContent = "Запись нот";
    recordToggleBtn.classList.remove("btn-recording-on");
    if (recordPadsGridEl) recordPadsGridEl.classList.add("hidden");
    for (const btn of recordPadBtns) {
      btn.classList.remove("active");
      btn.disabled = true;
    }
    updateRecordStatus();
  }

  function handleRecordLaneDown(lane) {
    if (lane < 0 || lane >= LANE_COUNT) return;
    if (editorState.recordPhase === "idle") return;
    if (editorState.recActiveNotes[lane]) return;

    const nowPerf = performance.now();
    if (editorState.recordPhase === "armed") {
      editorState.recOriginPerfMs = nowPerf;
      editorState.recordPhase = "recording";
      editorState.lastMetronomeScanMs = editorState.recOffsetMs - 1;
      syncInspector();
    }

    const currentMs = getCurrentRecordingMs(nowPerf);
    sweepOldNotesUpTo(currentMs);
    editorState.recActiveNotes[lane] = {
      lane,
      startMs: currentMs,
      currentMs,
    };

    if (!editorState.audioObjectUrl) {
      editorState.recVoices[lane] = startNeutralTone(lane);
    }
    if (recordPadBtns[lane]) {
      recordPadBtns[lane].classList.add("active");
    }
  }

  function handleRecordLaneUp(lane) {
    if (lane < 0 || lane >= LANE_COUNT) return;
    if (editorState.recordPhase !== "recording" || !editorState.recActiveNotes[lane]) return;
    commitActiveRecordedNote(lane, getCurrentRecordingMs());
  }

  function renderTimeline() {
    if (!editorState.isOpen) return;

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
    const startSec = Math.floor(editorState.scrollMs / 1000);
    const endSec = Math.ceil((editorState.scrollMs + visibleMs) / 1000);

    // 0. Four horizontal lane backgrounds & dividers (top-to-bottom: J, H, G, F)
    for (let l = 0; l < LANE_COUNT; l++) {
      const { rowTop, rowHeight } = laneRect(l);
      const visualRow = LANE_COUNT - 1 - l;
      ctx.fillStyle = visualRow % 2 === 0 ? "#000000" : "#0a0a0a";
      ctx.fillRect(LANE_LABEL_WIDTH, rowTop, TIMELINE_WIDTH, rowHeight);
      if (rowTop > TRACK_TOP) {
        ctx.fillStyle = "#222222";
        ctx.fillRect(LANE_LABEL_WIDTH, rowTop, TIMELINE_WIDTH, 1);
      }
    }

    // 0b. Full-height translucent audio waveform behind the 4 note lanes
    if (editorState.waveformPeaks && editorState.waveformPeaks.length > 0) {
      const peaks = editorState.waveformPeaks;
      const totalBins = peaks.length;
      const binsPerSec = editorState.waveformBinsPerSec;
      const centerY = TRACK_TOP + TRACK_HEIGHT / 2;
      const maxHalfH = TRACK_HEIGHT * 0.46;

      ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
      ctx.fillRect(LANE_LABEL_WIDTH, Math.round(centerY), TIMELINE_WIDTH, 1);

      ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
      const scrollSec = editorState.scrollMs / 1000;
      const secPerPx = 1 / editorState.pxPerSec;

      for (let px = 0; px < TIMELINE_WIDTH; px++) {
        const t0 = scrollSec + px * secPerPx;
        if (t0 < 0) continue;
        const b0 = Math.floor(t0 * binsPerSec);
        if (b0 >= totalBins) break;
        const b1 = Math.min(totalBins - 1, Math.max(b0, Math.floor((t0 + secPerPx) * binsPerSec)));
        let amp = 0;
        for (let b = b0; b <= b1; b++) {
          if (peaks[b] > amp) amp = peaks[b];
        }
        if (amp > 0.01) {
          const halfH = Math.max(1, amp * maxHalfH);
          ctx.fillRect(LANE_LABEL_WIDTH + px, centerY - halfH, 1, halfH * 2);
        }
      }
    }

    // 1. Optional snap grid lines
    if (editorState.snapMode.type === "ms") {
      const gridStepMs = editorState.snapMode.stepMs;
      const firstGrid = Math.floor(editorState.scrollMs / gridStepMs) * gridStepMs;
      ctx.strokeStyle = "#181818";
      ctx.lineWidth = 1;
      for (let t = firstGrid; t <= editorState.scrollMs + visibleMs; t += gridStepMs) {
        const x = Math.round(msToX(t)) + 0.5;
        if (x < LANE_LABEL_WIDTH) continue;
        ctx.beginPath();
        ctx.moveTo(x, TRACK_TOP);
        ctx.lineTo(x, TRACK_BOTTOM);
        ctx.stroke();
      }
    } else if (editorState.snapMode.type === "bpm" && editorState.bpmBeats.length >= 2) {
      const div = editorState.snapMode.division;
      ctx.strokeStyle = "#1c1c1c";
      ctx.lineWidth = 1;
      for (let i = 0; i < editorState.bpmBeats.length - 1; i++) {
        const b0 = editorState.bpmBeats[i].timeMs;
        const b1 = editorState.bpmBeats[i + 1].timeMs;
        const barMs = b1 - b0;
        if (barMs <= 20) continue;
        for (let k = 1; k < div; k++) {
          const sx = msToX(b0 + (k * barMs) / div);
          if (sx < LANE_LABEL_WIDTH - 5 || sx > CANVAS_WIDTH + 5) continue;
          ctx.beginPath();
          ctx.moveTo(Math.round(sx) + 0.5, TRACK_TOP);
          ctx.lineTo(Math.round(sx) + 0.5, TRACK_BOTTOM);
          ctx.stroke();
        }
      }
    }

    // 2. Ruler & second markers
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(LANE_LABEL_WIDTH, 0, TIMELINE_WIDTH, RULER_HEIGHT);
    ctx.fillStyle = "#333333";
    ctx.fillRect(0, RULER_HEIGHT, CANVAS_WIDTH, 1);

    ctx.font = "500 11px 'Segoe UI', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    for (let s = startSec; s <= endSec; s++) {
      const x = msToX(s * 1000);
      if (x < LANE_LABEL_WIDTH - 2) continue;
      ctx.strokeStyle = "#202020";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, RULER_HEIGHT);
      ctx.lineTo(Math.round(x) + 0.5, TRACK_BOTTOM);
      ctx.stroke();

      ctx.fillStyle = "#737373";
      ctx.fillText(`${s} с`, x + 4, RULER_HEIGHT / 2);
    }

    // Audio duration boundary
    if (editorState.audioDurationMs > 0) {
      const endAudioX = msToX(editorState.audioDurationMs);
      if (endAudioX >= LANE_LABEL_WIDTH && endAudioX <= CANVAS_WIDTH) {
        ctx.save();
        ctx.strokeStyle = "#525252";
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(endAudioX, TRACK_TOP);
        ctx.lineTo(endAudioX, TRACK_BOTTOM);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Track outer border
    ctx.strokeStyle = "#333333";
    ctx.lineWidth = 1;
    ctx.strokeRect(LANE_LABEL_WIDTH + 0.5, TRACK_TOP + 0.5, TIMELINE_WIDTH - 1, TRACK_HEIGHT - 1);

    // 3b. Active punch-in recording region highlight (BPM or Note recording)
    const isBpmRec = editorState.bpmRecordPhase === "recording" || editorState.bpmRecordPhase === "armed";
    const isNoteRec = editorState.recordPhase === "recording" || editorState.recordPhase === "armed";
    if (isBpmRec || isNoteRec) {
      const recStart = isBpmRec ? editorState.bpmRecStartMs : editorState.recOffsetMs;
      const recHead = isBpmRec
        ? editorState.bpmRecordPhase === "recording"
          ? getCurrentBpmRecordingMs()
          : editorState.bpmRecStartMs
        : editorState.recordPhase === "recording"
          ? getCurrentRecordingMs()
          : editorState.recOffsetMs;
      const startX = msToX(recStart);
      const headX = msToX(recHead);
      const bandLeft = Math.max(LANE_LABEL_WIDTH, Math.min(startX, headX));
      const bandRight = Math.min(CANVAS_WIDTH, Math.max(startX, headX));

      if (bandRight > bandLeft) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
        ctx.fillRect(bandLeft, TRACK_TOP, bandRight - bandLeft, TRACK_HEIGHT);

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bandLeft, 0, bandRight - bandLeft, 3);
      }

      if (startX >= LANE_LABEL_WIDTH - 2 && startX <= CANVAS_WIDTH + 2) {
        ctx.save();
        ctx.strokeStyle = "#a3a3a3";
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(startX) + 0.5, RULER_HEIGHT);
        ctx.lineTo(Math.round(startX) + 0.5, CANVAS_HEIGHT);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 4. Recorded BPM Beats (background vertical lines across all 4 lanes + ruler marker)
    for (let i = 0; i < editorState.bpmBeats.length; i++) {
      const beat = editorState.bpmBeats[i];
      const bx = msToX(beat.timeMs);
      if (bx < LANE_LABEL_WIDTH - 20 || bx > CANVAS_WIDTH + 20) continue;

      const isSelected = editorState.selectedBeatUids.has(beat.uid);
      const flash = editorState.bpmBeatFlashes.get(beat.uid) || 0;
      const lineX = Math.round(bx) + 0.5;

      if (flash > 0) {
        ctx.fillStyle = `rgba(255, 255, 255, ${flash * 0.22})`;
        ctx.fillRect(bx - 5, RULER_HEIGHT, 10, CANVAS_HEIGHT - RULER_HEIGHT);
      }

      ctx.strokeStyle = flash > 0.2 || isSelected ? "#ffffff" : "#595959";
      ctx.lineWidth = isSelected || flash > 0.3 ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(lineX, RULER_HEIGHT);
      ctx.lineTo(lineX, CANVAS_HEIGHT);
      ctx.stroke();

      const label = `${i + 1}`;
      const boxW = Math.max(18, label.length * 7 + 8);
      ctx.fillStyle = isSelected ? "#ffffff" : "#262626";
      ctx.fillRect(bx - boxW / 2, 3, boxW, RULER_HEIGHT - 6);
      ctx.strokeStyle = isSelected ? "#ffffff" : "#737373";
      ctx.lineWidth = 1;
      ctx.strokeRect(bx - boxW / 2 + 0.5, 3.5, boxW - 1, RULER_HEIGHT - 7);

      ctx.fillStyle = isSelected ? "#000000" : "#ffffff";
      ctx.font = "600 10px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, bx, RULER_HEIGHT / 2 + 0.5);
    }

    // 5. Note blocks across the 4 lanes
    for (const note of editorState.notes) {
      const x = msToX(note.startMs);
      const rawW = (note.durationMs / 1000) * editorState.pxPerSec;
      const w = Math.max(5, rawW);
      if (x + w < LANE_LABEL_WIDTH - 10 || x > CANVAS_WIDTH + 10) continue;

      const { noteY, noteH } = laneRect(note.lane);
      const isSelected = editorState.selectedNoteUids.has(note.uid);

      ctx.fillStyle = isSelected ? "#ffffff" : "#d4d4d4";
      ctx.fillRect(x, noteY, w, noteH);

      if (isSelected) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.strokeRect(x - 1.5, noteY - 1.5, w + 3, noteH + 3);

        if (editorState.selectedNoteUids.size === 1) {
          ctx.fillStyle = "#000000";
          ctx.fillRect(x + 1, noteY + 5, 2, noteH - 10);
          if (w >= 10) {
            ctx.fillRect(x + w - 3, noteY + 5, 2, noteH - 10);
          }
        }
      } else {
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, noteY + 0.5, Math.max(1, w - 1), noteH - 1);
      }
    }

    // 5b. 2D Marquee box selection overlay (notes or ruler BPM beats)
    if (editorState.drag && editorState.drag.type === "marquee" && editorState.drag.moved) {
      const mx1 = Math.max(LANE_LABEL_WIDTH, Math.min(editorState.drag.startX, editorState.drag.currentX));
      const mx2 = Math.min(CANVAS_WIDTH, Math.max(editorState.drag.startX, editorState.drag.currentX));
      const my1 = Math.max(TRACK_TOP + 1, Math.min(editorState.drag.startY, editorState.drag.currentY));
      const my2 = Math.min(TRACK_BOTTOM - 1, Math.max(editorState.drag.startY, editorState.drag.currentY));
      ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
      ctx.fillRect(mx1, my1, mx2 - mx1, my2 - my1);
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(mx1 + 0.5, my1 + 0.5, Math.max(1, mx2 - mx1 - 1), Math.max(1, my2 - my1 - 1));
      ctx.restore();
    } else if (editorState.drag && editorState.drag.type === "marquee-beats" && editorState.drag.moved) {
      const mx1 = Math.max(LANE_LABEL_WIDTH, Math.min(editorState.drag.startX, editorState.drag.currentX));
      const mx2 = Math.min(CANVAS_WIDTH, Math.max(editorState.drag.startX, editorState.drag.currentX));
      ctx.fillStyle = "rgba(255, 255, 255, 0.2)";
      ctx.fillRect(mx1, 1, mx2 - mx1, RULER_HEIGHT - 2);
      ctx.save();
      ctx.strokeStyle = "#ffffff";
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(mx1 + 0.5, 1.5, Math.max(1, mx2 - mx1 - 1), RULER_HEIGHT - 3);
      ctx.restore();
    }

    // 6. Active held notes during 4-key recording
    if (editorState.recordPhase === "recording") {
      for (let l = 0; l < LANE_COUNT; l++) {
        const active = editorState.recActiveNotes[l];
        if (!active) continue;
        const { noteY, noteH } = laneRect(l);
        const x = msToX(active.startMs);
        const dur = Math.max(20, active.currentMs - active.startMs);
        const w = Math.max(5, (dur / 1000) * editorState.pxPerSec);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(x, noteY, w, noteH);
        ctx.strokeStyle = "#999999";
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 1, noteY - 1, w + 2, noteH + 2);
      }
    }

    // 7. Playhead / Start cursor
    if (editorState.bpmRecordPhase === "recording" || editorState.bpmRecordPhase === "armed") {
      const headMs =
        editorState.bpmRecordPhase === "recording"
          ? getCurrentBpmRecordingMs()
          : editorState.bpmRecStartMs;
      const hx = msToX(headMs);
      if (hx >= LANE_LABEL_WIDTH) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(hx - 1, 0, 2, CANVAS_HEIGHT);

        const badgeText =
          editorState.bpmRecordPhase === "armed"
            ? `СТАРТ ${(headMs / 1000).toFixed(2)}с`
            : `BPM ${(headMs / 1000).toFixed(2)}с`;
        const bw = 78;
        const bxClamped = Math.max(LANE_LABEL_WIDTH + 2, Math.min(CANVAS_WIDTH - bw - 2, hx + 4));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bxClamped, 4, bw, 18);
        ctx.fillStyle = "#000000";
        ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, bxClamped + bw / 2, 13);
      }
    } else if (editorState.recordPhase === "recording" || editorState.recordPhase === "armed") {
      const headMs =
        editorState.recordPhase === "recording"
          ? getCurrentRecordingMs()
          : editorState.recOffsetMs;
      const hx = msToX(headMs);
      if (hx >= LANE_LABEL_WIDTH) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(hx - 1, 0, 2, CANVAS_HEIGHT);

        const badgeText =
          editorState.recordPhase === "armed"
            ? `СТАРТ ${(headMs / 1000).toFixed(2)}с`
            : `ЗАП ${(headMs / 1000).toFixed(2)}с`;
        const bw = 78;
        const bxClamped = Math.max(LANE_LABEL_WIDTH + 2, Math.min(CANVAS_WIDTH - bw - 2, hx + 4));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bxClamped, 4, bw, 18);
        ctx.fillStyle = "#000000";
        ctx.font = "700 10px 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, bxClamped + bw / 2, 13);
      }
    } else if (editorState.previewing) {
      const hx = msToX(editorState.previewTimeMs);
      if (hx >= LANE_LABEL_WIDTH) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(hx - 1, RULER_HEIGHT, 2, CANVAS_HEIGHT - RULER_HEIGHT);
      }
    } else {
      // Idle start/punch-in cursor
      const cx = msToX(editorState.cursorMs);
      if (cx >= LANE_LABEL_WIDTH - 4 && cx <= CANVAS_WIDTH + 4) {
        ctx.save();
        ctx.strokeStyle = "#ffffff";
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(Math.round(cx) + 0.5, RULER_HEIGHT);
        ctx.lineTo(Math.round(cx) + 0.5, CANVAS_HEIGHT);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(cx - 6, 0);
        ctx.lineTo(cx + 6, 0);
        ctx.lineTo(cx, 9);
        ctx.closePath();
        ctx.fill();
      }
    }

    // 8. Left lane-label gutter drawn on top so scrolled notes clip cleanly
    const keys = getLaneKeys();
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, LANE_LABEL_WIDTH, CANVAS_HEIGHT);
    ctx.fillStyle = "#333333";
    ctx.fillRect(LANE_LABEL_WIDTH - 1, 0, 1, CANVAS_HEIGHT);
    ctx.fillRect(0, RULER_HEIGHT, LANE_LABEL_WIDTH, 1);

    ctx.fillStyle = "#737373";
    ctx.font = "600 10px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("КЛАВ", LANE_LABEL_WIDTH / 2, RULER_HEIGHT / 2);

    for (let l = 0; l < LANE_COUNT; l++) {
      const { rowTop, rowHeight } = laneRect(l);
      const visualRow = LANE_COUNT - 1 - l;
      const isRecHeld = Boolean(editorState.recActiveNotes[l]);
      ctx.fillStyle = isRecHeld ? "#ffffff" : visualRow % 2 === 0 ? "#0a0a0a" : "#121212";
      ctx.fillRect(0, rowTop, LANE_LABEL_WIDTH - 1, rowHeight);

      ctx.fillStyle = "#262626";
      ctx.fillRect(0, rowTop + rowHeight - 1, LANE_LABEL_WIDTH - 1, 1);

      const label = keys[l] ? keys[l].label : String(l + 1);
      ctx.fillStyle = isRecHeld ? "#000000" : "#ffffff";
      ctx.font = "700 13px 'Segoe UI', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, (LANE_LABEL_WIDTH - 1) / 2, rowTop + rowHeight / 2);
    }
  }

  function followPlayhead(currentMs) {
    const visibleMs = (TIMELINE_WIDTH / editorState.pxPerSec) * 1000;
    const anchorMs = visibleMs * 0.75;
    if (currentMs > editorState.scrollMs + anchorMs) {
      editorState.scrollMs = Math.max(0, currentMs - anchorMs);
      updateScrollBounds();
    }
  }

  function tickEditor(nowPerf) {
    const dt = editorState.lastTickPerfMs
      ? Math.min(0.1, Math.max(0, (nowPerf - editorState.lastTickPerfMs) / 1000))
      : 0.016;
    editorState.lastTickPerfMs = nowPerf;

    if (editorState.isOpen) {
      for (const [uid, val] of editorState.bpmBeatFlashes.entries()) {
        const nextVal = val - dt * 2.6;
        if (nextVal <= 0) {
          editorState.bpmBeatFlashes.delete(uid);
        } else {
          editorState.bpmBeatFlashes.set(uid, nextVal);
        }
      }

      if (editorState.bpmRecordPhase === "recording") {
        const currentMs = getCurrentBpmRecordingMs(nowPerf);
        editorState.bpmRecCurrentMs = currentMs;
        sweepOldBpmBeatsUpTo(currentMs);
        followPlayhead(currentMs);
        updateBpmStatus();
      } else if (editorState.recordPhase === "recording") {
        const currentMs = getCurrentRecordingMs(nowPerf);
        sweepOldNotesUpTo(currentMs);
        for (let l = 0; l < LANE_COUNT; l++) {
          if (editorState.recActiveNotes[l]) {
            editorState.recActiveNotes[l].currentMs = currentMs;
          }
        }

        // Play metronome ticks while recording notes if enabled and BPM beats exist
        if (previewMetronomeCb.checked && editorState.bpmBeats.length > 0) {
          const ticks = getMetronomeTicksForRecording();
          for (const tick of ticks) {
            if (tick.timeMs > editorState.lastMetronomeScanMs && tick.timeMs <= currentMs) {
              playMetronomeClick(tick.accent);
            }
          }
        }
        editorState.lastMetronomeScanMs = currentMs;
        followPlayhead(currentMs);
        updateRecordStatus();
      } else if (editorState.previewing) {
        const currentMs =
          editorState.audioObjectUrl && !editorState.audioElement.paused
            ? editorState.audioElement.currentTime * 1000
            : nowPerf - editorState.previewOriginPerfMs;
        editorState.previewTimeMs = currentMs;

        for (const note of editorState.notes) {
          if (!editorState.previewPlayedUids.has(note.uid) && currentMs >= note.startMs) {
            editorState.previewPlayedUids.add(note.uid);
            playPreviewNoteSound(note.durationMs, note.lane);
          }
        }

        if (previewMetronomeCb.checked && editorState.bpmBeats.length > 0) {
          const ticks = getMetronomeTicksForRecording();
          for (const tick of ticks) {
            if (tick.timeMs > editorState.lastPreviewMetronomeScanMs && tick.timeMs <= currentMs) {
              playMetronomeClick(tick.accent);
            }
          }
        }
        editorState.lastPreviewMetronomeScanMs = currentMs;
        followPlayhead(currentMs);

        let maxEnd = editorState.audioDurationMs;
        for (const n of editorState.notes) {
          maxEnd = Math.max(maxEnd, n.startMs + n.durationMs);
        }
        for (const b of editorState.bpmBeats) {
          maxEnd = Math.max(maxEnd, b.timeMs);
        }
        if (currentMs > maxEnd + 250 && (!editorState.audioObjectUrl || editorState.audioElement.ended)) {
          stopPreview();
        }
      }

      renderTimeline();
      editorState.rafId = requestAnimationFrame(tickEditor);
    } else {
      editorState.rafId = null;
    }
  }

  function getCanvasLocalCoords(event) {
    const rect = editorCanvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
    };
  }

  function hitTestBeat(canvasX, canvasY, allowTrackArea) {
    if (canvasX < LANE_LABEL_WIDTH) return null;
    if (!allowTrackArea && canvasY > RULER_HEIGHT + 10 && canvasY < TRACK_BOTTOM - 4) {
      return null;
    }

    const ordered = [...editorState.bpmBeats].sort((a, b) => {
      const aSel = editorState.selectedBeatUids.has(a.uid) ? 1 : 0;
      const bSel = editorState.selectedBeatUids.has(b.uid) ? 1 : 0;
      if (aSel !== bSel) return aSel - bSel;
      return a.timeMs - b.timeMs;
    });

    for (let i = ordered.length - 1; i >= 0; i--) {
      const beat = ordered[i];
      const bx = msToX(beat.timeMs);
      if (Math.abs(canvasX - bx) <= 10) {
        return beat;
      }
    }
    return null;
  }

  function hitTestNote(canvasX, canvasY) {
    if (canvasX < LANE_LABEL_WIDTH) return null;
    if (canvasY < TRACK_TOP || canvasY > TRACK_BOTTOM) return null;

    const ordered = [...editorState.notes].sort((a, b) => {
      const aSel = editorState.selectedNoteUids.has(a.uid) ? 1 : 0;
      const bSel = editorState.selectedNoteUids.has(b.uid) ? 1 : 0;
      if (aSel !== bSel) return aSel - bSel;
      return a.startMs - b.startMs;
    });

    const OUTER_GRIP_PX = 4;

    // Pass 1: prioritize note body ("move") so even thin notes are always easy to grab and drag
    for (let i = ordered.length - 1; i >= 0; i--) {
      const note = ordered[i];
      const { noteY, noteH } = laneRect(note.lane);
      if (canvasY < noteY - 2 || canvasY > noteY + noteH + 2) continue;
      const x = msToX(note.startMs);
      const w = Math.max(5, (note.durationMs / 1000) * editorState.pxPerSec);
      const innerGrip = Math.min(3, Math.max(0, Math.floor((w - 6) / 2)));
      if (canvasX >= x + innerGrip && canvasX <= x + w - innerGrip) {
        return { note, mode: "move" };
      }
    }

    // Pass 2: check left/right edge resize handles (just at/outside the note edges)
    for (let i = ordered.length - 1; i >= 0; i--) {
      const note = ordered[i];
      const { noteY, noteH } = laneRect(note.lane);
      if (canvasY < noteY - 2 || canvasY > noteY + noteH + 2) continue;
      const x = msToX(note.startMs);
      const w = Math.max(5, (note.durationMs / 1000) * editorState.pxPerSec);
      const innerGrip = Math.min(3, Math.max(0, Math.floor((w - 6) / 2)));
      if (canvasX >= x - OUTER_GRIP_PX && canvasX < x + innerGrip) {
        return { note, mode: "resize-left" };
      }
      if (canvasX > x + w - innerGrip && canvasX <= x + w + OUTER_GRIP_PX) {
        return { note, mode: "resize-right" };
      }
    }

    return null;
  }

  function beginBeatPointerDown(beat, event) {
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    if (additive) {
      if (editorState.selectedBeatUids.has(beat.uid)) {
        editorState.selectedBeatUids.delete(beat.uid);
      } else {
        editorState.selectedBeatUids.add(beat.uid);
      }
      editorState.lastSelectedKind = "beat";
      syncInspector();
      return;
    }

    const isAlreadyInMultiSelection =
      editorState.selectedBeatUids.has(beat.uid) && editorState.selectedBeatUids.size > 1;

    editorState.lastSelectedKind = "beat";
    editorCanvas.setPointerCapture(event.pointerId);

    if (isAlreadyInMultiSelection) {
      const origItems = [];
      let minOrigTimeMs = Infinity;
      for (const b of editorState.bpmBeats) {
        if (editorState.selectedBeatUids.has(b.uid)) {
          origItems.push({ uid: b.uid, origTimeMs: b.timeMs });
          minOrigTimeMs = Math.min(minOrigTimeMs, b.timeMs);
        }
      }
      editorState.drag = {
        type: "move-beat-group",
        origItems,
        minOrigTimeMs,
        startClientX: event.clientX,
        preSnapshot: captureSnapshot(),
        changed: false,
      };
      syncInspector();
      return;
    }

    setSingleSelectedBeat(beat.uid);
    syncInspector();
    editorState.drag = {
      type: "move-beat",
      uid: beat.uid,
      startClientX: event.clientX,
      origTimeMs: beat.timeMs,
      preSnapshot: captureSnapshot(),
      changed: false,
    };
  }

  // Timeline mouse interactions
  editorCanvas.addEventListener("pointerdown", (event) => {
    if (editorState.recordPhase !== "idle" || editorState.bpmRecordPhase !== "idle") return;
    const { x, y } = getCanvasLocalCoords(event);
    if (x < LANE_LABEL_WIDTH) return;

    // 1. Check BPM beat handle in ruler or below track first
    const rulerBeat = hitTestBeat(x, y, false);
    if (rulerBeat) {
      beginBeatPointerDown(rulerBeat, event);
      return;
    }

    // 2. Check Note block
    const hitNote = hitTestNote(x, y);
    if (hitNote) {
      const ctrlAdditive = event.ctrlKey || event.metaKey;
      if (ctrlAdditive) {
        if (editorState.selectedNoteUids.has(hitNote.note.uid)) {
          editorState.selectedNoteUids.delete(hitNote.note.uid);
        } else {
          editorState.selectedNoteUids.add(hitNote.note.uid);
        }
        editorState.lastSelectedKind = "note";
        syncInspector();
        return;
      }

      const isAlreadyInMultiSelection =
        editorState.selectedNoteUids.has(hitNote.note.uid) && editorState.selectedNoteUids.size > 1;

      // Shift + Left-Click-Drag on a note: duplicate note (or selected group) and drag the copy freely
      if (event.shiftKey && hitNote.mode === "move") {
        const preSnapshot = captureSnapshot();
        editorState.lastSelectedKind = "note";
        editorCanvas.setPointerCapture(event.pointerId);

        if (isAlreadyInMultiSelection) {
          const origItems = [];
          const copyUids = [];
          let minOrigStartMs = Infinity;
          let minOrigLane = LANE_COUNT - 1;
          let maxOrigLane = 0;
          const sources = editorState.notes.filter((n) => editorState.selectedNoteUids.has(n.uid));
          for (const src of sources) {
            const copy = {
              uid: editorState.nextUid++,
              lane: src.lane,
              startMs: src.startMs,
              durationMs: src.durationMs,
            };
            editorState.notes.push(copy);
            copyUids.push(copy.uid);
            origItems.push({ uid: copy.uid, origStartMs: copy.startMs, origLane: copy.lane });
            minOrigStartMs = Math.min(minOrigStartMs, copy.startMs);
            minOrigLane = Math.min(minOrigLane, copy.lane);
            maxOrigLane = Math.max(maxOrigLane, copy.lane);
          }
          editorState.selectedNoteUids = new Set(copyUids);
          syncInspector();
          updateRecordStatus();
          editorState.drag = {
            type: "move-group",
            primaryOrigStartMs: hitNote.note.startMs,
            primaryOrigLane: hitNote.note.lane,
            minOrigStartMs,
            minOrigLane,
            maxOrigLane,
            origItems,
            startClientX: event.clientX,
            preSnapshot,
            changed: false,
            isDuplicateDrag: true,
            duplicateUids: copyUids,
          };
          return;
        }

        const copy = {
          uid: editorState.nextUid++,
          lane: hitNote.note.lane,
          startMs: hitNote.note.startMs,
          durationMs: hitNote.note.durationMs,
        };
        editorState.notes.push(copy);
        setSingleSelectedNote(copy.uid);
        syncInspector();
        updateRecordStatus();
        editorState.drag = {
          type: "move",
          uid: copy.uid,
          startClientX: event.clientX,
          origStartMs: copy.startMs,
          origDurationMs: copy.durationMs,
          origLane: copy.lane,
          preSnapshot,
          changed: false,
          isDuplicateDrag: true,
          duplicateUids: [copy.uid],
        };
        return;
      }

      if (isAlreadyInMultiSelection && hitNote.mode === "move") {
        editorState.lastSelectedKind = "note";
        syncInspector();
        editorCanvas.setPointerCapture(event.pointerId);
        const origItems = [];
        let minOrigStartMs = Infinity;
        let minOrigLane = LANE_COUNT - 1;
        let maxOrigLane = 0;
        for (const n of editorState.notes) {
          if (editorState.selectedNoteUids.has(n.uid)) {
            origItems.push({ uid: n.uid, origStartMs: n.startMs, origLane: n.lane });
            minOrigStartMs = Math.min(minOrigStartMs, n.startMs);
            minOrigLane = Math.min(minOrigLane, n.lane);
            maxOrigLane = Math.max(maxOrigLane, n.lane);
          }
        }
        editorState.drag = {
          type: "move-group",
          primaryOrigStartMs: hitNote.note.startMs,
          primaryOrigLane: hitNote.note.lane,
          minOrigStartMs,
          minOrigLane,
          maxOrigLane,
          origItems,
          startClientX: event.clientX,
          preSnapshot: captureSnapshot(),
          changed: false,
          isDuplicateDrag: false,
        };
        return;
      }

      setSingleSelectedNote(hitNote.note.uid);
      editorState.lastSelectedKind = "note";
      syncInspector();
      editorCanvas.setPointerCapture(event.pointerId);
      editorState.drag = {
        type: hitNote.mode,
        uid: hitNote.note.uid,
        startClientX: event.clientX,
        origStartMs: hitNote.note.startMs,
        origDurationMs: hitNote.note.durationMs,
        origLane: hitNote.note.lane,
        preSnapshot: captureSnapshot(),
        changed: false,
        isDuplicateDrag: false,
      };
      return;
    }

    // 3. Fallback: check BPM vertical line inside track if empty space clicked
    const trackBeat = hitTestBeat(x, y, true);
    if (trackBeat) {
      beginBeatPointerDown(trackBeat, event);
      return;
    }

    // 3b. Empty ruler area -> start horizontal BPM beat marquee selection (or click to set cursor)
    if (y <= RULER_HEIGHT + 4) {
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      editorState.lastSelectedKind = "beat";
      editorCanvas.setPointerCapture(event.pointerId);
      editorState.drag = {
        type: "marquee-beats",
        startX: x,
        currentX: x,
        additive,
        baseSelected: additive ? new Set(editorState.selectedBeatUids) : new Set(),
        moved: false,
      };
      return;
    }

    // 4. Empty track area -> start marquee selection (falls back to setting cursor on simple click)
    if (y >= TRACK_TOP && y <= TRACK_BOTTOM) {
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      editorState.lastSelectedKind = "note";
      editorCanvas.setPointerCapture(event.pointerId);
      editorState.drag = {
        type: "marquee",
        startX: x,
        startY: y,
        currentX: x,
        currentY: y,
        additive,
        baseSelected: additive ? new Set(editorState.selectedNoteUids) : new Set(),
        moved: false,
      };
      return;
    }

    editorState.selectedNoteUids.clear();
    editorState.selectedBeatUids.clear();
    setCursorMs(xToMs(x));
    syncInspector();
  });

  editorCanvas.addEventListener("pointermove", (event) => {
    const rect = editorCanvas.getBoundingClientRect();
    const scaleX = CANVAS_WIDTH / rect.width;

    if (editorState.drag) {
      if (editorState.drag.type === "marquee") {
        const { x, y } = getCanvasLocalCoords(event);
        editorState.drag.currentX = x;
        editorState.drag.currentY = y;
        if (Math.abs(x - editorState.drag.startX) > 4 || Math.abs(y - editorState.drag.startY) > 4) {
          editorState.drag.moved = true;
          const minX = Math.min(editorState.drag.startX, x);
          const maxX = Math.max(editorState.drag.startX, x);
          const minY = Math.min(editorState.drag.startY, y);
          const maxY = Math.max(editorState.drag.startY, y);
          const nextSel = new Set(editorState.drag.baseSelected);
          for (const note of editorState.notes) {
            const nx1 = msToX(note.startMs);
            const nw = Math.max(5, (note.durationMs / 1000) * editorState.pxPerSec);
            const nx2 = nx1 + nw;
            const { noteY, noteH } = laneRect(note.lane);
            const ny1 = noteY;
            const ny2 = noteY + noteH;
            if (nx2 >= minX && nx1 <= maxX && ny2 >= minY && ny1 <= maxY) {
              nextSel.add(note.uid);
            }
          }
          editorState.selectedNoteUids = nextSel;
          editorState.lastSelectedKind = "note";
          syncInspector();
        }
        return;
      }

      if (editorState.drag.type === "marquee-beats") {
        const { x } = getCanvasLocalCoords(event);
        editorState.drag.currentX = x;
        if (Math.abs(x - editorState.drag.startX) > 4) {
          editorState.drag.moved = true;
          const minX = Math.min(editorState.drag.startX, x);
          const maxX = Math.max(editorState.drag.startX, x);
          const nextSel = new Set(editorState.drag.baseSelected);
          for (const beat of editorState.bpmBeats) {
            const bx = msToX(beat.timeMs);
            if (bx >= minX && bx <= maxX) {
              nextSel.add(beat.uid);
            }
          }
          editorState.selectedBeatUids = nextSel;
          editorState.lastSelectedKind = "beat";
          syncInspector();
        }
        return;
      }

      const dxCanvas = (event.clientX - editorState.drag.startClientX) * scaleX;
      const dMs = (dxCanvas / editorState.pxPerSec) * 1000;
      const { y: localY } = getCanvasLocalCoords(event);

      if (editorState.drag.type === "move-beat") {
        const beat = editorState.bpmBeats.find((b) => b.uid === editorState.drag.uid);
        if (!beat) return;
        const nextMs = Math.max(0, Math.round(editorState.drag.origTimeMs + dMs));
        if (nextMs !== beat.timeMs) {
          beat.timeMs = nextMs;
          editorState.drag.changed = true;
          syncInspector();
          updateBpmStatus();
          updateScrollBounds();
        }
        return;
      }

      if (editorState.drag.type === "move-beat-group") {
        let deltaMs = Math.round(dMs);
        if (editorState.drag.minOrigTimeMs + deltaMs < 0) {
          deltaMs = -editorState.drag.minOrigTimeMs;
        }
        const byUid = new Map(editorState.bpmBeats.map((b) => [b.uid, b]));
        for (const item of editorState.drag.origItems) {
          const b = byUid.get(item.uid);
          if (!b) continue;
          const nextMs = Math.max(0, Math.round(item.origTimeMs + deltaMs));
          if (nextMs !== b.timeMs) {
            b.timeMs = nextMs;
            editorState.drag.changed = true;
          }
        }
        if (editorState.drag.changed) {
          syncInspector();
          updateBpmStatus();
          updateScrollBounds();
        }
        return;
      }

      if (editorState.drag.type === "move-group") {
        let deltaMs = 0;
        const lockHorizontal = event.shiftKey && !editorState.drag.isDuplicateDrag;
        if (!lockHorizontal) {
          const snappedPrimary = snapValue(editorState.drag.primaryOrigStartMs + dMs);
          deltaMs = snappedPrimary - editorState.drag.primaryOrigStartMs;
          if (editorState.drag.minOrigStartMs + deltaMs < 0) {
            deltaMs = -editorState.drag.minOrigStartMs;
          }
        }
        const rawDeltaLane = yToLane(localY) - editorState.drag.primaryOrigLane;
        const deltaLane = Math.max(
          -editorState.drag.minOrigLane,
          Math.min(LANE_COUNT - 1 - editorState.drag.maxOrigLane, rawDeltaLane)
        );
        const byUid = new Map(editorState.notes.map((n) => [n.uid, n]));
        for (const item of editorState.drag.origItems) {
          const n = byUid.get(item.uid);
          if (!n) continue;
          const nextStart = Math.max(0, Math.round(item.origStartMs + deltaMs));
          const nextLane = item.origLane + deltaLane;
          if (nextStart !== n.startMs || nextLane !== n.lane) {
            n.startMs = nextStart;
            n.lane = nextLane;
            editorState.drag.changed = true;
          }
        }
        if (editorState.drag.changed) {
          syncInspector();
          updateScrollBounds();
          updateRecordStatus();
        }
        return;
      }

      const note = editorState.notes.find((n) => n.uid === editorState.drag.uid);
      if (!note) return;

      const prevStart = note.startMs;
      const prevDuration = note.durationMs;
      const prevLane = note.lane;

      if (editorState.drag.type === "move") {
        const lockHorizontal = event.shiftKey && !editorState.drag.isDuplicateDrag;
        note.startMs = lockHorizontal
          ? editorState.drag.origStartMs
          : Math.max(0, snapValue(editorState.drag.origStartMs + dMs));
        note.lane = yToLane(localY);
      } else if (editorState.drag.type === "resize-right") {
        const newEnd = snapValue(editorState.drag.origStartMs + editorState.drag.origDurationMs + dMs);
        note.durationMs = Math.max(MIN_DURATION_MS, newEnd - note.startMs);
      } else if (editorState.drag.type === "resize-left") {
        const origEnd = editorState.drag.origStartMs + editorState.drag.origDurationMs;
        const maxStart = origEnd - MIN_DURATION_MS;
        const newStart = Math.max(0, Math.min(maxStart, snapValue(editorState.drag.origStartMs + dMs)));
        note.startMs = newStart;
        note.durationMs = origEnd - newStart;
      }

      if (note.startMs !== prevStart || note.durationMs !== prevDuration || note.lane !== prevLane) {
        editorState.drag.changed = true;
      }

      syncInspector();
      updateScrollBounds();
      updateRecordStatus();
      return;
    }

    const { x, y } = getCanvasLocalCoords(event);
    if (hitTestBeat(x, y, false)) {
      editorCanvas.style.cursor = "ew-resize";
      return;
    }
    const hit = hitTestNote(x, y);
    if (hit) {
      editorCanvas.style.cursor = hit.mode === "move" ? "grab" : "ew-resize";
      return;
    }
    if (hitTestBeat(x, y, true)) {
      editorCanvas.style.cursor = "ew-resize";
      return;
    }
    editorCanvas.style.cursor = "default";
  });

  function finishCanvasDrag() {
    if (editorState.drag) {
      const drag = editorState.drag;
      editorState.drag = null;

      if (drag.type === "marquee") {
        if (!drag.moved) {
          if (!drag.additive) {
            editorState.selectedNoteUids.clear();
            editorState.selectedBeatUids.clear();
          }
          setCursorMs(xToMs(drag.startX));
        }
        syncInspector();
        return;
      }

      if (drag.type === "marquee-beats") {
        if (!drag.moved) {
          if (!drag.additive) {
            editorState.selectedBeatUids.clear();
          }
          editorState.lastSelectedKind = "beat";
          setCursorMs(xToMs(drag.startX));
        }
        syncInspector();
        return;
      }

      if (drag.isDuplicateDrag && !drag.changed && Array.isArray(drag.duplicateUids)) {
        const dupSet = new Set(drag.duplicateUids);
        editorState.notes = editorState.notes.filter((n) => !dupSet.has(n.uid));
        if (drag.preSnapshot) {
          editorState.selectedNoteUids = new Set(drag.preSnapshot.selectedNoteUids || []);
        }
        updateRecordStatus();
        syncInspector();
        return;
      }

      if (drag.changed && drag.preSnapshot) {
        pushUndoSnapshot(drag.preSnapshot);
      }

      if (drag.type === "move-beat" || drag.type === "move-beat-group") {
        sortBpmBeats();
        updateBpmStatus();
      } else {
        sortNotes();
      }
      syncInspector();
    }
  }

  editorCanvas.addEventListener("pointerup", finishCanvasDrag);
  editorCanvas.addEventListener("pointercancel", finishCanvasDrag);

  editorCanvas.addEventListener(
    "wheel",
    (event) => {
      if (!editorState.isOpen) return;

      // Ctrl + Wheel: zoom timeline centered on mouse cursor
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const { x } = getCanvasLocalCoords(event);
        const clampedX = Math.max(LANE_LABEL_WIDTH, x);
        const anchorMs = xToMs(clampedX);
        const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
        const nextPx = Math.max(60, Math.min(480, Math.round(editorState.pxPerSec * factor)));
        if (nextPx !== editorState.pxPerSec) {
          editorState.pxPerSec = nextPx;
          editorState.scrollMs = Math.max(
            0,
            anchorMs - ((clampedX - LANE_LABEL_WIDTH) / editorState.pxPerSec) * 1000
          );
          updateScrollBounds();
        }
        return;
      }

      // Shift + Wheel (or horizontal touchpad scroll): pan left/right along timeline
      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        const deltaPx = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        const deltaMs = (deltaPx / editorState.pxPerSec) * 1000 * 1.15;
        editorState.scrollMs = Math.max(0, editorState.scrollMs + deltaMs);
        updateScrollBounds();
      }
    },
    { passive: false }
  );

  editorCanvas.addEventListener("dblclick", (event) => {
    if (editorState.recordPhase !== "idle" || editorState.bpmRecordPhase !== "idle") return;
    const { x, y } = getCanvasLocalCoords(event);
    if (x < LANE_LABEL_WIDTH) return;

    // Double-click in ruler adds a BPM beat
    if (y <= RULER_HEIGHT + 4) {
      if (hitTestBeat(x, y, false)) return;
      pushUndoSnapshot();
      const beat = {
        uid: editorState.nextUid++,
        timeMs: Math.max(0, Math.round(xToMs(x))),
      };
      editorState.bpmBeats.push(beat);
      sortBpmBeats();
      setSingleSelectedBeat(beat.uid);
      editorState.lastSelectedKind = "beat";
      syncInspector();
      updateBpmStatus();
      updateScrollBounds();
      return;
    }

    // Double-click in track adds a note on the clicked lane
    if (y >= TRACK_TOP && y <= TRACK_BOTTOM) {
      if (hitTestNote(x, y)) return;
      pushUndoSnapshot();
      const startMs = Math.max(0, snapValue(xToMs(x)));
      const lane = yToLane(y);
      const note = {
        uid: editorState.nextUid++,
        lane,
        startMs,
        durationMs: 160,
      };
      editorState.notes.push(note);
      sortNotes();
      setSingleSelectedNote(note.uid);
      editorState.lastSelectedKind = "note";
      syncInspector();
      updateScrollBounds();
      updateRecordStatus();
    }
  });

  // Audio file upload controls
  audioBtn.addEventListener("click", () => {
    audioInput.click();
  });

  audioInput.addEventListener("change", async () => {
    const file = audioInput.files && audioInput.files[0];
    audioInput.value = "";
    if (!file) return;

    stopRecording();
    stopBpmRecording();
    stopPreview();

    audioStatusEl.textContent = `Загрузка: ${file.name}...`;
    const durationMs = await loadEditorAudioBlob(file, file.name, 0);
    if (!editorState.isOpen) return;
    editorState.pendingAudioOp = {
      mode: "replace",
      blob: file,
      fileName: file.name,
      durationMs,
    };
    updateRecordStatus();
  });

  audioRemoveBtn.addEventListener("click", () => {
    stopRecording();
    stopBpmRecording();
    stopPreview();
    clearEditorAudioElement();
    editorState.pendingAudioOp = { mode: "remove" };
    updateScrollBounds();
    updateRecordStatus();
  });

  function deleteSelectedNotes() {
    if (editorState.selectedNoteUids.size === 0) return;
    pushUndoSnapshot();
    editorState.notes = editorState.notes.filter((n) => !editorState.selectedNoteUids.has(n.uid));
    editorState.selectedNoteUids.clear();
    syncInspector();
    updateScrollBounds();
    updateRecordStatus();
  }

  function deleteSelectedBeats() {
    if (editorState.selectedBeatUids.size === 0) return;
    pushUndoSnapshot();
    editorState.bpmBeats = editorState.bpmBeats.filter((b) => !editorState.selectedBeatUids.has(b.uid));
    editorState.selectedBeatUids.clear();
    syncInspector();
    updateBpmStatus();
    updateScrollBounds();
  }

  // BPM & cursor controls
  bpmRecordToggleBtn.addEventListener("click", () => {
    if (editorState.bpmRecordPhase === "idle") {
      startBpmRecording();
    } else {
      stopBpmRecording();
    }
  });

  bpmRecordPadBtn.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handleBpmPressDown();
  });

  clearBpmBeatsBtn.addEventListener("click", () => {
    stopBpmRecording();
    if (editorState.bpmBeats.length === 0) return;
    pushUndoSnapshot();
    editorState.bpmBeats = [];
    editorState.selectedBeatUids.clear();
    syncInspector();
    updateBpmStatus();
    updateScrollBounds();
  });

  bpmCursorInput.addEventListener("change", () => {
    setCursorMs(bpmCursorInput.value, true);
  });

  cursorZeroBtn.addEventListener("click", () => {
    stopPreview();
    setCursorMs(0);
    editorState.scrollMs = 0;
    updateScrollBounds();
  });

  // Song lane mode selector
  laneModeSelect.addEventListener("change", () => {
    editorState.laneMode = laneModeSelect.value === "random" ? "random" : "fixed";
  });

  // Note recording & toolbar controls
  recordToggleBtn.addEventListener("click", () => {
    if (editorState.recordPhase === "idle") {
      startRecording();
    } else {
      stopRecording();
    }
  });

  for (const btn of recordPadBtns) {
    const lane = Number(btn.dataset.lane);
    btn.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      if (btn.disabled) return;
      editorState.recPointerLaneById.set(event.pointerId, lane);
      handleRecordLaneDown(lane);
    });
  }

  function releaseRecordPointer(event) {
    if (editorState.recPointerLaneById.has(event.pointerId)) {
      const lane = editorState.recPointerLaneById.get(event.pointerId);
      editorState.recPointerLaneById.delete(event.pointerId);
      if (editorState.recordPhase === "recording" && editorState.recActiveNotes[lane]) {
        handleRecordLaneUp(lane);
      }
    }
    if (editorState.bpmRecordPhase !== "idle") {
      handleBpmPressUp();
    }
  }

  window.addEventListener("pointerup", releaseRecordPointer);
  window.addEventListener("pointercancel", releaseRecordPointer);

  previewToggleBtn.addEventListener("click", () => {
    if (editorState.previewing) {
      stopPreview({ keepPosition: true });
    } else {
      startPreview();
    }
  });

  undoBtn.addEventListener("click", () => {
    performUndo();
  });

  function parseSnapSelect(rawVal) {
    if (!rawVal || rawVal === "0") return { type: "none" };
    if (rawVal.startsWith("bpm:")) {
      return { type: "bpm", division: Number(rawVal.slice(4)) || 4 };
    }
    if (rawVal.startsWith("ms:")) {
      return { type: "ms", stepMs: Number(rawVal.slice(3)) || 50 };
    }
    return { type: "none" };
  }

  snapSelect.addEventListener("change", () => {
    editorState.snapMode = parseSnapSelect(snapSelect.value);
  });

  quantizeNotesBtn.addEventListener("click", () => {
    if (editorState.notes.length === 0) return;

    if (editorState.snapMode.type === "none") {
      if (editorState.bpmBeats.length >= 2) {
        editorState.snapMode = { type: "bpm", division: 4 };
        snapSelect.value = "bpm:4";
      } else {
        recordStatusEl.textContent = "Выберите привязку (1/4, 1/8, 1/3, 1/6 BPM или мс)";
        return;
      }
    }

    if (editorState.snapMode.type === "bpm" && editorState.bpmBeats.length < 2) {
      recordStatusEl.textContent = "Запишите минимум 2 удара BPM для привязки";
      return;
    }

    pushUndoSnapshot();
    for (const note of editorState.notes) {
      const origEnd = note.startMs + note.durationMs;
      const snappedStart = snapValue(note.startMs);
      let newDuration = note.durationMs;

      // For long/hold notes, also snap release time to the grid
      if (note.durationMs > 240) {
        const snappedEnd = snapValue(origEnd);
        newDuration = Math.max(MIN_DURATION_MS, snappedEnd - snappedStart);
      }

      note.startMs = snappedStart;
      note.durationMs = newDuration;
    }

    sortNotes();
    syncInspector();
    updateScrollBounds();
    const label =
      editorState.snapMode.type === "bpm"
        ? `1/${editorState.snapMode.division} BPM`
        : `${editorState.snapMode.stepMs} мс`;
    recordStatusEl.textContent = `Примагничено к ${label} · Ноты: ${editorState.notes.length}`;
  });

  scrollRange.addEventListener("input", () => {
    editorState.scrollMs = Number(scrollRange.value) || 0;
  });

  async function saveCurrentSong() {
    const hasAudio = Boolean(editorState.audioObjectUrl);
    const saved = window.PianoSongs.upsertCustomSong({
      id: editorState.songId,
      name: songNameInput.value.trim() || "Моя песня",
      laneMode: editorState.laneMode,
      notes: editorState.notes.map((n) => ({
        lane: n.lane,
        startMs: n.startMs,
        durationMs: n.durationMs,
      })),
      bpmBeats: editorState.bpmBeats.map((b) => b.timeMs),
      hasAudio,
      audioFileName: hasAudio ? editorState.audioFileName : null,
      audioDurationMs: hasAudio ? editorState.audioDurationMs : 0,
    });

    if (editorState.pendingAudioOp) {
      if (editorState.pendingAudioOp.mode === "replace") {
        await window.PianoSongs.saveSongAudio(
          saved.id,
          editorState.pendingAudioOp.blob,
          editorState.pendingAudioOp.fileName,
          editorState.pendingAudioOp.durationMs
        );
      } else if (editorState.pendingAudioOp.mode === "remove") {
        await window.PianoSongs.deleteSongAudio(saved.id);
      }
      editorState.pendingAudioOp = null;
    }

    editorState.songId = saved.id;
    songNameInput.value = saved.name;
    return saved;
  }

  saveBtn.addEventListener("click", async () => {
    stopRecording();
    stopBpmRecording();
    stopPreview();
    if (editorState.notes.length === 0) {
      recordStatusEl.textContent = "Добавьте хотя бы 1 ноту перед сохранением";
      return;
    }
    saveBtn.disabled = true;
    savePlayBtn.disabled = true;
    try {
      const saved = await saveCurrentSong();
      recordStatusEl.textContent = `Сохранено: ${saved.name} (${saved.notes.length} нот)`;
      if (editorState.callbacks.onSave) {
        editorState.callbacks.onSave(saved);
      }
    } catch (err) {
      recordStatusEl.textContent = `Ошибка сохранения: ${(err && err.message) || "не удалось сохранить"}`;
    } finally {
      saveBtn.disabled = false;
      savePlayBtn.disabled = false;
    }
  });

  savePlayBtn.addEventListener("click", async () => {
    stopRecording();
    stopBpmRecording();
    stopPreview();
    if (editorState.notes.length === 0) {
      recordStatusEl.textContent = "Добавьте хотя бы 1 ноту перед запуском";
      return;
    }
    saveBtn.disabled = true;
    savePlayBtn.disabled = true;
    try {
      const saved = await saveCurrentSong();
      if (editorState.callbacks.onSaveAndPlay) {
        editorState.callbacks.onSaveAndPlay(saved);
      }
    } catch (err) {
      recordStatusEl.textContent = `Ошибка сохранения: ${(err && err.message) || "не удалось сохранить"}`;
    } finally {
      saveBtn.disabled = false;
      savePlayBtn.disabled = false;
    }
  });

  if (playFromCursorBtn) {
    playFromCursorBtn.addEventListener("click", async () => {
      stopRecording();
      stopBpmRecording();
      stopPreview();
      if (editorState.notes.length === 0) {
        recordStatusEl.textContent = "Добавьте хотя бы 1 ноту перед запуском";
        return;
      }
      const startMs = editorState.cursorMs;
      playFromCursorBtn.disabled = true;
      saveBtn.disabled = true;
      savePlayBtn.disabled = true;
      try {
        const saved = await saveCurrentSong();
        if (editorState.callbacks.onPlayFromCursor) {
          editorState.callbacks.onPlayFromCursor(saved, startMs);
        }
      } catch (err) {
        recordStatusEl.textContent = `Ошибка запуска: ${(err && err.message) || "не удалось сохранить"}`;
      } finally {
        playFromCursorBtn.disabled = false;
        saveBtn.disabled = false;
        savePlayBtn.disabled = false;
      }
    });
  }

  backBtn.addEventListener("click", () => {
    stopRecording();
    stopBpmRecording();
    stopPreview();
    if (editorState.callbacks.onBack) {
      editorState.callbacks.onBack();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (!editorState.isOpen) return;

    const tag = (document.activeElement && document.activeElement.tagName) || "";
    const inInput = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";

    if (event.code === "Space" && !inInput) {
      if (editorState.bpmRecordPhase !== "idle") {
        event.preventDefault();
        if (!event.repeat) {
          handleBpmPressDown();
        }
        return;
      }
      if (editorState.recordPhase === "idle") {
        event.preventDefault();
        if (!event.repeat) {
          if (editorState.previewing) {
            stopPreview({ keepPosition: true });
          } else {
            startPreview();
          }
        }
        return;
      }
    }

    if (editorState.recordPhase !== "idle" && !inInput) {
      const keys = getLaneKeys();
      const laneIdx = keys.findIndex((k) => k.code === event.code);
      if (laneIdx !== -1) {
        event.preventDefault();
        if (!event.repeat) {
          handleRecordLaneDown(laneIdx);
        }
        return;
      }
    }

    if ((event.ctrlKey || event.metaKey) && event.code === "KeyZ" && !event.shiftKey && !inInput) {
      event.preventDefault();
      performUndo();
      return;
    }

    if (
      (event.shiftKey || event.altKey) &&
      !event.ctrlKey &&
      !event.metaKey &&
      event.code === "KeyA" &&
      !inInput
    ) {
      if (editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
        if (editorState.selectedNoteUids.size >= 2) {
          event.preventDefault();
          const selected = editorState.notes.filter((n) => editorState.selectedNoteUids.has(n.uid));
          if (selected.length >= 2) {
            let minStart = Infinity;
            let maxStart = -Infinity;
            for (const n of selected) {
              if (n.startMs < minStart) minStart = n.startMs;
              if (n.startMs > maxStart) maxStart = n.startMs;
            }
            const midStart = Math.round((minStart + maxStart) / 2);
            pushUndoSnapshot();
            for (const n of selected) {
              n.startMs = midStart;
            }
            sortNotes();
            syncInspector();
            updateScrollBounds();
            recordStatusEl.textContent = `Выровнено нот: ${selected.length} (${(midStart / 1000).toFixed(2)} с)`;
          }
        }
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.code === "KeyA" && !inInput) {
      if (editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
        event.preventDefault();
        if (
          editorState.lastSelectedKind === "beat" ||
          (editorState.notes.length === 0 && editorState.bpmBeats.length > 0)
        ) {
          editorState.selectedBeatUids = new Set(editorState.bpmBeats.map((b) => b.uid));
          editorState.lastSelectedKind = "beat";
          bpmRecordStatusEl.textContent = `Выделено BPM: ${editorState.selectedBeatUids.size}`;
        } else {
          editorState.selectedNoteUids = new Set(editorState.notes.map((n) => n.uid));
          editorState.lastSelectedKind = "note";
        }
        syncInspector();
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.code === "KeyC" && !inInput) {
      if (editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
        if (editorState.lastSelectedKind === "beat" && editorState.selectedBeatUids.size > 0) {
          event.preventDefault();
          const selected = editorState.bpmBeats
            .filter((b) => editorState.selectedBeatUids.has(b.uid))
            .sort((a, b) => a.timeMs - b.timeMs);
          const minTime = selected[0].timeMs;
          editorState.clipboardBeats = selected.map((b) => ({
            relTimeMs: b.timeMs - minTime,
          }));
          editorState.clipboardKind = "beat";
          bpmRecordStatusEl.textContent = `Скопировано BPM: ${editorState.clipboardBeats.length}`;
        } else if (editorState.selectedNoteUids.size > 0) {
          event.preventDefault();
          const selected = editorState.notes
            .filter((n) => editorState.selectedNoteUids.has(n.uid))
            .sort((a, b) => a.startMs - b.startMs || a.lane - b.lane);
          const minStart = selected[0].startMs;
          editorState.clipboardNotes = selected.map((n) => ({
            relStartMs: n.startMs - minStart,
            durationMs: n.durationMs,
            lane: n.lane,
          }));
          editorState.clipboardKind = "note";
          recordStatusEl.textContent = `Скопировано нот: ${editorState.clipboardNotes.length}`;
        }
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.code === "KeyV" && !inInput) {
      if (editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
        if (editorState.clipboardKind === "beat" && editorState.clipboardBeats.length > 0) {
          event.preventDefault();
          pushUndoSnapshot();
          const pastedUids = [];
          for (const item of editorState.clipboardBeats) {
            const beat = {
              uid: editorState.nextUid++,
              timeMs: Math.max(0, Math.round(editorState.cursorMs + item.relTimeMs)),
            };
            editorState.bpmBeats.push(beat);
            pastedUids.push(beat.uid);
          }
          sortBpmBeats();
          editorState.selectedBeatUids = new Set(pastedUids);
          editorState.lastSelectedKind = "beat";
          syncInspector();
          updateBpmStatus();
          updateScrollBounds();
        } else if (editorState.clipboardNotes.length > 0) {
          event.preventDefault();
          pushUndoSnapshot();
          const pastedUids = [];
          for (const item of editorState.clipboardNotes) {
            const note = {
              uid: editorState.nextUid++,
              lane: item.lane,
              startMs: Math.max(0, Math.round(editorState.cursorMs + item.relStartMs)),
              durationMs: item.durationMs,
            };
            editorState.notes.push(note);
            pastedUids.push(note.uid);
          }
          sortNotes();
          editorState.selectedNoteUids = new Set(pastedUids);
          editorState.lastSelectedKind = "note";
          syncInspector();
          updateScrollBounds();
          updateRecordStatus();
        }
      }
      return;
    }

    if ((event.code === "ArrowUp" || event.code === "ArrowDown") && !inInput) {
      if (
        editorState.recordPhase === "idle" &&
        editorState.bpmRecordPhase === "idle" &&
        editorState.selectedNoteUids.size > 0
      ) {
        event.preventDefault();
        const step = event.code === "ArrowUp" ? 1 : -1; // Up = toward J (3), Down = toward F (0)
        const selected = editorState.notes.filter((n) => editorState.selectedNoteUids.has(n.uid));
        if (selected.length > 0) {
          let minLane = LANE_COUNT - 1;
          let maxLane = 0;
          for (const n of selected) {
            minLane = Math.min(minLane, n.lane);
            maxLane = Math.max(maxLane, n.lane);
          }
          const delta = Math.max(-minLane, Math.min(LANE_COUNT - 1 - maxLane, step));
          if (delta !== 0) {
            pushUndoSnapshot();
            for (const n of selected) {
              n.lane += delta;
            }
            sortNotes();
            syncInspector();
          }
        }
      }
      return;
    }

    if ((event.code === "Delete" || event.code === "Backspace") && !inInput) {
      if (editorState.recordPhase === "idle" && editorState.bpmRecordPhase === "idle") {
        if (editorState.lastSelectedKind === "beat" && editorState.selectedBeatUids.size > 0) {
          event.preventDefault();
          deleteSelectedBeats();
        } else if (editorState.selectedNoteUids.size > 0) {
          event.preventDefault();
          deleteSelectedNotes();
        }
      }
      return;
    }

    if (event.code === "Escape") {
      if (editorState.bpmRecordPhase !== "idle") {
        event.preventDefault();
        stopBpmRecording();
      } else if (editorState.recordPhase !== "idle") {
        event.preventDefault();
        stopRecording();
      }
    }
  });

  window.addEventListener("keyup", (event) => {
    if (!editorState.isOpen) return;
    if (event.code === "Space" && editorState.bpmRecordPhase !== "idle") {
      event.preventDefault();
      handleBpmPressUp();
      return;
    }
    if (editorState.recordPhase === "recording") {
      const keys = getLaneKeys();
      const laneIdx = keys.findIndex((k) => k.code === event.code);
      if (laneIdx !== -1) {
        event.preventDefault();
        handleRecordLaneUp(laneIdx);
      }
    }
  });

  async function open(song, callbacks) {
    if (callbacks) {
      editorState.callbacks = { ...editorState.callbacks, ...callbacks };
    }
    stopRecording();
    stopBpmRecording();
    stopPreview();
    clearEditorAudioElement();
    editorState.pendingAudioOp = null;

    if (song) {
      editorState.songId = song.id;
      songNameInput.value = song.name;
      editorState.laneMode = song.laneMode === "random" ? "random" : "fixed";
      editorState.notes = makeEditorNotes(song.notes);
      editorState.bpmBeats = makeEditorBpmBeats(song.bpmBeats);
    } else {
      editorState.songId = null;
      songNameInput.value = "Новый ритм";
      editorState.laneMode = "fixed";
      editorState.notes = [];
      editorState.bpmBeats = [];
    }
    laneModeSelect.value = editorState.laneMode;
    syncEditorKeyLabels();

    setSingleSelectedNote(editorState.notes[0] ? editorState.notes[0].uid : null);
    setSingleSelectedBeat(editorState.bpmBeats[0] ? editorState.bpmBeats[0].uid : null);
    editorState.undoStack = [];
    updateUndoButton();
    editorState.bpmBeatFlashes.clear();
    editorState.scrollMs = 0;
    setCursorMs(0);
    editorState.isOpen = true;
    syncInspector();
    updateBpmStatus();
    updateScrollBounds();
    updateRecordStatus();

    if (!editorState.rafId) {
      editorState.rafId = requestAnimationFrame(tickEditor);
    }

    if (song && song.hasAudio) {
      audioStatusEl.textContent = `Загрузка: ${song.audioFileName || "аудио"}...`;
      const record = await window.PianoSongs.loadSongAudio(song.id);
      if (editorState.isOpen && editorState.songId === song.id && record && record.blob) {
        await loadEditorAudioBlob(record.blob, record.fileName, record.durationMs);
        updateRecordStatus();
      } else if (editorState.isOpen && editorState.songId === song.id) {
        audioStatusEl.textContent = "Аудиофайл не найден";
      }
    }
  }

  window.addEventListener("blur", () => {
    if (!editorState.isOpen) return;
    if (editorState.recordPhase === "recording") {
      for (let l = 0; l < LANE_COUNT; l++) {
        if (editorState.recActiveNotes[l]) {
          handleRecordLaneUp(l);
        }
      }
      editorState.recPointerLaneById.clear();
    }
    if (editorState.bpmRecordPhase !== "idle") {
      handleBpmPressUp();
    }
    finishCanvasDrag();
  });

  function setSoundEnabled(enabled) {
    editorState.audioElement.volume = enabled ? 1 : 0;
    if (!enabled) {
      stopAllRecVoices();
    }
  }

  function close() {
    stopRecording();
    stopBpmRecording();
    stopPreview();
    clearEditorAudioElement();
    editorState.pendingAudioOp = null;
    editorState.isOpen = false;
    if (editorState.rafId) {
      cancelAnimationFrame(editorState.rafId);
      editorState.rafId = null;
    }
  }

  window.PianoEditor = {
    open,
    close,
    setSoundEnabled,
    isOpen: () => editorState.isOpen,
  };
})();
