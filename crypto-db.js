/**
 * Agenda Margot — Motore Cifratura AES-256-GCM (PBKDF2) + IndexedDB
 * Nessun dato in chiaro viene mai salvato su disco o nel codice.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'AgendaMargotSecureDB';
  const DB_VERSION = 1;
  const PBKDF2_ITERATIONS = 120000;
  const VERIFIER_PLAINTEXT = 'AGENDA_MARGOT_VERIFIED_V1';

  let dbInstance = null;
  let activeKey = null;
  let activeSaltB64 = null;

  function bytesToB64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function b64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('vault')) {
          db.createObjectStore('vault', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('photos')) {
          db.createObjectStore('photos', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        dbInstance = req.result;
        resolve(dbInstance);
      };
      req.onerror = () => reject(req.error);
    });
  }

  function idbGet(storeName, key) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    }));
  }

  function idbPut(storeName, value) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function idbDelete(storeName, key) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  function idbGetAll(storeName) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    }));
  }

  function idbClear(storeName) {
    return openDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }));
  }

  async function deriveKey(password, saltBytes) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256'
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJson(obj, keyOverride) {
    const k = keyOverride || activeKey;
    if (!k) throw new Error('Agenda bloccata.');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(obj));
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, encoded);
    return {
      iv: bytesToB64(iv),
      ct: bytesToB64(new Uint8Array(cipherBuf))
    };
  }

  async function decryptJson(payload, keyOverride) {
    const k = keyOverride || activeKey;
    if (!k) throw new Error('Agenda bloccata.');
    const iv = b64ToBytes(payload.iv);
    const ct = b64ToBytes(payload.ct);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, ct);
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  async function isInitialized() {
    const auth = await idbGet('meta', 'auth');
    return !!(auth && auth.salt && auth.verifier);
  }

  async function setupPassword(password) {
    if (!password || password.length < 8) {
      throw new Error('La password deve avere almeno 8 caratteri o cifre.');
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(password, salt);
    const verifier = await encryptJson({ check: VERIFIER_PLAINTEXT }, key);
    activeKey = key;
    activeSaltB64 = bytesToB64(salt);

    await idbPut('meta', {
      key: 'auth',
      salt: activeSaltB64,
      verifier
    });

    const emptyCore = { days: {} };
    const encCore = await encryptJson(emptyCore, key);
    await idbPut('vault', { key: 'core', iv: encCore.iv, ct: encCore.ct });
    return emptyCore;
  }

  async function unlock(password) {
    if (!password || password.length < 8) {
      throw new Error('Inserisci una password di almeno 8 caratteri o cifre.');
    }
    const auth = await idbGet('meta', 'auth');
    if (!auth) throw new Error('Agenda non inizializzata.');
    const salt = b64ToBytes(auth.salt);
    const key = await deriveKey(password, salt);
    try {
      const checkObj = await decryptJson(auth.verifier, key);
      if (!checkObj || checkObj.check !== VERIFIER_PLAINTEXT) {
        throw new Error('Password errata.');
      }
    } catch {
      throw new Error('Password errata. Riprova.');
    }
    activeKey = key;
    activeSaltB64 = auth.salt;
    return loadCoreData();
  }

  function lock() {
    activeKey = null;
    activeSaltB64 = null;
  }

  async function loadCoreData() {
    const rec = await idbGet('vault', 'core');
    if (!rec) return { days: {} };
    return decryptJson({ iv: rec.iv, ct: rec.ct });
  }

  async function saveCoreData(coreData) {
    const enc = await encryptJson(coreData);
    await idbPut('vault', { key: 'core', iv: enc.iv, ct: enc.ct });
  }

  async function savePhoto(photoObj) {
    const enc = await encryptJson(photoObj);
    await idbPut('photos', {
      id: photoObj.id,
      dateKey: photoObj.dateKey,
      iv: enc.iv,
      ct: enc.ct
    });
  }

  async function getPhoto(photoId) {
    const rec = await idbGet('photos', photoId);
    if (!rec) return null;
    return decryptJson({ iv: rec.iv, ct: rec.ct });
  }

  async function deletePhoto(photoId) {
    await idbDelete('photos', photoId);
  }

  async function getAllPhotosDecrypted() {
    const raw = await idbGetAll('photos');
    const out = [];
    for (const r of raw) {
      try {
        out.push(await decryptJson({ iv: r.iv, ct: r.ct }));
      } catch {
        // Ignora record illeggibili
      }
    }
    return out;
  }

  async function changePassword(newPassword) {
    if (!newPassword || newPassword.length < 8) {
      throw new Error('La nuova password deve avere almeno 8 caratteri o cifre.');
    }
    const core = await loadCoreData();
    const allPhotos = await getAllPhotosDecrypted();

    const newSalt = crypto.getRandomValues(new Uint8Array(16));
    const newKey = await deriveKey(newPassword, newSalt);
    const newVerifier = await encryptJson({ check: VERIFIER_PLAINTEXT }, newKey);

    await idbPut('meta', {
      key: 'auth',
      salt: bytesToB64(newSalt),
      verifier: newVerifier
    });

    const encCore = await encryptJson(core, newKey);
    await idbPut('vault', { key: 'core', iv: encCore.iv, ct: encCore.ct });

    for (const p of allPhotos) {
      const encP = await encryptJson(p, newKey);
      await idbPut('photos', { id: p.id, dateKey: p.dateKey, iv: encP.iv, ct: encP.ct });
    }

    activeKey = newKey;
    activeSaltB64 = bytesToB64(newSalt);
  }

  async function exportEncryptedBackup() {
    const auth = await idbGet('meta', 'auth');
    const core = await idbGet('vault', 'core');
    const photos = await idbGetAll('photos');
    return {
      format: 'AGENDA_MARGOT_ENCRYPTED_BACKUP',
      version: 1,
      exportedAt: new Date().toISOString(),
      auth,
      core,
      photos
    };
  }

  async function importEncryptedBackup(backupObj) {
    if (!backupObj || backupObj.format !== 'AGENDA_MARGOT_ENCRYPTED_BACKUP' || !backupObj.auth) {
      throw new Error('File di backup .margot non valido.');
    }
    await idbClear('meta');
    await idbClear('vault');
    await idbClear('photos');
    await idbPut('meta', backupObj.auth);
    if (backupObj.core) {
      await idbPut('vault', backupObj.core);
    }
    if (Array.isArray(backupObj.photos)) {
      for (const p of backupObj.photos) {
        await idbPut('photos', p);
      }
    }
    lock();
  }

  global.MargotVault = {
    isInitialized,
    setupPassword,
    unlock,
    lock,
    loadCoreData,
    saveCoreData,
    savePhoto,
    getPhoto,
    deletePhoto,
    getAllPhotosDecrypted,
    changePassword,
    exportEncryptedBackup,
    importEncryptedBackup
  };
})(window);
