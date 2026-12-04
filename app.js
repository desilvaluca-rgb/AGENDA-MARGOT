/**
 * Agenda Margot — Applicazione Principale
 * Calendario Anno/Mese/Giorno senza orari, Note libere, Studio Foto, Alert PC/Cellulare, Backup cifrato.
 */
(function () {
  'use strict';

  const MONTHS_IT = [
    'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'
  ];
  const MONTHS_SHORT = ['Gen', 'Feb', 'Mar', 'Apr', 'Mag', 'Giu', 'Lug', 'Ago', 'Set', 'Ott', 'Nov', 'Dic'];
  const WEEKDAYS_IT = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];

  const state = {
    isSetupMode: false,
    core: { days: {} }, // { "YYYY-MM-DD": { notes: [...], photoIds: [...] } }
    viewYear: new Date().getFullYear(),
    viewMonth: new Date().getMonth(),
    selectedDateKey: null, // "YYYY-MM-DD"
    editingNoteId: null,
    selectedNoteColor: 'ivory',
    undoStack: [''],
    undoIndex: 0,
    photoCache: new Map(), // photoId -> decrypted photoObj
    moveContext: null,     // { kind: 'note'|'photo', id, fromDate }
    alertContext: null,    // { dateKey, noteId }
    photoEditor: null,     // { photoObj, img, rot, flipH, flipV, brightness, contrast, saturate, grayscale, sepia }
    alertTimer: null
  };

  const $ = (id) => document.getElementById(id);

  // ======================== UTILITY DATE & ID ========================
  function pad2(n) { return String(n).padStart(2, '0'); }

  function toDateKey(year, month0, day) {
    return `${year}-${pad2(month0 + 1)}-${pad2(day)}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function todayKey() {
    const now = new Date();
    return toDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function formatItalianDate(key) {
    const d = parseDateKey(key);
    return {
      weekday: WEEKDAYS_IT[d.getDay()],
      full: `${d.getDate()} ${MONTHS_IT[d.getMonth()]} ${d.getFullYear()}`
    };
  }

  function makeId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function ensureDay(dateKey) {
    if (!state.core.days[dateKey]) {
      state.core.days[dateKey] = { notes: [], photoIds: [] };
    }
    if (!Array.isArray(state.core.days[dateKey].notes)) state.core.days[dateKey].notes = [];
    if (!Array.isArray(state.core.days[dateKey].photoIds)) state.core.days[dateKey].photoIds = [];
    return state.core.days[dateKey];
  }

  function cleanupDayIfEmpty(dateKey) {
    const day = state.core.days[dateKey];
    if (day && day.notes.length === 0 && day.photoIds.length === 0) {
      delete state.core.days[dateKey];
    }
  }

  function showToast(msg, duration = 3500) {
    const box = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function playAlertChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const notes = [587.33, 880.0, 1174.66];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + i * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.14);
        osc.stop(ctx.currentTime + i * 0.14 + 0.36);
      });
    } catch {
      // AudioContext bloccato prima dell'interazione
    }
  }

  // ======================== PERSISTENZA CIFRATA ========================
  async function persistCore() {
    await MargotVault.saveCoreData(state.core);
    updateAlertsBadge();
  }

  // ======================== LOCK SCREEN ========================
  async function initLockScreen() {
    const initialized = await MargotVault.isInitialized();
    state.isSetupMode = !initialized;

    $('lock-password').value = '';
    $('lock-password-confirm').value = '';
    $('lock-error').classList.add('hidden');
    updatePassMeter();

    if (state.isSetupMode) {
      $('lock-subtitle').textContent = 'Primo accesso: scegli la tua password privata (almeno 8 cifre o caratteri)';
      $('lock-confirm-group').classList.remove('hidden');
      $('lock-password-confirm').required = true;
      $('lock-submit-btn').textContent = '🔐 Crea Password e Apri Agenda Margot';
    } else {
      $('lock-subtitle').textContent = 'Diario privato cifrato — Inserisci la tua password per accedere';
      $('lock-confirm-group').classList.add('hidden');
      $('lock-password-confirm').required = false;
      $('lock-submit-btn').textContent = '🔓 Sblocca Agenda Margot';
    }

    $('lock-screen').classList.remove('hidden');
    $('app-shell').classList.add('hidden');
    setTimeout(() => $('lock-password').focus(), 100);
  }

  function updatePassMeter() {
    const len = $('lock-password').value.length;
    $('pass-len').textContent = String(len);
    $('pass-meter').classList.toggle('ok', len >= 8);
  }

  function showLockError(msg) {
    const el = $('lock-error');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  async function handleLockSubmit(e) {
    e.preventDefault();
    $('lock-error').classList.add('hidden');
    const pass = $('lock-password').value;
    if (pass.length < 8) {
      showLockError('La password deve contenere almeno 8 caratteri o cifre.');
      return;
    }

    try {
      if (state.isSetupMode) {
        const conf = $('lock-password-confirm').value;
        if (pass !== conf) {
          showLockError('Le due password non coincidono.');
          return;
        }
        state.core = await MargotVault.setupPassword(pass);
        showToast('🔐 Agenda Margot creata e protetta con AES-256!');
      } else {
        state.core = await MargotVault.unlock(pass);
      }
      enterApp();
    } catch (err) {
      showLockError(err.message || 'Errore di accesso.');
    }
  }

  function enterApp() {
    $('lock-screen').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    const now = new Date();
    state.viewYear = now.getFullYear();
    state.viewMonth = now.getMonth();
    renderYearSelect();
    renderMonthPills();
    showCalendarView();
    updateAlertsBadge();
    startAlertWatcher();
  }

  function lockNow() {
    if (state.alertTimer) {
      clearInterval(state.alertTimer);
      state.alertTimer = null;
    }
    state.photoCache.clear();
    state.core = { days: {} };
    state.selectedDateKey = null;
    MargotVault.lock();
    initLockScreen();
  }

  // ======================== CALENDARIO (ANNO -> MESE -> GIORNO) ========================
  function renderYearSelect() {
    const sel = $('year-select');
    sel.innerHTML = '';
    const startY = Math.min(2020, state.viewYear - 5);
    const endY = Math.max(2040, state.viewYear + 10);
    for (let y = startY; y <= endY; y++) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      if (y === state.viewYear) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  function renderMonthPills() {
    const wrap = $('month-pills');
    wrap.innerHTML = '';
    MONTHS_SHORT.forEach((mLabel, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'month-pill' + (idx === state.viewMonth ? ' active' : '');
      btn.textContent = mLabel;
      btn.addEventListener('click', () => {
        state.viewMonth = idx;
        renderMonthPills();
        renderCalendarGrid();
      });
      wrap.appendChild(btn);
    });
  }

  function renderCalendarGrid() {
    $('calendar-month-title').textContent = `${MONTHS_IT[state.viewMonth]} ${state.viewYear}`;
    const grid = $('calendar-grid');
    grid.innerHTML = '';

    const firstDay = new Date(state.viewYear, state.viewMonth, 1);
    const daysInMonth = new Date(state.viewYear, state.viewMonth + 1, 0).getDate();
    // Lunedì = 0 ... Domenica = 6
    const startOffset = (firstDay.getDay() + 6) % 7;
    const tKey = todayKey();

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('div');
      empty.className = 'day-cell empty';
      grid.appendChild(empty);
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const key = toDateKey(state.viewYear, state.viewMonth, d);
      const dayData = state.core.days[key];
      const nNotes = dayData ? dayData.notes.length : 0;
      const nPhotos = dayData ? dayData.photoIds.length : 0;
      const nAlerts = dayData ? dayData.notes.filter((n) => n.alert && n.alert.datetime).length : 0;

      const cell = document.createElement('div');
      cell.className = 'day-cell';
      if (key === tKey) cell.classList.add('today');
      if (nNotes > 0 || nPhotos > 0) cell.classList.add('has-content');

      const num = document.createElement('div');
      num.className = 'day-num';
      num.textContent = String(d);
      cell.appendChild(num);

      const ind = document.createElement('div');
      ind.className = 'day-indicators';
      if (nNotes > 0) {
        const sp = document.createElement('span');
        sp.className = 'day-pill note';
        sp.textContent = `📝 ${nNotes}`;
        ind.appendChild(sp);
      }
      if (nPhotos > 0) {
        const sp = document.createElement('span');
        sp.className = 'day-pill photo';
        sp.textContent = `📷 ${nPhotos}`;
        ind.appendChild(sp);
      }
      if (nAlerts > 0) {
        const sp = document.createElement('span');
        sp.className = 'day-pill alert';
        sp.textContent = `🔔 ${nAlerts}`;
        ind.appendChild(sp);
      }
      cell.appendChild(ind);

      cell.addEventListener('click', () => openDayPage(key));
      grid.appendChild(cell);
    }
  }

  function showCalendarView() {
    $('day-view').classList.add('hidden');
    $('calendar-view').classList.remove('hidden');
    renderYearSelect();
    renderMonthPills();
    renderCalendarGrid();
  }

  // ======================== PAGINA DEL GIORNO (SENZA ORARI) ========================
  async function openDayPage(dateKey) {
    state.selectedDateKey = dateKey;
    const d = parseDateKey(dateKey);
    state.viewYear = d.getFullYear();
    state.viewMonth = d.getMonth();

    const formatted = formatItalianDate(dateKey);
    $('day-weekday-label').textContent = formatted.weekday;
    $('day-full-title').textContent = formatted.full;

    resetNoteEditor();
    $('calendar-view').classList.add('hidden');
    $('day-view').classList.remove('hidden');

    renderNotesList();
    await renderPhotosGrid();
  }

  function stepDay(delta) {
    if (!state.selectedDateKey) return;
    const d = parseDateKey(state.selectedDateKey);
    d.setDate(d.getDate() + delta);
    openDayPage(toDateKey(d.getFullYear(), d.getMonth(), d.getDate()));
  }

  // ======================== SEZIONE NOTE LIBERE + TOOLBAR ========================
  function pushUndoSnapshot(text) {
    if (state.undoStack[state.undoIndex] === text) return;
    state.undoStack = state.undoStack.slice(0, state.undoIndex + 1);
    state.undoStack.push(text);
    if (state.undoStack.length > 60) state.undoStack.shift();
    state.undoIndex = state.undoStack.length - 1;
  }

  function resetNoteEditor() {
    state.editingNoteId = null;
    state.selectedNoteColor = 'ivory';
    $('note-title-input').value = '';
    $('note-body-input').value = '';
    $('editor-status').textContent = 'Nuova nota libera';
    $('btn-cancel-edit-note').classList.add('hidden');
    state.undoStack = [''];
    state.undoIndex = 0;
    updateColorSwatches();
  }

  function updateColorSwatches() {
    document.querySelectorAll('#note-color-swatches .swatch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.color === state.selectedNoteColor);
    });
  }

  function loadNoteIntoEditor(note) {
    state.editingNoteId = note.id;
    state.selectedNoteColor = note.color || 'ivory';
    $('note-title-input').value = note.title || '';
    $('note-body-input').value = note.body || '';
    $('editor-status').textContent = '✏️ Modifica nota esistente';
    $('btn-cancel-edit-note').classList.remove('hidden');
    state.undoStack = [note.body || ''];
    state.undoIndex = 0;
    updateColorSwatches();
    $('note-body-input').focus();
    $('note-editor-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function saveCurrentNote(openAlertAfter = false) {
    if (!state.selectedDateKey) return;
    const title = $('note-title-input').value.trim();
    const body = $('note-body-input').value;
    if (!title && !body.trim()) {
      showToast('Scrivi almeno un titolo o un testo per salvare la nota.');
      return;
    }

    const day = ensureDay(state.selectedDateKey);
    let savedNote = null;

    if (state.editingNoteId) {
      const existing = day.notes.find((n) => n.id === state.editingNoteId);
      if (existing) {
        existing.title = title;
        existing.body = body;
        existing.color = state.selectedNoteColor;
        existing.updatedAt = new Date().toISOString();
        savedNote = existing;
      }
    }

    if (!savedNote) {
      savedNote = {
        id: makeId('note'),
        title,
        body,
        color: state.selectedNoteColor,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        alert: null
      };
      day.notes.unshift(savedNote);
    }

    await persistCore();
    resetNoteEditor();
    renderNotesList();
    showToast('💾 Nota salvata!');

    if (openAlertAfter && savedNote) {
      openAlertModal(state.selectedDateKey, savedNote.id);
    }
  }

  function renderNotesList() {
    const container = $('notes-list');
    container.innerHTML = '';
    const day = state.core.days[state.selectedDateKey];
    const notes = day ? day.notes : [];

    if (notes.length === 0) {
      container.innerHTML = '<div class="empty-state">Nessuna nota salvata in questo giorno.<br>Scrivi qui sopra e clicca <strong>Salva Nota</strong>.</div>';
      return;
    }

    notes.forEach((note, idx) => {
      const card = document.createElement('article');
      card.className = `note-card color-${note.color || 'ivory'}`;

      const hdr = document.createElement('div');
      hdr.className = 'note-card-header';
      const h4 = document.createElement('h4');
      h4.className = 'note-card-title';
      h4.textContent = note.title || 'Nota libera';
      hdr.appendChild(h4);
      card.appendChild(hdr);

      if (note.body) {
        const bodyEl = document.createElement('div');
        bodyEl.className = 'note-card-body';
        bodyEl.textContent = note.body;
        card.appendChild(bodyEl);
      }

      if (note.alert && note.alert.datetime) {
        const chip = document.createElement('div');
        chip.className = 'note-alert-chip' + (note.alert.fired ? ' fired' : '');
        const dtStr = note.alert.datetime.replace('T', ' alle ');
        chip.textContent = note.alert.fired
          ? `✅ Notifica già inviata (${dtStr})`
          : `🔔 Notifica programmata: ${dtStr}`;
        card.appendChild(chip);
      }

      const actions = document.createElement('div');
      actions.className = 'note-card-actions';

      const mkBtn = (label, cls, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn ${cls} btn-xs`;
        b.textContent = label;
        b.addEventListener('click', fn);
        actions.appendChild(b);
      };

      mkBtn('✏️ Modifica', 'btn-ghost', () => loadNoteIntoEditor(note));
      mkBtn('🔔 Notifica', 'btn-gold', () => openAlertModal(state.selectedDateKey, note.id));
      mkBtn('📅 Sposta', 'btn-ghost', () => openMoveModal('note', note.id, state.selectedDateKey));
      mkBtn('📋 Duplica', 'btn-ghost', async () => {
        const copy = JSON.parse(JSON.stringify(note));
        copy.id = makeId('note');
        copy.title = copy.title ? `${copy.title} (copia)` : 'Copia nota';
        copy.alert = null;
        day.notes.splice(idx + 1, 0, copy);
        await persistCore();
        renderNotesList();
        showToast('📋 Nota duplicata');
      });
      if (idx > 0) {
        mkBtn('▲', 'btn-ghost', async () => {
          [day.notes[idx - 1], day.notes[idx]] = [day.notes[idx], day.notes[idx - 1]];
          await persistCore();
          renderNotesList();
        });
      }
      if (idx < notes.length - 1) {
        mkBtn('▼', 'btn-ghost', async () => {
          [day.notes[idx + 1], day.notes[idx]] = [day.notes[idx], day.notes[idx + 1]];
          await persistCore();
          renderNotesList();
        });
      }
      mkBtn('📤 .txt', 'btn-ghost', () => {
        const content = `${formatItalianDate(state.selectedDateKey).full}\n${note.title || 'Nota'}\n\n${note.body || ''}`;
        downloadBlob(new Blob([content], { type: 'text/plain;charset=utf-8' }), `AgendaMargot_${state.selectedDateKey}.txt`);
      });
      mkBtn('🗑️', 'btn-outline-danger', async () => {
        if (!confirm('Eliminare questa nota?')) return;
        day.notes = day.notes.filter((n) => n.id !== note.id);
        cleanupDayIfEmpty(state.selectedDateKey);
        await persistCore();
        if (state.editingNoteId === note.id) resetNoteEditor();
        renderNotesList();
        showToast('🗑️ Nota eliminata');
      });

      card.appendChild(actions);
      container.appendChild(card);
    });
  }

  // Toolbar azioni Cut / Copy / Paste / Undo / Redo
  function setupNoteToolbar() {
    const ta = $('note-body-input');

    ta.addEventListener('input', () => pushUndoSnapshot(ta.value));

    $('tool-cut').addEventListener('click', async () => {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const selected = start !== end ? ta.value.slice(start, end) : ta.value;
      if (!selected) return;
      try { await navigator.clipboard.writeText(selected); } catch {}
      if (start !== end) {
        ta.value = ta.value.slice(0, start) + ta.value.slice(end);
        ta.setSelectionRange(start, start);
      } else {
        ta.value = '';
      }
      pushUndoSnapshot(ta.value);
      ta.focus();
      showToast('✂️ Testo tagliato negli appunti');
    });

    $('tool-copy').addEventListener('click', async () => {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const selected = start !== end ? ta.value.slice(start, end) : ta.value;
      if (!selected) return;
      try {
        await navigator.clipboard.writeText(selected);
        showToast('📋 Testo copiato negli appunti');
      } catch {
        ta.select();
        document.execCommand('copy');
        showToast('📋 Testo copiato');
      }
    });

    $('tool-paste').addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (!clip) { showToast('Appunti vuoti'); return; }
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = ta.value.slice(0, start) + clip + ta.value.slice(end);
        const pos = start + clip.length;
        ta.setSelectionRange(pos, pos);
        pushUndoSnapshot(ta.value);
        ta.focus();
        showToast('📥 Testo incollato');
      } catch {
        showToast('Usa Ctrl+V (o tieni premuto -> Incolla su cellulare) per incollare.');
      }
    });

    $('tool-undo').addEventListener('click', () => {
      if (state.undoIndex > 0) {
        state.undoIndex--;
        ta.value = state.undoStack[state.undoIndex];
        ta.focus();
      }
    });

    $('tool-redo').addEventListener('click', () => {
      if (state.undoIndex < state.undoStack.length - 1) {
        state.undoIndex++;
        ta.value = state.undoStack[state.undoIndex];
        ta.focus();
      }
    });

    $('tool-select-all').addEventListener('click', () => {
      ta.focus();
      ta.select();
    });

    $('tool-clear-text').addEventListener('click', () => {
      if (!ta.value) return;
      ta.value = '';
      pushUndoSnapshot('');
      ta.focus();
    });
  }

  // ======================== SEZIONE FOTO (IMPORT / EXPORT / EDIT / MOVE) ========================
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const MAX_DIM = 1600;
          let w = img.naturalWidth;
          let h = img.naturalHeight;
          if (w > MAX_DIM || h > MAX_DIM) {
            if (w >= h) { h = Math.round((h * MAX_DIM) / w); w = MAX_DIM; }
            else { w = Math.round((w * MAX_DIM) / h); h = MAX_DIM; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        };
        img.onerror = () => reject(new Error('Immagine non valida.'));
        img.src = reader.result;
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function importPhotoFiles(fileList) {
    if (!state.selectedDateKey || !fileList || fileList.length === 0) return;
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) {
      showToast('Seleziona almeno un file immagine.');
      return;
    }

    const day = ensureDay(state.selectedDateKey);
    let added = 0;
    for (const file of files) {
      try {
        const dataUrl = await compressImageFile(file);
        const photoObj = {
          id: makeId('photo'),
          dateKey: state.selectedDateKey,
          caption: file.name ? file.name.replace(/\.[^.]+$/, '') : '',
          dataUrl,
          createdAt: new Date().toISOString()
        };
        await MargotVault.savePhoto(photoObj);
        state.photoCache.set(photoObj.id, photoObj);
        day.photoIds.push(photoObj.id);
        added++;
      } catch (err) {
        console.error(err);
      }
    }

    if (added > 0) {
      await persistCore();
      await renderPhotosGrid();
      showToast(`📷 Importate ${added} foto cifrate nel giorno!`);
    }
  }

  async function loadPhotoCached(photoId) {
    if (state.photoCache.has(photoId)) return state.photoCache.get(photoId);
    const p = await MargotVault.getPhoto(photoId);
    if (p) state.photoCache.set(photoId, p);
    return p;
  }

  async function renderPhotosGrid() {
    const grid = $('photos-grid');
    grid.innerHTML = '';
    const day = state.core.days[state.selectedDateKey];
    const photoIds = day ? day.photoIds : [];

    if (photoIds.length === 0) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">Nessuna foto in questo giorno.<br>Importa dal PC, dalla galleria del cellulare o scatta una foto.</div>';
      return;
    }

    for (let idx = 0; idx < photoIds.length; idx++) {
      const pid = photoIds[idx];
      const photo = await loadPhotoCached(pid);
      if (!photo) continue;

      const card = document.createElement('div');
      card.className = 'photo-card';

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'photo-thumb-wrap';
      const img = document.createElement('img');
      img.src = photo.dataUrl;
      img.alt = photo.caption || 'Foto Agenda Margot';
      thumbWrap.appendChild(img);
      thumbWrap.addEventListener('click', () => openLightbox(photo));
      card.appendChild(thumbWrap);

      const info = document.createElement('div');
      info.className = 'photo-card-info';

      const cap = document.createElement('div');
      cap.className = 'photo-caption';
      cap.textContent = photo.caption || 'Senza didascalia';
      cap.title = photo.caption || '';
      info.appendChild(cap);

      const acts = document.createElement('div');
      acts.className = 'photo-actions';

      const mkBtn = (label, title, cls, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn ${cls} btn-xs`;
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', fn);
        acts.appendChild(b);
      };

      mkBtn('🎨', 'Modifica foto e didascalia', 'btn-gold', () => openPhotoEditor(photo));
      mkBtn('📅', 'Sposta foto in un altro giorno', 'btn-ghost', () => openMoveModal('photo', photo.id, state.selectedDateKey));
      mkBtn('⬇️', 'Esporta / Scarica foto', 'btn-ghost', () => {
        const safeName = (photo.caption || photo.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        downloadDataUrl(photo.dataUrl, `Margot_${state.selectedDateKey}_${safeName}.jpg`);
      });
      if (idx > 0) {
        mkBtn('◀', 'Sposta a sinistra', 'btn-ghost', async () => {
          [day.photoIds[idx - 1], day.photoIds[idx]] = [day.photoIds[idx], day.photoIds[idx - 1]];
          await persistCore();
          await renderPhotosGrid();
        });
      }
      if (idx < photoIds.length - 1) {
        mkBtn('▶', 'Sposta a destra', 'btn-ghost', async () => {
          [day.photoIds[idx + 1], day.photoIds[idx]] = [day.photoIds[idx], day.photoIds[idx + 1]];
          await persistCore();
          await renderPhotosGrid();
        });
      }
      mkBtn('🗑️', 'Elimina foto', 'btn-outline-danger', async () => {
        if (!confirm('Eliminare definitivamente questa foto?')) return;
        day.photoIds = day.photoIds.filter((id) => id !== photo.id);
        state.photoCache.delete(photo.id);
        await MargotVault.deletePhoto(photo.id);
        cleanupDayIfEmpty(state.selectedDateKey);
        await persistCore();
        await renderPhotosGrid();
        showToast('🗑️ Foto eliminata');
      });

      info.appendChild(acts);
      card.appendChild(info);
      grid.appendChild(card);
    }
  }

  function openLightbox(photo) {
    $('lightbox-img').src = photo.dataUrl;
    $('lightbox-caption').textContent = photo.caption || formatItalianDate(photo.dateKey).full;
    $('lightbox-download-btn').onclick = () => {
      const safeName = (photo.caption || photo.id).replace(/[^a-zA-Z0-9_-]/g, '_');
      downloadDataUrl(photo.dataUrl, `Margot_${photo.dateKey}_${safeName}.jpg`);
    };
    openModal('lightbox-modal');
  }

  // ======================== EDITOR FOTO SU CANVAS ========================
  function openPhotoEditor(photo) {
    const img = new Image();
    img.onload = () => {
      state.photoEditor = {
        photoObj: photo,
        img,
        rot: 0,
        flipH: 1,
        flipV: 1,
        brightness: 100,
        contrast: 100,
        saturate: 100,
        grayscale: 0,
        sepia: 0
      };
      $('pe-caption').value = photo.caption || '';
      $('pe-brightness').value = 100;
      $('pe-contrast').value = 100;
      $('pe-saturate').value = 100;
      $('pe-bright-val').textContent = '100%';
      $('pe-contrast-val').textContent = '100%';
      $('pe-sat-val').textContent = '100%';
      renderPhotoEditorCanvas();
      openModal('photo-editor-modal');
    };
    img.src = photo.dataUrl;
  }

  function renderPhotoEditorCanvas() {
    const ed = state.photoEditor;
    if (!ed) return;
    const canvas = $('photo-editor-canvas');
    const ctx = canvas.getContext('2d');
    const swapped = (Math.abs(ed.rot) % 180) === 90;
    canvas.width = swapped ? ed.img.naturalHeight : ed.img.naturalWidth;
    canvas.height = swapped ? ed.img.naturalWidth : ed.img.naturalHeight;

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.filter = `brightness(${ed.brightness}%) contrast(${ed.contrast}%) saturate(${ed.saturate}%) grayscale(${ed.grayscale}%) sepia(${ed.sepia}%)`;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((ed.rot * Math.PI) / 180);
    ctx.scale(ed.flipH, ed.flipV);
    ctx.drawImage(ed.img, -ed.img.naturalWidth / 2, -ed.img.naturalHeight / 2);
    ctx.restore();
  }

  async function savePhotoEditorChanges() {
    const ed = state.photoEditor;
    if (!ed) return;
    const canvas = $('photo-editor-canvas');
    ed.photoObj.dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    ed.photoObj.caption = $('pe-caption').value.trim();
    await MargotVault.savePhoto(ed.photoObj);
    state.photoCache.set(ed.photoObj.id, ed.photoObj);
    closeModal('photo-editor-modal');
    await renderPhotosGrid();
    showToast('🎨 Modifiche foto salvate!');
  }

  // ======================== SPOSTA NOTA O FOTO IN UN ALTRO GIORNO ========================
  function openMoveModal(kind, id, fromDate) {
    state.moveContext = { kind, id, fromDate };
    $('move-modal-title').textContent = kind === 'note' ? '📅 Sposta Nota in un altro giorno' : '📅 Sposta Foto in un altro giorno';
    $('move-modal-desc').textContent = `Data attuale: ${formatItalianDate(fromDate).full}`;
    $('move-target-date').value = fromDate;
    openModal('move-date-modal');
  }

  async function confirmMoveItem() {
    const ctx = state.moveContext;
    if (!ctx) return;
    const targetDate = $('move-target-date').value;
    if (!targetDate || targetDate === ctx.fromDate) {
      closeModal('move-date-modal');
      return;
    }

    const fromDay = ensureDay(ctx.fromDate);
    const toDay = ensureDay(targetDate);

    if (ctx.kind === 'note') {
      const idx = fromDay.notes.findIndex((n) => n.id === ctx.id);
      if (idx >= 0) {
        const [note] = fromDay.notes.splice(idx, 1);
        toDay.notes.unshift(note);
      }
    } else if (ctx.kind === 'photo') {
      const idx = fromDay.photoIds.indexOf(ctx.id);
      if (idx >= 0) {
        fromDay.photoIds.splice(idx, 1);
        toDay.photoIds.push(ctx.id);
        const photo = await loadPhotoCached(ctx.id);
        if (photo) {
          photo.dateKey = targetDate;
          await MargotVault.savePhoto(photo);
        }
      }
    }

    cleanupDayIfEmpty(ctx.fromDate);
    await persistCore();
    closeModal('move-date-modal');
    renderNotesList();
    await renderPhotosGrid();
    showToast(`📅 Spostato al ${formatItalianDate(targetDate).full}!`);
  }

  // ======================== NOTIFICHE / ALERT + ESPORTA .ICS ========================
  function openAlertModal(dateKey, noteId) {
    const day = state.core.days[dateKey];
    const note = day ? day.notes.find((n) => n.id === noteId) : null;
    if (!note) return;

    state.alertContext = { dateKey, noteId };
    $('alert-note-preview').textContent = `${note.title || 'Nota'}: ${(note.body || '').slice(0, 120)}`;

    if (note.alert && note.alert.datetime) {
      const [dPart, tPart] = note.alert.datetime.split('T');
      $('alert-date-input').value = dPart || dateKey;
      $('alert-time-input').value = tPart || '09:00';
      $('alert-msg-input').value = note.alert.message || '';
      $('alert-remove-btn').classList.remove('hidden');
    } else {
      $('alert-date-input').value = dateKey;
      $('alert-time-input').value = '09:00';
      $('alert-msg-input').value = note.title || '';
      $('alert-remove-btn').classList.add('hidden');
    }

    openModal('alert-modal');
  }

  async function saveAlertFromModal() {
    const ctx = state.alertContext;
    if (!ctx) return;
    const dVal = $('alert-date-input').value;
    const tVal = $('alert-time-input').value;
    if (!dVal || !tVal) {
      showToast('Inserisci data e ora per la notifica.');
      return;
    }

    const day = state.core.days[ctx.dateKey];
    const note = day ? day.notes.find((n) => n.id === ctx.noteId) : null;
    if (!note) return;

    if ('Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch {}
    }

    note.alert = {
      datetime: `${dVal}T${tVal}`,
      message: $('alert-msg-input').value.trim() || note.title || 'Promemoria Agenda Margot',
      fired: false
    };
    await persistCore();
    closeModal('alert-modal');
    if (state.selectedDateKey === ctx.dateKey) renderNotesList();
    showToast(`🔔 Notifica attivata per il ${dVal} alle ${tVal}!`);
  }

  async function removeAlertFromModal() {
    const ctx = state.alertContext;
    if (!ctx) return;
    const day = state.core.days[ctx.dateKey];
    const note = day ? day.notes.find((n) => n.id === ctx.noteId) : null;
    if (note) {
      note.alert = null;
      await persistCore();
      if (state.selectedDateKey === ctx.dateKey) renderNotesList();
      showToast('Alert rimosso');
    }
    closeModal('alert-modal');
  }

  function downloadIcsForAlert(title, body, dateStr, timeStr) {
    const dtClean = `${dateStr.replace(/-/g, '')}T${timeStr.replace(/:/g, '')}00`;
    const uid = `${Date.now()}@agendamargot`;
    const esc = (s) => (s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Agenda Margot//IT',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtClean}`,
      `DTSTART:${dtClean}`,
      `SUMMARY:${esc('Agenda Margot: ' + title)}`,
      `DESCRIPTION:${esc(body)}`,
      'BEGIN:VALARM',
      'TRIGGER:PT0M',
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(title)}`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');
    downloadBlob(new Blob([ics], { type: 'text/calendar;charset=utf-8' }), `Promemoria_Margot_${dateStr}.ics`);
    showToast('📅 File promemoria .ics scaricato (aprilo su PC o Cellulare!)');
  }

  function collectAllAlerts() {
    const list = [];
    for (const [dateKey, day] of Object.entries(state.core.days)) {
      for (const note of day.notes || []) {
        if (note.alert && note.alert.datetime) {
          list.push({ dateKey, note, alert: note.alert });
        }
      }
    }
    return list.sort((a, b) => a.alert.datetime.localeCompare(b.alert.datetime));
  }

  function updateAlertsBadge() {
    const activeCount = collectAllAlerts().filter((a) => !a.alert.fired).length;
    const badge = $('alerts-badge');
    if (activeCount > 0) {
      badge.textContent = String(activeCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  function startAlertWatcher() {
    if (state.alertTimer) clearInterval(state.alertTimer);
    checkDueAlerts();
    state.alertTimer = setInterval(checkDueAlerts, 15000);
  }

  async function checkDueAlerts() {
    const now = new Date();
    let changed = false;
    for (const item of collectAllAlerts()) {
      if (item.alert.fired) continue;
      const targetTime = new Date(item.alert.datetime);
      if (!isNaN(targetTime.getTime()) && targetTime <= now) {
        item.alert.fired = true;
        changed = true;
        playAlertChime();
        showToast(`🔔 PROMEMORIA: ${item.alert.message}`, 9000);
        if ('Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('🔔 Agenda Margot — Promemoria', {
              body: `${item.alert.message}\n(${formatItalianDate(item.dateKey).full})`,
              icon: 'icon.svg'
            });
          } catch {}
        }
      }
    }
    if (changed) {
      await persistCore();
      if (state.selectedDateKey) renderNotesList();
    }
  }

  function openAlertsPanel() {
    const permText = $('notif-perm-text');
    const btnPerm = $('btn-enable-notifs');
    if (!('Notification' in window)) {
      permText.textContent = 'Notifiche browser non supportate su questo browser (usa il tasto .ics).';
      btnPerm.classList.add('hidden');
    } else if (Notification.permission === 'granted') {
      permText.textContent = '✅ Notifiche native attive su questo dispositivo!';
      btnPerm.classList.add('hidden');
    } else {
      permText.textContent = '🔔 Attiva le notifiche per ricevere avvisi su PC e Cellulare:';
      btnPerm.classList.remove('hidden');
    }

    const wrap = $('all-alerts-list');
    wrap.innerHTML = '';
    const alerts = collectAllAlerts();
    if (alerts.length === 0) {
      wrap.innerHTML = '<div class="empty-state">Nessun alert programmato. Apri un giorno e clicca <strong>🔔 Notifica</strong> su una nota.</div>';
    } else {
      alerts.forEach(({ dateKey, note, alert }) => {
        const row = document.createElement('div');
        row.className = 'alert-row';
        const left = document.createElement('div');
        left.innerHTML = `<strong>${alert.fired ? '✅' : '🔔'} ${alert.message}</strong><br><small class="muted-text">Avviso: ${alert.datetime.replace('T', ' alle ')} • Nota del ${formatItalianDate(dateKey).full}</small>`;
        const right = document.createElement('div');
        right.style.display = 'flex';
        right.style.gap = '6px';

        const bGo = document.createElement('button');
        bGo.type = 'button';
        bGo.className = 'btn btn-ghost btn-xs';
        bGo.textContent = 'Apri giorno';
        bGo.onclick = () => { closeModal('alerts-panel-modal'); openDayPage(dateKey); };

        const bIcs = document.createElement('button');
        bIcs.type = 'button';
        bIcs.className = 'btn btn-gold btn-xs';
        bIcs.textContent = '📅 .ics';
        bIcs.onclick = () => {
          const [dP, tP] = alert.datetime.split('T');
          downloadIcsForAlert(alert.message, note.body || '', dP, tP || '09:00');
        };

        const bDel = document.createElement('button');
        bDel.type = 'button';
        bDel.className = 'btn btn-outline-danger btn-xs';
        bDel.textContent = '🗑️';
        bDel.onclick = async () => {
          note.alert = null;
          await persistCore();
          openAlertsPanel();
          if (state.selectedDateKey === dateKey) renderNotesList();
        };

        right.append(bGo, bIcs, bDel);
        row.append(left, right);
        wrap.appendChild(row);
      });
    }
    openModal('alerts-panel-modal');
  }

  // ======================== RICERCA GLOBALE ========================
  async function runGlobalSearch(query) {
    const wrap = $('global-search-results');
    wrap.innerHTML = '';
    const q = (query || '').trim().toLowerCase();
    if (!q) {
      wrap.innerHTML = '<div class="empty-state">Digita una parola per cercare in tutte le note e didascalie di tutti gli anni.</div>';
      return;
    }

    const hits = [];
    for (const [dateKey, day] of Object.entries(state.core.days)) {
      for (const n of day.notes || []) {
        if ((n.title || '').toLowerCase().includes(q) || (n.body || '').toLowerCase().includes(q)) {
          hits.push({ dateKey, kind: '📝 Nota', text: `${n.title ? n.title + ' — ' : ''}${(n.body || '').slice(0, 90)}` });
        }
      }
      for (const pid of day.photoIds || []) {
        const p = await loadPhotoCached(pid);
        if (p && (p.caption || '').toLowerCase().includes(q)) {
          hits.push({ dateKey, kind: '📷 Foto', text: p.caption });
        }
      }
    }

    hits.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    if (hits.length === 0) {
      wrap.innerHTML = '<div class="empty-state">Nessun risultato trovato.</div>';
      return;
    }

    hits.forEach((h) => {
      const row = document.createElement('div');
      row.className = 'search-row';
      const info = document.createElement('div');
      info.innerHTML = `<strong>${h.kind} • ${formatItalianDate(h.dateKey).full}</strong><br><small class="muted-text">${h.text}</small>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-xs';
      btn.textContent = 'Apri';
      btn.onclick = () => { closeModal('search-modal'); openDayPage(h.dateKey); };
      row.append(info, btn);
      wrap.appendChild(row);
    });
  }

  // ======================== BACKUP CIFRATO & CAMBIO PASSWORD ========================
  async function handleExportBackup() {
    const payload = await MargotVault.exportEncryptedBackup();
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    downloadBlob(blob, `Agenda_Margot_Backup_${todayKey()}.margot`);
    showToast('⬇️ Backup cifrato .margot scaricato!');
  }

  async function handleImportBackupFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      await MargotVault.importEncryptedBackup(obj);
      closeModal('backup-modal');
      showToast('✅ Backup importato! Ora inserisci la password per sbloccare.');
      await initLockScreen();
    } catch (err) {
      alert('Errore importazione backup: ' + (err.message || err));
    }
  }

  async function handleChangePassword() {
    const p1 = $('new-pass-1').value;
    const p2 = $('new-pass-2').value;
    if (p1.length < 8) {
      showToast('La nuova password deve avere almeno 8 caratteri/cifre.');
      return;
    }
    if (p1 !== p2) {
      showToast('Le due nuove password non coincidono.');
      return;
    }
    try {
      await MargotVault.changePassword(p1);
      $('new-pass-1').value = '';
      $('new-pass-2').value = '';
      showToast('🔑 Password aggiornata e tutta l\'agenda ricifrata!');
      closeModal('backup-modal');
    } catch (err) {
      showToast('Errore: ' + err.message);
    }
  }

  // ======================== EVENTI INIZIALIZZAZIONE ========================
  function bindEvents() {
    // Lock Screen
    $('lock-password').addEventListener('input', updatePassMeter);
    $('toggle-pass-vis').addEventListener('click', () => {
      const inp = $('lock-password');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('lock-form').addEventListener('submit', handleLockSubmit);
    $('lock-import-backup-btn').addEventListener('click', () => $('lock-import-file').click());
    $('lock-import-file').addEventListener('change', (e) => {
      handleImportBackupFile(e.target.files[0]);
      e.target.value = '';
    });

    // Topbar
    $('brand-home-btn').addEventListener('click', showCalendarView);
    $('btn-today').addEventListener('click', () => openDayPage(todayKey()));
    $('btn-search').addEventListener('click', () => {
      $('global-search-input').value = '';
      runGlobalSearch('');
      openModal('search-modal');
      setTimeout(() => $('global-search-input').focus(), 80);
    });
    $('btn-alerts-panel').addEventListener('click', openAlertsPanel);
    $('btn-backup-panel').addEventListener('click', () => openModal('backup-modal'));
    $('btn-lock-now').addEventListener('click', lockNow);

    // Calendar navigation
    $('year-select').addEventListener('change', (e) => {
      state.viewYear = Number(e.target.value);
      renderCalendarGrid();
    });
    $('prev-year-btn').addEventListener('click', () => { state.viewYear--; renderYearSelect(); renderCalendarGrid(); });
    $('next-year-btn').addEventListener('click', () => { state.viewYear++; renderYearSelect(); renderCalendarGrid(); });
    $('prev-month-btn').addEventListener('click', () => {
      state.viewMonth--;
      if (state.viewMonth < 0) { state.viewMonth = 11; state.viewYear--; renderYearSelect(); }
      renderMonthPills();
      renderCalendarGrid();
    });
    $('next-month-btn').addEventListener('click', () => {
      state.viewMonth++;
      if (state.viewMonth > 11) { state.viewMonth = 0; state.viewYear++; renderYearSelect(); }
      renderMonthPills();
      renderCalendarGrid();
    });

    // Day page navigation
    $('btn-back-calendar').addEventListener('click', showCalendarView);
    $('btn-prev-day').addEventListener('click', () => stepDay(-1));
    $('btn-next-day').addEventListener('click', () => stepDay(1));

    // Notes
    setupNoteToolbar();
    document.querySelectorAll('#note-color-swatches .swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedNoteColor = btn.dataset.color;
        updateColorSwatches();
      });
    });
    $('btn-new-note').addEventListener('click', () => {
      resetNoteEditor();
      $('note-title-input').focus();
    });
    $('btn-cancel-edit-note').addEventListener('click', resetNoteEditor);
    $('btn-save-note').addEventListener('click', () => saveCurrentNote(false));
    $('btn-save-note-and-alert').addEventListener('click', () => saveCurrentNote(true));

    // Photos import / export / drag&drop / Ctrl+V
    $('btn-import-photos').addEventListener('click', () => $('input-photos-file').click());
    $('btn-camera-photo').addEventListener('click', () => $('input-camera-file').click());
    $('input-photos-file').addEventListener('change', (e) => {
      importPhotoFiles(e.target.files);
      e.target.value = '';
    });
    $('input-camera-file').addEventListener('change', (e) => {
      importPhotoFiles(e.target.files);
      e.target.value = '';
    });
    $('btn-export-all-photos').addEventListener('click', async () => {
      const day = state.core.days[state.selectedDateKey];
      if (!day || day.photoIds.length === 0) {
        showToast('Nessuna foto da esportare in questo giorno.');
        return;
      }
      for (let i = 0; i < day.photoIds.length; i++) {
        const p = await loadPhotoCached(day.photoIds[i]);
        if (p) {
          const safeName = (p.caption || `foto_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
          downloadDataUrl(p.dataUrl, `Margot_${state.selectedDateKey}_${safeName}.jpg`);
        }
      }
      showToast(`⬇️ Esportate ${day.photoIds.length} foto!`);
    });

    const dz = $('photo-dropzone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files) importPhotoFiles(e.dataTransfer.files);
    });

    // Incolla immagini da appunti Windows 11 con Ctrl+V quando si è nella pagina del giorno
    window.addEventListener('paste', (e) => {
      if (!state.selectedDateKey || $('day-view').classList.contains('hidden')) return;
      const items = e.clipboardData ? Array.from(e.clipboardData.items) : [];
      const imgFiles = items.filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
      if (imgFiles.length > 0) {
        e.preventDefault();
        importPhotoFiles(imgFiles);
      }
    });

    // Photo Editor controls
    $('pe-rot-left').addEventListener('click', () => { state.photoEditor.rot -= 90; renderPhotoEditorCanvas(); });
    $('pe-rot-right').addEventListener('click', () => { state.photoEditor.rot += 90; renderPhotoEditorCanvas(); });
    $('pe-flip-h').addEventListener('click', () => { state.photoEditor.flipH *= -1; renderPhotoEditorCanvas(); });
    $('pe-flip-v').addEventListener('click', () => { state.photoEditor.flipV *= -1; renderPhotoEditorCanvas(); });
    $('pe-brightness').addEventListener('input', (e) => {
      state.photoEditor.brightness = Number(e.target.value);
      $('pe-bright-val').textContent = `${e.target.value}%`;
      renderPhotoEditorCanvas();
    });
    $('pe-contrast').addEventListener('input', (e) => {
      state.photoEditor.contrast = Number(e.target.value);
      $('pe-contrast-val').textContent = `${e.target.value}%`;
      renderPhotoEditorCanvas();
    });
    $('pe-saturate').addEventListener('input', (e) => {
      state.photoEditor.saturate = Number(e.target.value);
      $('pe-sat-val').textContent = `${e.target.value}%`;
      renderPhotoEditorCanvas();
    });
    document.querySelectorAll('.pe-presets [data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ed = state.photoEditor;
        if (!ed) return;
        const p = btn.dataset.preset;
        ed.brightness = 100; ed.contrast = 100; ed.saturate = 100; ed.grayscale = 0; ed.sepia = 0;
        if (p === 'bw') { ed.grayscale = 100; ed.contrast = 115; }
        else if (p === 'sepia') { ed.sepia = 85; ed.contrast = 108; }
        else if (p === 'warm') { ed.saturate = 128; ed.brightness = 105; ed.sepia = 20; }
        $('pe-brightness').value = ed.brightness; $('pe-bright-val').textContent = `${ed.brightness}%`;
        $('pe-contrast').value = ed.contrast; $('pe-contrast-val').textContent = `${ed.contrast}%`;
        $('pe-saturate').value = ed.saturate; $('pe-sat-val').textContent = `${ed.saturate}%`;
        renderPhotoEditorCanvas();
      });
    });
    $('pe-save-btn').addEventListener('click', savePhotoEditorChanges);

    // Move modal
    $('move-confirm-btn').addEventListener('click', confirmMoveItem);

    // Alert modal
    $('alert-save-btn').addEventListener('click', saveAlertFromModal);
    $('alert-remove-btn').addEventListener('click', removeAlertFromModal);
    $('alert-ics-btn').addEventListener('click', () => {
      const ctx = state.alertContext;
      const day = ctx ? state.core.days[ctx.dateKey] : null;
      const note = day ? day.notes.find((n) => n.id === ctx.noteId) : null;
      downloadIcsForAlert(
        $('alert-msg-input').value.trim() || (note ? note.title : 'Promemoria'),
        note ? note.body : '',
        $('alert-date-input').value || todayKey(),
        $('alert-time-input').value || '09:00'
      );
    });
    $('btn-enable-notifs').addEventListener('click', async () => {
      if ('Notification' in window) {
        const res = await Notification.requestPermission();
        openAlertsPanel();
        if (res === 'granted') showToast('🔔 Notifiche attivate!');
      }
    });

    // Global Search
    $('global-search-input').addEventListener('input', (e) => runGlobalSearch(e.target.value));

    // Backup & Password
    $('btn-export-backup').addEventListener('click', handleExportBackup);
    $('btn-import-backup').addEventListener('click', () => $('input-import-backup').click());
    $('input-import-backup').addEventListener('change', (e) => {
      handleImportBackupFile(e.target.files[0]);
      e.target.value = '';
    });
    $('btn-change-password').addEventListener('click', handleChangePassword);

    // Close modals
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });
  }

  // Service Worker PWA
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Avvio
  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    initLockScreen();
  });
})();
