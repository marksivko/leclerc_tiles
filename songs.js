(() => {
  "use strict";

  const STORAGE_KEY = "piano_tiles_custom_songs_v1";
  const STARS_STORAGE_KEY = "piano_tiles_stars_v1";
  const AUDIO_DB_NAME = "piano_tiles_audio_db_v1";
  const AUDIO_STORE_NAME = "audio_files";

  function loadAllStars() {
    try {
      const raw = localStorage.getItem(STARS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveAllStars(starsMap) {
    try {
      localStorage.setItem(STARS_STORAGE_KEY, JSON.stringify(starsMap));
    } catch {
      // ignore storage errors
    }
  }

  function getSongStars(songId) {
    if (!songId) return 0;
    const map = loadAllStars();
    const val = Number(map[songId]) || 0;
    return Math.max(0, Math.min(3, Math.round(val)));
  }

  function recordSongStars(songId, stars) {
    if (!songId) return 0;
    const clamped = Math.max(0, Math.min(3, Math.round(Number(stars) || 0)));
    const map = loadAllStars();
    const best = Math.max(Number(map[songId]) || 0, clamped);
    map[songId] = best;
    saveAllStars(map);
    return best;
  }

  function deleteSongStars(songId) {
    if (!songId) return;
    const map = loadAllStars();
    if (songId in map) {
      delete map[songId];
      saveAllStars(map);
    }
  }

  function formatStarsText(stars) {
    const n = Math.max(0, Math.min(3, Math.round(Number(stars) || 0)));
    return "★".repeat(n) + "☆".repeat(3 - n);
  }

  function openAudioDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB не поддерживается в этом браузере"));
        return;
      }
      const request = window.indexedDB.open(AUDIO_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE_NAME)) {
          db.createObjectStore(AUDIO_STORE_NAME, { keyPath: "songId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Ошибка открытия IndexedDB"));
    });
  }

  async function saveSongAudio(songId, blob, fileName, durationMs) {
    const db = await openAudioDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE_NAME, "readwrite");
      const store = tx.objectStore(AUDIO_STORE_NAME);
      store.put({
        songId,
        blob,
        fileName: String(fileName || "audio"),
        durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error("Ошибка сохранения аудиофайла"));
      };
    });
  }

  async function loadSongAudio(songId) {
    if (!songId) return null;
    try {
      const db = await openAudioDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(AUDIO_STORE_NAME, "readonly");
        const store = tx.objectStore(AUDIO_STORE_NAME);
        const req = store.get(songId);
        req.onsuccess = () => {
          db.close();
          resolve(req.result || null);
        };
        req.onerror = () => {
          db.close();
          reject(req.error);
        };
      });
    } catch {
      return null;
    }
  }

  async function deleteSongAudio(songId) {
    if (!songId) return;
    try {
      const db = await openAudioDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(AUDIO_STORE_NAME, "readwrite");
        const store = tx.objectStore(AUDIO_STORE_NAME);
        store.delete(songId);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      });
    } catch {
      // Ignore cleanup failures
    }
  }

  function normalizeBpmBeats(beats) {
    if (!Array.isArray(beats)) return [];
    return beats
      .map((b) => Math.max(0, Math.round(Number(b) || 0)))
      .sort((a, b) => a - b);
  }

  function normalizeLaneMode(mode, notes) {
    if (mode === "random" || mode === "fixed") return mode;
    if (Array.isArray(notes) && notes.some((n) => n && Number.isInteger(Number(n.lane)))) {
      return "fixed";
    }
    return "random";
  }

  function loadCustomSongs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((song) => song && typeof song.id === "string" && Array.isArray(song.notes))
        .map((song) => {
          const notes = normalizeNotes(song.notes);
          return {
            id: song.id,
            name: String(song.name || "Без названия"),
            updatedAt: Number(song.updatedAt) || Date.now(),
            notes,
            laneMode: normalizeLaneMode(song.laneMode, notes),
            bpmBeats: normalizeBpmBeats(song.bpmBeats),
            hasAudio: Boolean(song.hasAudio),
            audioFileName: song.audioFileName ? String(song.audioFileName) : null,
            audioDurationMs: Math.max(0, Math.round(Number(song.audioDurationMs) || 0)),
          };
        });
    } catch {
      return [];
    }
  }

  function saveCustomSongs(songs) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(songs));
  }

  function normalizeNotes(notes) {
    return notes
      .map((n) => {
        const startMs = Math.max(0, Math.round(Number(n.startMs) || 0));
        const durationMs = Math.max(60, Math.round(Number(n.durationMs) || 120));
        const rawLane = n.lane;
        const parsedLane = Number(rawLane);
        const hasValidLane =
          rawLane !== null &&
          rawLane !== undefined &&
          rawLane !== "" &&
          Number.isInteger(parsedLane) &&
          parsedLane >= 0 &&
          parsedLane < 4;
        return hasValidLane
          ? { startMs, durationMs, lane: parsedLane }
          : { startMs, durationMs };
      })
      .sort((a, b) => a.startMs - b.startMs || (a.lane ?? 0) - (b.lane ?? 0));
  }

  function upsertCustomSong(song) {
    const songs = loadCustomSongs();
    const existing = song.id ? songs.find((s) => s.id === song.id) : null;
    const notes = normalizeNotes(song.notes || []);

    const normalized = {
      id: song.id || `song_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: (song.name || "").trim() || "Новая песня",
      updatedAt: Number(song.updatedAt) > 0 ? Math.round(Number(song.updatedAt)) : Date.now(),
      notes,
      laneMode:
        song.laneMode !== undefined
          ? normalizeLaneMode(song.laneMode, notes)
          : existing
            ? normalizeLaneMode(existing.laneMode, notes)
            : normalizeLaneMode(undefined, notes),
      bpmBeats:
        song.bpmBeats !== undefined
          ? normalizeBpmBeats(song.bpmBeats)
          : existing
            ? normalizeBpmBeats(existing.bpmBeats)
            : [],
      hasAudio: song.hasAudio !== undefined ? Boolean(song.hasAudio) : Boolean(existing && existing.hasAudio),
      audioFileName:
        song.audioFileName !== undefined
          ? song.audioFileName
          : existing
            ? existing.audioFileName
            : null,
      audioDurationMs:
        song.audioDurationMs !== undefined
          ? Math.max(0, Math.round(Number(song.audioDurationMs) || 0))
          : existing
            ? existing.audioDurationMs
            : 0,
    };

    const existingIndex = songs.findIndex((s) => s.id === normalized.id);
    if (existingIndex >= 0) {
      songs[existingIndex] = normalized;
    } else {
      songs.unshift(normalized);
    }
    saveCustomSongs(songs);
    return normalized;
  }

  function deleteCustomSong(songId) {
    const songs = loadCustomSongs().filter((s) => s.id !== songId);
    saveCustomSongs(songs);
    deleteSongAudio(songId);
    deleteSongStars(songId);
    return songs;
  }

  function getCustomSongById(songId) {
    return loadCustomSongs().find((s) => s.id === songId) || null;
  }

  function formatDurationSeconds(notes, audioDurationMs = 0) {
    let maxEndMs = Number(audioDurationMs) || 0;
    if (notes && notes.length > 0) {
      for (const n of notes) {
        maxEndMs = Math.max(maxEndMs, n.startMs + n.durationMs);
      }
    }
    return `${(maxEndMs / 1000).toFixed(1)} с`;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("Ошибка чтения аудиофайла"));
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl) {
    const commaIdx = dataUrl.indexOf(",");
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : "audio/mpeg";
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  async function exportSongsToPayload(songIds = null) {
    const allSongs = loadCustomSongs();
    const targetSongs =
      Array.isArray(songIds) && songIds.length > 0
        ? allSongs.filter((s) => songIds.includes(s.id))
        : allSongs;

    const exported = [];
    for (const song of targetSongs) {
      let audioDataUrl = null;
      if (song.hasAudio) {
        const record = await loadSongAudio(song.id);
        if (record && record.blob) {
          audioDataUrl = await blobToDataUrl(record.blob);
        }
      }
      exported.push({
        id: song.id,
        name: song.name,
        updatedAt: song.updatedAt,
        notes: normalizeNotes(song.notes),
        laneMode: normalizeLaneMode(song.laneMode, song.notes),
        bpmBeats: normalizeBpmBeats(song.bpmBeats),
        hasAudio: Boolean(audioDataUrl),
        audioFileName: audioDataUrl ? song.audioFileName : null,
        audioDurationMs: audioDataUrl ? song.audioDurationMs : 0,
        audioDataUrl,
      });
    }

    return {
      version: 1,
      exportedAt: Date.now(),
      songs: exported,
    };
  }

  async function importSongsFromPayload(payload, { skipExisting = false, onlyIfNewer = false } = {}) {
    if (!payload || typeof payload !== "object") return 0;
    const rawList = Array.isArray(payload.songs)
      ? payload.songs
      : Array.isArray(payload)
        ? payload
        : payload.notes
          ? [payload]
          : [];

    const existingById = new Map(loadCustomSongs().map((s) => [s.id, s]));
    let importedCount = 0;

    for (const item of rawList) {
      if (!item || !Array.isArray(item.notes)) continue;
      const existing = item.id ? existingById.get(item.id) : null;
      if (existing) {
        if (skipExisting) continue;
        if (onlyIfNewer) {
          const incomingUpdated = Number(item.updatedAt) || 0;
          const localUpdated = Number(existing.updatedAt) || 0;
          if (incomingUpdated <= localUpdated) continue;
        }
      }

      let audioBlob = null;
      if (typeof item.audioDataUrl === "string" && item.audioDataUrl.startsWith("data:")) {
        try {
          audioBlob = dataUrlToBlob(item.audioDataUrl);
        } catch {
          audioBlob = null;
        }
      }

      const hasAudio = Boolean(audioBlob);
      const saved = upsertCustomSong({
        id: item.id || undefined,
        name: item.name || "Импортированная песня",
        updatedAt: Number(item.updatedAt) || Date.now(),
        notes: item.notes,
        laneMode: item.laneMode,
        bpmBeats: item.bpmBeats || [],
        hasAudio,
        audioFileName: hasAudio ? item.audioFileName || "audio" : null,
        audioDurationMs: hasAudio ? item.audioDurationMs || 0 : 0,
      });

      if (audioBlob) {
        await saveSongAudio(saved.id, audioBlob, saved.audioFileName, saved.audioDurationMs);
      }
      existingById.set(saved.id, saved);
      importedCount += 1;
    }

    return importedCount;
  }

  async function loadBuiltinSongsFromServer() {
    try {
      const response = await fetch(`builtin_songs.json?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) return 0;
      const payload = await response.json();
      return await importSongsFromPayload(payload, { onlyIfNewer: true });
    } catch {
      return 0;
    }
  }

  window.PianoSongs = {
    loadCustomSongs,
    saveCustomSongs,
    normalizeNotes,
    normalizeBpmBeats,
    upsertCustomSong,
    deleteCustomSong,
    getCustomSongById,
    formatDurationSeconds,
    saveSongAudio,
    loadSongAudio,
    deleteSongAudio,
    exportSongsToPayload,
    importSongsFromPayload,
    loadBuiltinSongsFromServer,
    getSongStars,
    recordSongStars,
    deleteSongStars,
    formatStarsText,
  };
})();
