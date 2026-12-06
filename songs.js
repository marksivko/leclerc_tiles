(() => {
  "use strict";

  const STORAGE_KEY = "piano_tiles_custom_songs_v1";
  const AUDIO_DB_NAME = "piano_tiles_audio_db_v1";
  const AUDIO_STORE_NAME = "audio_files";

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

  function loadCustomSongs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((song) => song && typeof song.id === "string" && Array.isArray(song.notes))
        .map((song) => ({
          id: song.id,
          name: String(song.name || "Без названия"),
          updatedAt: Number(song.updatedAt) || Date.now(),
          notes: normalizeNotes(song.notes),
          bpmBeats: normalizeBpmBeats(song.bpmBeats),
          hasAudio: Boolean(song.hasAudio),
          audioFileName: song.audioFileName ? String(song.audioFileName) : null,
          audioDurationMs: Math.max(0, Math.round(Number(song.audioDurationMs) || 0)),
        }));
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
        return { startMs, durationMs };
      })
      .sort((a, b) => a.startMs - b.startMs);
  }

  function upsertCustomSong(song) {
    const songs = loadCustomSongs();
    const existing = song.id ? songs.find((s) => s.id === song.id) : null;

    const normalized = {
      id: song.id || `song_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: (song.name || "").trim() || "Новая песня",
      updatedAt: Date.now(),
      notes: normalizeNotes(song.notes || []),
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
  };
})();
