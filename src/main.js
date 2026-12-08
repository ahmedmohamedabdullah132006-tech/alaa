import './styles.css';
import { db, auth, ADMIN_EMAIL } from './firebase.js';
import { DAILY_MESSAGES, todayMessage } from './messages.js';
import {
  collection, doc, addDoc,
  onSnapshot, serverTimestamp,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { markContentUpdated } from './updates.js';

// ---------- helpers ----------
// NOTE: this is the visitor app. It contains NO admin login UI and no admin
// panel. Admin work happens on the separate admin page (admin.html).
// The only admin-related state here is a boolean used to tag visits and
// photos ("ahmed" when the admin is signed in, else "alaa").
const $ = (id) => document.getElementById(id);

let isAdmin = false;
let remoteMessages = new Map(); // dayNumber -> text
let poemsCache = [];
let photosCache = [];

// Session state only (drives visit/photo tagging, never any admin UI).
onAuthStateChanged(auth, (user) => {
  isAdmin = !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;
});

// ---------- navigation ----------
const navButtons = [...document.querySelectorAll('.bottom-nav button')];
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  const el = $('view-' + name);
  if (el) el.classList.add('active');
  navButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  window.scrollTo({ top: 0 });
  // Opening the section with a pending update marks it as seen.
  if (pendingUpdate && KIND_VIEW[pendingUpdate.kind] === name) markUpdateSeen();
}
navButtons.forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

// ---------- daily message ----------
function renderToday() {
  const now = new Date();
  const { index, dayNumber, total, text } = todayMessage(now);
  const remote = remoteMessages.get(dayNumber);
  const finalText = remote || text;
  $('todayDate').textContent = new Intl.DateTimeFormat('ar-EG', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(now);
  $('dayNumber').textContent = `اليوم ${dayNumber}`;
  $('todayMessage').textContent = finalText;
  $('messageSource').textContent = '';
  updateReadButton();
  return { dayNumber, finalText, index };
}

function listenDailyMessages() {
  try {
    onSnapshot(collection(db, 'daily_messages'), (snap) => {
      remoteMessages = new Map();
      snap.forEach((d) => {
        const data = d.data();
        const day = data.day || parseInt(String(d.id).replace('day-', ''), 10);
        if (day >= 1 && day <= 100 && data.text) remoteMessages.set(day, data.text);
      });
      renderToday();
    }, () => renderToday());
  } catch {
    renderToday();
  }
}

// ---------- read receipts (visitor taps, admin sees the list) ----------
function cairoDateString(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}
const readKeyFor = (dateStr) => `cinderella_read_${dateStr}`;

function updateReadButton() {
  const btn = $('markReadBtn');
  const done = $('readDoneMsg');
  if (!btn || !done) return;
  let recorded = false;
  try { recorded = !!localStorage.getItem(readKeyFor(cairoDateString())); } catch { /* ignore */ }
  btn.classList.toggle('hidden', recorded);
  done.classList.toggle('hidden', !recorded);
}

$('markReadBtn').addEventListener('click', async () => {
  const btn = $('markReadBtn');
  const { dayNumber } = todayMessage(new Date());
  const dateStr = cairoDateString();
  btn.disabled = true;
  try {
    await addDoc(collection(db, 'message_reads'), {
      at: serverTimestamp(), day: dayNumber, date: dateStr,
    });
    try { localStorage.setItem(readKeyFor(dateStr), '1'); } catch { /* ignore */ }
  } catch { /* silent — rules may block until they are opened for message_reads */ }
  updateReadButton();
  btn.disabled = false;
});

// ---------- poems (read-only for visitors) ----------
function renderPoems() {
  const list = $('poemsList');
  if (!poemsCache.length) {
    list.innerHTML = '<div class="empty">لسه مفيش كتابات…<br/>أول حاجة هيكتبها أحمد هتظهر هنا.</div>';
    return;
  }
  list.innerHTML = '';
  poemsCache.forEach((p) => {
    const div = document.createElement('div');
    div.className = 'card poem';
    div.style.padding = '16px';
    div.style.marginTop = '12px';
    const title = document.createElement('h3');
    title.textContent = p.title || 'كتابة';
    const body = document.createElement('p');
    body.textContent = p.text || '';
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = p.createdAt?.toDate ? p.createdAt.toDate().toLocaleDateString('ar-EG') : '';
    div.append(title, body, meta);
    list.appendChild(div);
  });
}

function listenPoems() {
  try {
    onSnapshot(collection(db, 'poems'), (snap) => {
      poemsCache = [];
      snap.forEach((d) => poemsCache.push({ id: d.id, ...d.data() }));
      poemsCache.sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return tb - ta;
      });
      renderPoems();
    }, () => renderPoems());
  } catch {
    renderPoems();
  }
}

// ---------- photos ----------
// Resolve the displayable image for a photo doc: Storage download URL or
// the data-URL fallback stored in `imageData`.
const photoSrc = (p) => p.url || p.imageData || '';
const photoDate = (p) => {
  const t = p.at || p.createdAt;
  return t && t.toDate ? t.toDate() : null;
};

function renderPhotos() {
  const grid = $('photosGrid');
  const empty = $('photosEmpty');
  grid.innerHTML = '';
  let shown = 0;
  photosCache.forEach((p) => {
    const src = photoSrc(p);
    if (!src) return;
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'صورة';
    img.loading = 'lazy';
    img.onclick = () => {
      $('photoModalImg').src = src;
      const d = photoDate(p);
      $('photoModalMeta').textContent =
        (p.addedBy || (p.by === 'ahmed' ? 'أحمد (الأدمن)' : 'آلاء')) +
        (d ? ' — ' + d.toLocaleDateString('ar-EG') : '');
      $('photoModal').classList.remove('hidden');
    };
    grid.appendChild(img);
    shown += 1;
  });
  empty.classList.toggle('hidden', shown > 0);
}

function listenPhotos() {
  try {
    onSnapshot(collection(db, 'photos'), (snap) => {
      photosCache = [];
      snap.forEach((d) => photosCache.push({ id: d.id, ...d.data() }));
      photosCache.sort((a, b) => {
        const tOf = (d) => {
          const t = d.at || d.createdAt;
          return t && t.toMillis ? t.toMillis() : 0;
        };
        return tOf(b) - tOf(a);
      });
      renderPhotos();
    }, () => renderPhotos());
  } catch {
    renderPhotos();
  }
}

// Downscale to max 1280px on the longest side, JPEG quality ~0.82, so
// uploads stay small and the Firestore data-URL fallback stays under the
// 1 MB document limit.
function downscaleImage(file, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1280;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('تعذّر تجهيز الصورة'))), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذّر قراءة الصورة')); };
    img.src = url;
  });
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('تعذّر تجهيز الصورة'));
    reader.readAsDataURL(blob);
  });
}

// Add photo — open to BOTH the admin (Ahmed, signed in) and the visitor
// (Alaa, no login). There is no auth gate here on purpose.
$('photoInput').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = $('photoStatus');
  const label = $('photoAddLabel');
  if (!file.type || !file.type.startsWith('image/')) {
    status.textContent = 'اختاري ملف صورة من فضلك.';
    return;
  }
  const setUploading = (on) => {
    if (!label) return;
    label.classList.toggle('uploading', on);
    label.textContent = on ? 'جارٍ رفع الصورة…' : '📷 إضافة صورة';
  };
  setUploading(true);
  status.textContent = 'جارٍ رفع الصورة…';
  const by = isAdmin ? 'ahmed' : 'alaa';
  const addedBy = isAdmin ? 'أحمد (الأدمن)' : 'آلاء';
  try {
    const blob = await downscaleImage(file, 0.82);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const base = { at: serverTimestamp(), createdAt: serverTimestamp(), by, addedBy };
    let docData;
    try {
      const storageRef = ref(storage, `photos/${name}`);
      await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
      const url = await getDownloadURL(storageRef);
      docData = { ...base, url, storedAs: 'storage' };
    } catch (storageErr) {
      // Fallback: Storage unavailable / rules block the upload — keep the
      // photo as a data URL inside the Firestore doc so it still appears
      // in the gallery. Re-encode smaller if needed to stay under the
      // Firestore 1 MB document limit.
      let dataUrl = await blobToDataURL(blob);
      for (const q of [0.7, 0.55]) {
        if (dataUrl.length <= 900000) break;
        dataUrl = await blobToDataURL(await downscaleImage(file, q));
      }
      if (dataUrl.length > 950000) throw new Error('الصورة كبيرة جدًا حتى بعد التصغير، جرّبي صورة أصغر.');
      docData = { ...base, imageData: dataUrl, storedAs: 'dataUrl' };
    }
    await addDoc(collection(db, 'photos'), docData);
    markContentUpdated('photo', 'صورة جديدة في الألبوم');
    status.textContent = docData.storedAs === 'storage'
      ? 'تمت إضافة الصورة بنجاح ✨'
      : 'تمت إضافة الصورة بنجاح ✨ (حُفظت داخل قاعدة البيانات لأن التخزين السحابي غير متاح حاليًا)';
  } catch (err) {
    status.textContent = 'تعذّر إضافة الصورة: ' + (err.message || err);
  } finally {
    setUploading(false);
  }
});

$('photoModalClose').addEventListener('click', () => $('photoModal').classList.add('hidden'));
$('photoModal').addEventListener('click', (e) => {
  if (e.target === $('photoModal')) $('photoModal').classList.add('hidden');
});

// ---------- visit logging (tag who opened the app) ----------
// Log this visit (fails silently if Firestore rules block the write).
// Tag who opened the app: 'ahmed' when the admin is signed in, else 'alaa'.
// Auth state restores asynchronously, so we wait for it to settle: if the
// admin user is already known, log immediately; otherwise wait for
// onAuthStateChanged to report a signed-in admin, or fall back after ~1.5s
// and log as 'alaa'. Never log the same visit twice (visitLogged guard).
let visitLogged = false;
function logVisit() {
  if (visitLogged) return;
  const isAdminUser = (user) => !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;
  const writeVisit = (who) => {
    if (visitLogged) return;
    visitLogged = true;
    try {
      addDoc(collection(db, 'visits'), {
        at: serverTimestamp(),
        who,
        ua: (navigator.userAgent || '').slice(0, 120),
      }).catch(() => {});
    } catch { /* silent */ }
  };
  try {
    if (isAdminUser(auth.currentUser)) { writeVisit('ahmed'); return; }
    let unsub = null;
    const timer = setTimeout(() => {
      if (unsub) { unsub(); unsub = null; }
      writeVisit(isAdminUser(auth.currentUser) ? 'ahmed' : 'alaa');
    }, 1500);
    unsub = onAuthStateChanged(auth, (user) => {
      if (isAdminUser(user)) {
        clearTimeout(timer);
        if (unsub) { unsub(); unsub = null; }
        writeVisit('ahmed');
      }
      // Signed out so far: keep waiting for the timeout — the session may
      // still be restoring. A genuine visitor is logged as 'alaa' then.
    });
  } catch {
    writeVisit('alaa');
  }
}

// ---------- what's new alerts ----------
const LAST_SEEN_KEY = 'cinderella_last_seen';
const KIND_VIEW = { poem: 'poems', photo: 'photos', message: 'messages' };
let pendingUpdate = null; // { ms, kind, label }

function markUpdateSeen() {
  if (!pendingUpdate) return;
  try { localStorage.setItem(LAST_SEEN_KEY, String(pendingUpdate.ms)); } catch { /* ignore */ }
  pendingUpdate = null;
  $('whatsNewBanner').classList.add('hidden');
  ['messages', 'poems', 'photos'].forEach((v) => {
    const dot = $('dot-' + v);
    if (dot) dot.classList.add('hidden');
  });
}

function checkUpdate(data) {
  const ms = data && data.updatedAt && data.updatedAt.toMillis ? data.updatedAt.toMillis() : 0;
  if (!ms) return;
  let lastSeen = 0;
  try { lastSeen = parseInt(localStorage.getItem(LAST_SEEN_KEY) || '0', 10) || 0; } catch { /* ignore */ }
  if (ms <= lastSeen) {
    pendingUpdate = null;
    $('whatsNewBanner').classList.add('hidden');
    return;
  }
  pendingUpdate = { ms, kind: data.kind || 'message', label: data.label || 'فيه حاجة جديدة' };
  $('whatsNewLabel').textContent = pendingUpdate.label;
  $('whatsNewBanner').classList.remove('hidden');
  const view = KIND_VIEW[pendingUpdate.kind] || 'messages';
  ['messages', 'poems', 'photos'].forEach((v) => {
    const dot = $('dot-' + v);
    if (dot) dot.classList.toggle('hidden', v !== view);
  });
}

function listenUpdates() {
  try {
    onSnapshot(doc(db, 'meta', 'updates'), (snap) => {
      if (!snap.exists()) return;
      checkUpdate(snap.data());
    }, () => {});
  } catch { /* silent */ }
}

$('whatsNewBanner').addEventListener('click', (e) => {
  if (e.target && e.target.id === 'whatsNewClose') return;
  const view = pendingUpdate ? (KIND_VIEW[pendingUpdate.kind] || 'messages') : 'messages';
  markUpdateSeen();
  showView(view);
});
$('whatsNewClose').addEventListener('click', (e) => {
  e.stopPropagation();
  markUpdateSeen();
});

// ---------- discreet admin entry ----------
// Triple-tap on the small footer text opens the separate admin page.
// No visible button, no hint — nothing a visitor would notice or reach
// by accident.
let footerTaps = 0;
let footerTimer = null;
const footerEl = $('appFooter');
if (footerEl) {
  footerEl.addEventListener('click', () => {
    footerTaps += 1;
    clearTimeout(footerTimer);
    footerTimer = setTimeout(() => { footerTaps = 0; }, 2000);
    if (footerTaps >= 3) {
      footerTaps = 0;
      window.location.href = './admin.html';
    }
  });
}

// ---------- boot ----------
renderToday();
listenDailyMessages();
listenPoems();
listenPhotos();
logVisit();
listenUpdates();

// PWA service worker (best-effort, only when served over http)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
