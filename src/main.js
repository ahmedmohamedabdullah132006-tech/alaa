import './styles.css';
import { db, auth, ADMIN_EMAIL } from './firebase.js';
import { DAILY_MESSAGES, todayMessage } from './messages.js';
import {
  collection, doc, addDoc, setDoc, getDoc, increment,
  onSnapshot, serverTimestamp,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { markContentUpdated } from './updates.js';
import { randomCaption, captionForIndex } from './captions.js';
import { initThemes } from './themes.js';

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

// Read-receipt buttons visibility state. There are TWO buttons under
// today's message, one per person, and each is shown ONLY to its owner:
// Alaa's ("سجّلي قراءة الرسالة") for a non-admin visitor, Ahmed's
// ("سجّل قراءتي") for the admin. Neither is shown while identity is
// still being determined (see resolveReadButton()). A read can never be
// recorded for the wrong person.
let readButtonAdmin = false;
let readButtonResolved = false;
let readButtonResolveStarted = false;

// Session state only (drives visit/photo tagging, never any admin UI).
onAuthStateChanged(auth, (user) => {
  isAdmin = !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;
  // Late admin session restore: switch to Ahmed's own read button even
  // if Alaa's was briefly shown while Auth was still settling.
  if (isAdmin) {
    readButtonAdmin = true;
    readButtonResolved = true;
    updateReadButton();
  }
  // If this device's FCM token is already known, re-register it — the
  // `who` field may have just changed (admin session restored or ended).
  if (lastPushToken) registerPushToken(lastPushToken);
});

// ---------- navigation ----------
const navButtons = [...document.querySelectorAll('.bottom-nav button')];
// The section currently on screen; 'messages' is the default view on load.
let currentSection = 'messages';
const SECTION_VIEWS = ['messages', 'poems', 'garden', 'mailbox', 'wheel', 'music', 'compass', 'cloud', 'lamp', 'train', 'balloon', 'bridge', 'sundial', 'well', 'photos', 'themes', 'rosewheel', 'certificate', 'pillowmsg'];
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  const el = $('view-' + name);
  if (el) el.classList.add('active');
  navButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  window.scrollTo({ top: 0 });
  // Opening the section with a pending update marks it as seen.
  if (pendingUpdate && KIND_VIEW[pendingUpdate.kind] === name) markUpdateSeen();
  // A real section change counts as a visit to the new section (tapping
  // the already-active tab does not log again).
  if (SECTION_VIEWS.includes(name) && name !== currentSection) {
    currentSection = name;
    logSectionVisit(name);
  }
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
// Ahmed's own key — deliberately different from Alaa's, so his earlier
// test tap (doc deleted, key possibly still set on his device) can never
// block his new button.
const readKeyAhmedFor = (dateStr) => `cinderella_read_ahmed_${dateStr}`;

// Resolve which read-receipt button may be shown. Same pattern as
// logSectionVisit(): the admin-device flag is checked synchronously, Auth state
// is awaited with the ~1.5s fallback. While undecided NEITHER button is
// shown; once resolved, exactly one appears — Ahmed's for the admin,
// Alaa's for everyone else. Once resolved as admin, Alaa's button never
// shows again.
function resolveReadButton() {
  if (readButtonResolveStarted) return;
  readButtonResolveStarted = true;
  if (isAdminDevice()) {
    readButtonAdmin = true;
    readButtonResolved = true;
    updateReadButton();
    return;
  }
  try {
    if (isAdminUser(auth.currentUser)) {
      readButtonAdmin = true;
      readButtonResolved = true;
      updateReadButton();
      return;
    }
    let unsub = null;
    const timer = setTimeout(() => {
      if (unsub) { unsub(); unsub = null; }
      if (isAdminUser(auth.currentUser) || isAdminDevice()) {
        readButtonAdmin = true;
      }
      readButtonResolved = true;
      updateReadButton();
    }, 1500);
    unsub = onAuthStateChanged(auth, (user) => {
      if (isAdminUser(user)) {
        clearTimeout(timer);
        if (unsub) { unsub(); unsub = null; }
        readButtonAdmin = true;
        readButtonResolved = true;
        updateReadButton();
      }
      // Signed out so far: keep waiting for the timeout — the session may
      // still be restoring. A genuine visitor gets the button then.
    });
  } catch {
    readButtonResolved = true;
    updateReadButton();
  }
}

// Both read boxes are always visible (Ahmed 2026-12-14): his on top,
// Alaa's under it. Each person taps only their own box; a green check
// appears next to a box once that person registered today's read, and
// the other person sees it live via read_status/{date}.
let readStatus = { ahmed: false, alaa: false };
let readStatusUnsub = null;
function listenReadStatus() {
  try {
    if (readStatusUnsub) readStatusUnsub();
    readStatusUnsub = onSnapshot(doc(db, 'read_status', cairoDateString()), (snap) => {
      const d = snap.exists() ? snap.data() : {};
      readStatus = { ahmed: !!d.ahmed, alaa: !!d.alaa };
      updateReadButton();
    }, () => {});
  } catch { /* ignore */ }
}
function updateReadButton() {
  const btn = $('markReadBtn');
  const btnAhmed = $('markReadAhmedBtn');
  const checkAlaa = $('readCheckAlaa');
  const checkAhmed = $('readCheckAhmed');
  if (!btn || !btnAhmed) return;
  let localAlaa = false; let localAhmed = false;
  try {
    localAlaa = !!localStorage.getItem(readKeyFor(cairoDateString()));
    localAhmed = !!localStorage.getItem(readKeyAhmedFor(cairoDateString()));
  } catch { /* ignore */ }
  const alaaDone = readStatus.alaa || localAlaa;
  const ahmedDone = readStatus.ahmed || localAhmed;
  if (checkAlaa) checkAlaa.classList.toggle('hidden', !alaaDone);
  if (checkAhmed) checkAhmed.classList.toggle('hidden', !ahmedDone);
  // Own box tappable until done; the other person's box is display-only.
  btn.disabled = !readButtonResolved || readButtonAdmin || alaaDone;
  btnAhmed.disabled = !readButtonResolved || !readButtonAdmin || ahmedDone;
  btn.textContent = alaaDone ? 'آلاء سجّلت القراءة ♡' : 'آلاء سجّلي قراءتك';
  btnAhmed.textContent = ahmedDone ? 'أحمد سجّل القراءة ♡' : 'أحمد سجّل القراءة';
}

$('markReadBtn').addEventListener('click', async () => {
  const btn = $('markReadBtn');
  // Belt-and-braces: this button belongs to Alaa only — never write
  // a read if this is the admin.
  if (readButtonAdmin || isAdminDevice() || isAdminUser(auth.currentUser)) return;
  const { dayNumber } = todayMessage(new Date());
  const dateStr = cairoDateString();
  btn.disabled = true;
  try {
    await addDoc(collection(db, 'message_reads'), {
      at: serverTimestamp(), day: dayNumber, date: dateStr, who: 'alaa',
    });
    await setDoc(doc(db, 'read_status', dateStr),
      { alaa: true, alaaAt: serverTimestamp(), date: dateStr }, { merge: true });
    readStatus.alaa = true;
    try { localStorage.setItem(readKeyFor(dateStr), '1'); } catch { /* ignore */ }
  } catch { /* silent — rules may block until they are opened for message_reads */ }
  updateReadButton();
  btn.disabled = false;
});

$('markReadAhmedBtn').addEventListener('click', async () => {
  const btn = $('markReadAhmedBtn');
  // Belt-and-braces: this button belongs to Ahmed only — never write
  // a read if this is not the admin.
  if (!readButtonAdmin && !isAdminDevice() && !isAdminUser(auth.currentUser)) return;
  const { dayNumber } = todayMessage(new Date());
  const dateStr = cairoDateString();
  btn.disabled = true;
  try {
    await addDoc(collection(db, 'message_reads'), {
      at: serverTimestamp(), day: dayNumber, date: dateStr, who: 'ahmed',
    });
    await setDoc(doc(db, 'read_status', dateStr),
      { ahmed: true, ahmedAt: serverTimestamp(), date: dateStr }, { merge: true });
    readStatus.ahmed = true;
    try { localStorage.setItem(readKeyAhmedFor(dateStr), '1'); } catch { /* ignore */ }
  } catch { /* silent — rules may block until they are opened for message_reads */ }
  updateReadButton();
  btn.disabled = false;
});

// ---------- poems (read-only for visitors) ----------
// Writings ACCUMULATE: every writing is its own Firestore document and is
// never replaced by a newer one. The date shown is the original createdAt,
// falling back to updatedAt when createdAt is missing.
function poemDateText(p) {
  const t = p.createdAt || p.updatedAt;
  return t && t.toDate ? t.toDate().toLocaleDateString('ar-EG') : '';
}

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
    const dateText = poemDateText(p);
    meta.textContent = dateText ? '📅 ' + dateText : '';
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
  photosCache.forEach((p, i) => {
    const src = photoSrc(p);
    if (!src) return;
    const fig = document.createElement('figure');
    fig.className = 'photo-item';
    const img = document.createElement('img');
    img.src = src;
    img.alt = 'صورة';
    img.loading = 'lazy';
    fig.append(img);
    img.onclick = () => {
      $('photoModalImg').src = src;
      $('photoModalCaption').textContent = '';
      const d = photoDate(p);
      $('photoModalMeta').textContent =
        (p.addedBy || (p.by === 'ahmed' ? 'أحمد (الأدمن)' : 'آلاء')) +
        (d ? ' — ' + d.toLocaleDateString('ar-EG') : '');
      $('photoModal').classList.remove('hidden');
    };
    grid.appendChild(fig);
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
      updateWelcomePhoto();
      if (window.__puzzleRefresh) window.__puzzleRefresh();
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
    // A dua is picked automatically for the photo — the uploader
    // types nothing. It rides in `base`, so BOTH upload paths (Storage
    // URL and the data-URL fallback) store it in the photo doc.
    const base = { at: serverTimestamp(), createdAt: serverTimestamp(), by, addedBy, caption: randomCaption() };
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

// ---------- visit logging ----------
// Counting rules (per Ahmed) — the tap itself IS the registration:
// - NO visit is logged on app load anymore.
// - Enter button ("ادخلي ♡") on the welcome screen = ALAA's registration:
//   one visit {who: 'alaa'} is written when she taps it (see
//   dismissWelcome() below). It always records 'alaa', no identity check.
// - Double-tap on the small "صُنع بحب وهدوء" text at the bottom of the
//   welcome screen = AHMED's registration: one visit {who: 'ahmed'} is
//   written, then the MAIN page opens (not the admin page).
// - Ahmed's visit also counts when he enters through the footer of the
//   main app (triple-tap → admin page): see logAdminEntry() below.
// A single `welcomeDismissed` flag (plus disabling the enter button after
// the first tap) guarantees exactly one visit per load. Writes fail
// silently if Firestore rules block them.
const isAdminDevice = () => {
  try { return localStorage.getItem('cinderella_admin_device') === '1'; } catch { return false; }
};
const isAdminUser = (user) => !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;

// ---------- section visits (Alaa only, shown in the VIP box) ----------
// Every time Alaa opens a section, one doc is written to `section_visits`
// {at, who: 'alaa', section}. The admin is skipped entirely: the device
// flag is checked synchronously, and Auth state is awaited with the ~1.5s
// fallback, so the admin's opens are never mis-logged as Alaa's. Writes fail silently if the Firestore
// rules for `section_visits` are not published yet, and never block
// navigation or the app.
let ahmedEntrySession = false;
function logSectionVisit(section) {
  if (!SECTION_VIEWS.includes(section)) return;
  const write = () => {
    const who = (ahmedEntrySession || isAdminDevice() || isAdminUser(auth.currentUser)) ? 'ahmed' : 'alaa';
    try {
      addDoc(collection(db, 'section_visits'), {
        at: serverTimestamp(),
        who,
        section,
      }).catch(() => {});
    } catch { /* silent */ }
  };
  try {
    let unsub = null;
    const timer = setTimeout(() => {
      if (unsub) { unsub(); unsub = null; }
      write();
    }, 1500);
    unsub = onAuthStateChanged(auth, (user) => {
      if (isAdminUser(user)) {
        clearTimeout(timer);
        if (unsub) { unsub(); unsub = null; }
        write();
      }
      // Signed out so far: keep waiting for the timeout — the session may
      // still be restoring. A genuine visitor is logged as 'alaa' then.
    });
  } catch {
    write();
  }
}

// ---------- what's new alerts ----------
const LAST_SEEN_KEY = 'cinderella_last_seen';
const KIND_VIEW = { poem: 'poems', photo: 'photos', message: 'messages', bouquet: 'garden' };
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
// by accident. Entering through the footer is one of two ways an Ahmed
// visit is counted (the other is the double-tap on the welcome screen's
// small "صُنع بحب وهدوء" text): one visit {who: 'ahmed'} is written before
// navigating (fire-and-forget — navigation happens as soon as the write
// settles, or after ~400ms at most, and never blocks on failure).
// A burst of taps within 10s of a logged entry still navigates but does
// not double-count. No visit logging lives in admin.js itself.
let footerTaps = 0;
let footerTimer = null;
let lastAdminEntryAt = 0;
function logAdminEntry() {
  let navigated = false;
  const go = () => {
    if (!navigated) { navigated = true; window.location.href = './admin.html'; }
  };
  if (Date.now() - lastAdminEntryAt < 10000) { go(); return; }
  lastAdminEntryAt = Date.now();
  try {
    addDoc(collection(db, 'visits'), {
      at: serverTimestamp(),
      who: 'ahmed',
      ua: (navigator.userAgent || '').slice(0, 120),
    }).catch(() => {}).finally(go);
    setTimeout(go, 400);
  } catch {
    go();
  }
}
const footerEl = $('appFooter');
if (footerEl) {
  footerEl.addEventListener('click', () => {
    footerTaps += 1;
    clearTimeout(footerTimer);
    footerTimer = setTimeout(() => { footerTaps = 0; }, 2000);
    if (footerTaps >= 3) {
      footerTaps = 0;
      logAdminEntry();
    }
  });
}

// ---------- push notifications (FCM) ----------
// The native v2.0 wrapper hands its FCM token to this page through
// window.__cinderellaFcmToken(token) (and through the CinderellaApp JS
// bridge). The token is written to Firestore collection `push_tokens`
// (doc id = the token) with a `who` field — 'ahmed' when this device
// belongs to the admin (admin-device flag or a signed-in admin user),
// 'alaa' otherwise — so the Apps Script sender can notify the OTHER
// person only. Writes fail silently when the push_tokens rule is not
// published yet; the token is re-sent on every app start, so a missed
// write is healed by the next open.
let lastPushToken = '';
let lastPushWho = '';
async function registerPushToken(token) {
  if (!token || typeof token !== 'string') return;
  const who = (isAdminDevice() || isAdminUser(auth.currentUser)) ? 'ahmed' : 'alaa';
  if (token === lastPushToken && who === lastPushWho) return; // already stored
  try {
    await setDoc(doc(db, 'push_tokens', token), {
      token, who, platform: 'android',
      // createdAt refreshes on re-register (merge) — effectively "last
      // seen with this token"; routing only needs token/who/updatedAt.
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    }, { merge: true });
    lastPushToken = token;
    lastPushWho = who;
  } catch { /* silent — push_tokens rule may not be published yet */ }
}
window.__cinderellaFcmToken = (token) => { registerPushToken(token); };

// Ask the native wrapper for its token (v2.0 only; v1.5 has no bridge).
// Called at boot and again after identity resolves, because `who`
// depends on the admin check.
function requestPushToken() {
  try {
    const bridge = window.CinderellaApp;
    if (!bridge) return;
    const cached = typeof bridge.getToken === 'function' ? bridge.getToken() : '';
    if (cached) registerPushToken(cached);
    if (typeof bridge.requestToken === 'function') bridge.requestToken();
  } catch { /* not a native wrapper */ }
}

// ---------- in-app update banner (old wrapper → v2.0) ----------
// The old v1.5 wrapper has no FCM and no self-update. When the live site
// runs inside it, show a one-tap banner to download the new APK.
// Detection: a WebView UA contains "wv"; the v2.0 wrapper adds the
// "CinderellaApp/2.0" marker (regular browsers have no "wv" at all).
// The banner appears ONLY when the APK file actually exists on the site
// (HEAD check) — it must never ship before the APK does. Dismissible
// per version. NOTE: in the OLD v1.5 wrapper the tap does nothing —
// v1.5 has no DownloadListener, so WebView drops the download silently.
// The button works in Chrome and in v2.0+ wrappers. The reliable path
// for Alaa is Ahmed sending her the APK file once, as he did for v1.5.
const UPDATE_VERSION = '2.1.0';
const UPDATE_APK_URL = './app/Cinderella-v2.1.0.apk';
const UPDATE_DISMISS_KEY = 'cinderella_update_dismissed_' + UPDATE_VERSION;
function maybeShowUpdateBanner() {
  try {
    const ua = navigator.userAgent || '';
    const inOldWrapper = /wv/.test(ua) && !/CinderellaApp\//.test(ua);
    if (!inOldWrapper) return;
    if (localStorage.getItem(UPDATE_DISMISS_KEY)) return;
    fetch(UPDATE_APK_URL, { method: 'HEAD' }).then((r) => {
      if (r && r.ok) $('updateBanner').classList.remove('hidden');
    }).catch(() => {});
  } catch { /* silent */ }
}
// Old wrapper drops direct APK downloads; route the tap through an
// Android intent so Chrome downloads the APK instead.
try {
  const apkAbs = 'https://ahmedmohamedabdullah132006-tech.github.io/alaa/app/Cinderella-v2.1.0.apk';
  const intentUrl = 'intent://' + apkAbs.replace('https://','') + '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=' + encodeURIComponent(apkAbs) + ';end';
  const btn = $('updateBannerBtn');
  if (btn) { btn.removeAttribute('download'); btn.href = intentUrl; }
} catch { /* keep plain link */ }
$('updateBannerClose').addEventListener('click', (e) => {
  e.stopPropagation();
  try { localStorage.setItem(UPDATE_DISMISS_KEY, '1'); } catch { /* ignore */ }
  $('updateBanner').classList.add('hidden');
});

// ---------- song album ----------
const SONGS = [
  ['bashar','هو انتي من باقي البشر'],['khodny','خدني بين إيديك'],['lon','لون عينيك'],
  ['sama','هو انتي جاية من الأرض ولا جاية من السما'],['nasim','شايفك نسيم الفجر'],
  ['lamma','لما النسيم بيعدي بين شعرك'],['nadani','ناداني من يميني'],
  ['amar','قمر قمر أنا شايف قمر'],
  ['amel','عامل ايه في حياتك يا حبيبي طمني عليك'],['wana','بحبك وأنا كمان'],
  ['maak','معاك قلبي'],['tamini','طمني عليك قول فين ألاقيك'],['fakrak','فاكرك يا ناسيني بعدك على عيني'],
];
function songSrc(id){ return import.meta.env.BASE_URL + 'audio/songs/' + id + '.mp3?v=20261217'; }
function todaySong(){
  const today = new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'});
  try{
    const pick = JSON.parse(localStorage.getItem('cinderella_song_pick')||'null');
    if(pick && pick.date===today && SONGS.some(x=>x[0]===pick.id)) return pick.id;
  }catch{}
  const day = Math.floor(Date.parse(today+'T00:00:00+02:00')/86400000);
  return SONGS[(((day+9)%SONGS.length)+SONGS.length)%SONGS.length][0]; // offset: 2026-12-17 = قمر قمر
}
function playSong(id){
  const today = new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'});
  try{ localStorage.setItem('cinderella_song_pick', JSON.stringify({id, date:today})); localStorage.removeItem('cinderella_music_muted'); }catch{}
  if(!entryAudio) startEntryMusic();
  if(entryAudio){ entryAudio.src = songSrc(id); entryAudio.volume=1; entryAudio.play().catch(()=>{}); entryMusicStarted=true; }
  renderSongAlbum();
initMailbox();
initWheel();
initSnowGlobe();
initCompass();
initCloud();
initCrown();
initLamp();
initTrain();
initBalloon();
initBridge();
initSundial();
initWell(); initRoseWheel(); initCertificate(); initPillowMsg();
initNileBoat();
initWishCandle();
initMsgBird();
}
function renderSongAlbum(){
  const box=$('songAlbum'); if(!box) return;
  const cur=todaySong();
  box.innerHTML='';
  SONGS.forEach(([id,name])=>{
    const b=document.createElement('button'); b.type='button'; b.className='song-item'+(id===cur?' active':'');
    b.textContent=(id===cur?'🎵 ':'')+name;
    b.onclick=()=>playSong(id);
    box.appendChild(b);
  });
  const now=$('songNow'); if(now) now.textContent='أغنية النهاردة: '+(SONGS.find(x=>x[0]===cur)||[])[1]+' ♡ اختاري اللي يعجبك وهيشتغل في الواجهة، وبكرة تتغير لوحدها.';
}

// ---------- entry music ----------
// Song clip (public/audio/entry.mp3) starts on the welcome-screen tap
// (browsers block sound autoplay before a user gesture). Small floating
// button toggles it; muting is remembered per device.
let entryAudio = null;
let entryMusicBtn = null;
let entryMusicStarted = false;
function updateMusicBtn() {
  if (!entryMusicBtn) return;
  const playing = entryAudio && !entryAudio.paused;
  entryMusicBtn.textContent = playing ? '🔊' : '🔇';
  entryMusicBtn.setAttribute('aria-label', playing ? 'كتم الأغنية' : 'تشغيل الأغنية');
}
function startEntryMusic() {
  if (window.__APP_LOCKED__) return; // temp lock: no entry song behind the lock overlay
  try {
    if (!entryAudio) {
      entryAudio = new Audio(songSrc(todaySong()));
      entryAudio.preload = 'auto';
      entryAudio.addEventListener('play', updateMusicBtn);
      entryAudio.addEventListener('pause', updateMusicBtn);
      entryAudio.addEventListener('ended', updateMusicBtn);
    }
    if (!entryMusicBtn) {
      entryMusicBtn = document.createElement('button');
      entryMusicBtn.id = 'musicToggleBtn';
      entryMusicBtn.type = 'button';
      entryMusicBtn.addEventListener('click', () => {
        entryMusicStarted = true;
        if (!entryAudio) return;
        if (entryAudio.paused) {
          entryAudio.volume = 1;
          entryAudio.play().catch(() => {});
          try { localStorage.removeItem('cinderella_music_muted'); } catch {}
        } else {
          entryAudio.pause();
          try { localStorage.setItem('cinderella_music_muted', '1'); } catch {}
        }
      });
      document.body.appendChild(entryMusicBtn);
    }
    updateMusicBtn();
    let muted = false;
    try { muted = localStorage.getItem('cinderella_music_muted') === '1'; } catch {}
    if (!muted && entryAudio.paused) {
      entryAudio.volume = 0;
      entryAudio.play().then(() => {
        entryMusicStarted = true;
        const fade = setInterval(() => {
          entryAudio.volume = Math.min(1, entryAudio.volume + 0.05);
          if (entryAudio.volume >= 1) clearInterval(fade);
        }, 80);
      }).catch(() => {});
    }
  } catch { /* silent */ }
}

// Try to start the song as soon as the app opens. Browsers and the
// Android WebView usually block sound before the first tap, so also
// start it on the first tap anywhere on the screen.
startEntryMusic();
document.addEventListener('pointerdown', (e) => {
  if (!entryMusicStarted && e.target !== entryMusicBtn) startEntryMusic();
}, { passive: true });

// ---------- welcome screen ----------
// Full-screen overlay shown on every app load, before the main page.
// The tap itself IS the registration — no visit is logged on app load:
//  - Enter button ("ادخلي ♡") = ALAA's registration: one visit
//    {who: 'alaa'} is written (fail-silent), then the overlay fades away
//    and the main app is shown. It always records 'alaa', no identity
//    check — this is Alaa's path.
//  - Double-tap on the small "صُنع بحب وهدوء" text at the bottom of the
//    overlay = AHMED's registration: one visit {who: 'ahmed'} is written
//    (fail-silent), then the overlay fades away and the MAIN page is
//    shown (not the admin page). A deliberate admin gesture, so it
//    records 'ahmed' directly, no identity check.
// A single `welcomeDismissed` flag (plus disabling the enter button after
// the first tap) guarantees exactly one visit per load; the two paths are
// mutually exclusive — once dismissed, nothing more is logged from here.
// The default 'messages' section visit is logged once on dismiss, when
// she actually enters the main page. The overlay stays dismissed until
// the next app load (a reload shows it again).
let welcomeDismissed = false;
const welcomeOverlay = $('welcomeOverlay');
const welcomeEnterBtn = $('welcomeEnterBtn');
const welcomeCredit = $('welcomeCredit');
// Deep link from a notification tap (?view=messages|poems|photos|themes):
// parsed at boot, applied once the welcome screen is dismissed.
let pendingDeepLinkView = null;
function dismissWelcome(who) {
  if (welcomeDismissed) return;
  welcomeDismissed = true;
  startEntryMusic();
  if (welcomeEnterBtn) welcomeEnterBtn.disabled = true;
  try {
    addDoc(collection(db, 'visits'), {
      at: serverTimestamp(),
      who,
      ua: (navigator.userAgent || '').slice(0, 120),
    }).catch(() => {});
  } catch { /* silent */ }
  if (entryMusicBtn) entryMusicBtn.style.display = 'none'; // welcome screen only
  if (who === 'ahmed') ahmedEntrySession = true;
  logSectionVisit('messages'); // default section counts once, on entry, tagged who
  if (who === 'alaa') waterGarden(); // her entry waters the rose
  if (welcomeOverlay) {
    welcomeOverlay.classList.add('fading');
    setTimeout(() => { welcomeOverlay.classList.add('hidden'); }, 500);
  }
  // A notification tap asked for a specific tab — open it once the
  // welcome screen is gone.
  if (pendingDeepLinkView) {
    const view = pendingDeepLinkView;
    pendingDeepLinkView = null;
    setTimeout(() => showView(view), 550);
  }
}
let enterDodges = 0;
const DODGE_TEXTS = [
  'لااا مش هنا 😜',
  'قربتي قربتي 🙈',
  'حاولي تاني يا سندريلا ♡',
  'خلاص آخر مرة... ادخلي ♡',
];
if (welcomeOverlay && welcomeEnterBtn) {
  welcomeEnterBtn.addEventListener('click', () => {
    if (enterDodges < 4) {
      enterDodges += 1;
      const x = Math.round((Math.random() * 2 - 1) * 115) || 90;
      const y = Math.round((Math.random() * 2 - 1) * 65);
      welcomeEnterBtn.style.transform = `translate(${x}px, ${y}px)`;
      welcomeEnterBtn.textContent = DODGE_TEXTS[enterDodges - 1];
      return;
    }
    dismissWelcome('alaa');
  });
}
let welcomeCreditTaps = 0;
let welcomeCreditTimer = null;
if (welcomeOverlay && welcomeCredit) {
  welcomeCredit.addEventListener('click', () => {
    welcomeCreditTaps += 1;
    clearTimeout(welcomeCreditTimer);
    welcomeCreditTimer = setTimeout(() => { welcomeCreditTaps = 0; }, 2000);
    if (welcomeCreditTaps >= 2) {
      welcomeCreditTaps = 0;
      dismissWelcome('ahmed');
    }
  });
}


// ---------- حديقتنا: garden, mood, bottle, wish, gratitude, bouquet ----------
// Cairo calendar day key (YYYY-MM-DD) — all daily features roll over at
// Cairo midnight, same as the daily message.
function cairoDayKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(date);
}
function shiftDayKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}
const dayWord = (n) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n <= 10 ? 'أيام' : 'يوم');

// --- rose garden: grows with her daily entry, wilts when she misses a day
let gardenBrokenStreak = false;
function renderGarden(data) {
  const rose = $('gardenRose');
  const status = $('gardenStatus');
  if (!rose || !status) return;
  if (!data || !data.lastDay) {
    rose.textContent = '🌱';
    rose.classList.remove('wilted');
    status.textContent = 'الوردة مستنياكي تسقيها بدخولك ♡';
    return;
  }
  const today = cairoDayKey();
  const missed = data.lastDay < shiftDayKey(today, -1);
  const streak = data.streak || 1;
  rose.textContent = missed ? '🥀' : streak === 1 ? '🌱' : streak === 2 ? '🌿' : streak === 3 ? '🌷' : '🌹';
  rose.classList.toggle('wilted', missed);
  if (missed) {
    status.textContent = 'الوردة دبلانة شوية عشان غبتي... ادخلي واسقيها ♡';
  } else if (gardenBrokenStreak) {
    status.textContent = 'الوردة كانت دبلانة، بس رجعتي وسقيتيها ♡ نبدأ من جديد';
  } else {
    status.textContent = `الوردة بقالها ${streak} ${dayWord(streak)} بتكبر معاكي 🌹`;
  }
}
function initGarden() {
  try {
    onSnapshot(doc(db, 'garden', 'state'), (snap) => {
      renderGarden(snap.exists() ? snap.data() : null);
    }, () => {});
  } catch { /* silent */ }
}
async function waterGarden() {
  try {
    const ref = doc(db, 'garden', 'state');
    const snap = await getDoc(ref);
    const today = cairoDayKey();
    const d = snap.exists() ? snap.data() : null;
    if (d && d.lastDay === today) { renderGarden(d); return; }
    const continued = d && d.lastDay === shiftDayKey(today, -1);
    gardenBrokenStreak = !!d && !continued;
    const next = {
      streak: continued ? (d.streak || 1) + 1 : 1,
      total: (d && d.total ? d.total : 0) + 1,
      lastDay: today,
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, next, { merge: true });
    renderGarden(next);
  } catch { /* silent */ }
}



// --- Alaa's rose: a rose named after her, blooming more every visit day
function initNamedRose() {
  const rose = $('namedRose');
  if (!rose) return;
  function bloom(total) {
    const t = total || 0;
    const stage = t <= 0 ? '🌱' : t === 1 ? '🌿' : t === 2 ? '🌷' : '🌹';
    rose.textContent = stage;
    rose.style.fontSize = (56 + Math.min(t, 50) * 1.2) + 'px';
    rose.style.filter = `drop-shadow(0 0 ${12 + Math.min(t, 40)}px rgba(244,114,182,0.55))`;
    $('namedRoseText').textContent = t
      ? `وردة آلاء اتفتحت ${t} ${t === 1 ? 'مرة' : t === 2 ? 'مرتين' : 'مرات'}، وكل يوم تدخلي فيه تكبر أكتر 🌹`
      : 'وردة متسمية باسمك، بتتفتح أكتر كل يوم تدخلي فيه ♡';
  }
  bloom(0);
  try {
    onSnapshot(doc(db, 'garden', 'state'), (snap) => {
      bloom(snap.exists() ? (snap.data().total || 0) : 0);
    }, () => {});
  } catch { /* silent */ }
}

// --- moon tonight: real phase computed from the lunar cycle
const MOON_PHASES = [
  { name: 'محاق', ic: '🌑', dua: 'اللهم اجعل بداية الشهر ده بداية خير وبركة عليكي يا آلاء، واكتب لك فيه كل اللي بتتمنيه.' },
  { name: 'هلال أول الشهر', ic: '🌒', dua: 'ربنا يهل عليكي بالخير والرزق وراحة البال، ويجعل أيامك كلها نور.' },
  { name: 'تربيع أول', ic: '🌓', dua: 'اللهم نور قلبك وطريقك، واهديكي للي فيه خيرك وسعادتك دايمًا.' },
  { name: 'أحدب متزايد', ic: '🌔', dua: 'ربنا يكملك فرحتك على خير، ويزيدك من فضله وكرمه يا سندريلا.' },
  { name: 'بدر', ic: '🌕', dua: 'يا بدر الليالي، ربنا يجعل وشك منور دايمًا زي القمر، ويحفظك من كل شر.' },
  { name: 'أحدب متناقص', ic: '🌖', dua: 'اللهم اجعل همومك تتناقص زي نور القمر، وفرحتك تزيد كل يوم.' },
  { name: 'تربيع أخير', ic: '🌗', dua: 'ربنا يريح قلبك ويطمنك، ويكتب لك في اللي جاي أجمل مما فات.' },
  { name: 'هلال آخر الشهر', ic: '🌘', dua: 'اللهم اختم الشهر ده عليكي بالستر والعافية، وابدأ اللي جاي بالفرحة.' },
];
function initMoon() {
  const emojiEl = $('moonEmoji');
  if (!emojiEl) return;
  const SYNODIC = 29.530588853;
  const EPOCH = Date.UTC(2000, 0, 6, 18, 14); // known new moon
  const age = (((Date.now() - EPOCH) / 86400000) % SYNODIC + SYNODIC) % SYNODIC;
  const idx = Math.floor(((age / SYNODIC) * 8) + 0.5) % 8;
  const phase = MOON_PHASES[idx];
  const illumination = Math.round(((1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2) * 100);
  emojiEl.textContent = phase.ic;
  $('moonName').textContent = phase.name;
  $('moonInfo').textContent = `نور القمر النهاردة ${illumination}٪ · عمره ${Math.floor(age) + 1} ${dayWord(Math.floor(age) + 1)}`;
  $('moonDua').textContent = phase.dua;
  const says = [
    'القمر بيقولك: أنا لسه صغير، بس نورك سابقني يا آلاء 🌙',
    'القمر بيقولك: هلالي شبه ابتسامتك النهاردة يا سندريلا 🌙',
    'القمر بيقولك: نصي منور ونصك انتي منور الدنيا كلها 🌙',
    'القمر بيقولك: قربت أكمل، وانتي كاملة من زمان يا قمر 🌙',
    'القمر بيقولك: النهاردة أنا بدر، بس انتي أحلى مني يا آلاء 🌕',
    'القمر بيقولك: نوري بيقل ونورك بيزيد كل يوم 🌙',
    'القمر بيقولك: حتى وأنا نص، شايفك كاملة الجمال 🌙',
    'القمر بيقولك: هختفي شوية، بس انتي عمرك ما تختفي من القلب 🌙',
  ];
  const saysEl = $('moonSays');
  if (saysEl) {
    saysEl.textContent = says[idx];
    saysEl.classList.remove('hidden');
  }
  // the moon winks at her every few seconds
  if (!window.__moonWink) {
    window.__moonWink = true;
    const wink = () => {
      emojiEl.classList.remove('wink');
      void emojiEl.offsetWidth;
      emojiEl.classList.add('wink');
      const original = emojiEl.textContent;
      emojiEl.textContent = '😉';
      setTimeout(() => { emojiEl.textContent = original; }, 550);
      setTimeout(wink, 4200 + Math.random() * 3800);
    };
    setTimeout(wink, 2600);
  }
}


// --- her horoscope today: she picks her sign once, a new reading daily
const ZODIAC = [
  { name: 'الحمل', ic: '♈' }, { name: 'الثور', ic: '♉' }, { name: 'الجوزاء', ic: '♊' },
  { name: 'السرطان', ic: '♋' }, { name: 'الأسد', ic: '♌' }, { name: 'العذراء', ic: '♍' },
  { name: 'الميزان', ic: '♎' }, { name: 'العقرب', ic: '♏' }, { name: 'القوس', ic: '♐' },
  { name: 'الجدي', ic: '♑' }, { name: 'الدلو', ic: '♒' }, { name: 'الحوت', ic: '♓' },
];
const HOROSCOPES = [
  'النهاردة قلبك هيبقى أخف من امبارح، وفي كلمة حلوة جاية في طريقك هتغير مودك كله.',
  'النجوم بتقول إن في حد بيفكر فيكي دلوقتي وبيبتسم من غير سبب.',
  'يوم مناسب للهدوء والدلع، متحمليش نفسك فوق طاقتها يا سندريلا.',
  'في فرحة صغيرة مستنياكي النهاردة، خلي عينيكي مفتوحة عليها.',
  'طاقتك النهاردة عالية وضحكتك هتعدي اللي حواليكي، استغليها.',
  'النهاردة يوم الحظ في الحب، كلمة منك هتوصل لقلب اللي بتحبيه على طول.',
  'خدي بالك من نفسك النهاردة، جسمك محتاج راحة وقلبك محتاج طبطبة.',
  'في خبر حلو بيقرب منك خطوة خطوة، اصبري وكملي زي ما انتي.',
  'النهاردة لونك هيبقى منور أكتر من العادة، والكل هيلاحظ.',
  'متخافيش من قرار صغير واقف قدامك، قلبك عارف الطريق الصح.',
  'يومك هيبدأ هادي ويخلص بضحكة، وعد من النجوم.',
  'في ذكرى حلوة هتعدي على بالك النهاردة وهتخليكي تبتسمي لوحدك.',
  'النهاردة مناسب تكلمي حد وحشك، الكلام هيفرق معاكي أوي.',
  'ربنا كاتب لك النهاردة ستر ورضا، امشي مطمنة.',
  'طاقتك الرومانسية في أعلى مستوياتها النهاردة، استعدي لدلع زيادة.',
  'في حاجة كنتِ مستنياها هتتحرك النهاردة أخيرًا.',
  'النهاردة يومك في الشغل والدراسة، تركيزك عالي ونجاحك قريب.',
  'خليكي قريبة من اللي بيحبوكي النهاردة، حضنهم دوا.',
  'النجوم بتطمنك: اللي جاي أحلى من اللي فات بكتير.',
  'في مفاجأة صغيرة من حد بيحبك في الطريق إليكي.',
  'النهاردة اسمعي أغنيتك المفضلة وارقصي، روحك محتاجة ده.',
  'قلبك النهاردة هيبقى دافي، وكل اللي يقرب منك هيحس بده.',
  'متردديش في طلب المساعدة النهاردة، اللي حواليكي بيحبوكي.',
  'يوم مناسب لبداية عادة حلوة صغيرة هتفرق معاكي بعدين.',
  'النهاردة عينيكي هتلمع زيادة، يمكن عشان حد شايفك أجمل واحدة في الدنيا.',
  'في باب خير هيتفتح لك النهاردة من حيث لا تحتسبي.',
  'خدي نفس عميق وابتسمي، النهاردة يومك يا قمر.',
  'النهاردة كلامك هيوصل ويأثر، اختاري كلماتك بحب.',
  'ربنا هيعوضك النهاردة عن تعب فات، خلي قلبك مستعد للفرحة.',
  'آخر اليوم هيبقى أحلى من أوله، استني الحلو جاي.',
];
const LUCKY_COLORS = ['وردي', 'أحمر', 'ذهبي', 'موف', 'أبيض', 'سماوي', 'خوخي', 'فضي'];
function initHoroscope() {
  const grid = $('zodiacGrid');
  if (!grid) return;
  let picked = 2; // Alaa is Gemini (born June 5) — default until she picks
  try {
    const saved = localStorage.getItem('cinderella_zodiac');
    if (saved !== null) picked = Number(saved);
  } catch { /* ignore */ }
  const { dayNumber } = todayMessage(new Date());
  function render() {
    grid.querySelectorAll('.zodiac-btn').forEach((b, i) => b.classList.toggle('picked', i === picked));
    if (picked < 0) {
      $('horoscopeText').textContent = 'اختاري برجك يا سندريلا عشان تعرفي حظك النهاردة 🔮';
      $('horoscopeMeta').textContent = '';
      return;
    }
    const sign = ZODIAC[picked];
    const text = HOROSCOPES[(dayNumber + picked * 7) % HOROSCOPES.length];
    const lucky = ((dayNumber * 3 + picked * 5) % 9) + 1;
    const color = LUCKY_COLORS[(dayNumber + picked * 3) % LUCKY_COLORS.length];
    $('horoscopeText').textContent = `${sign.ic} برج ${sign.name}: ${text}`;
    $('horoscopeMeta').textContent = `رقم حظك النهاردة ${lucky} · لون حظك ${color} ♡`;
  }
  ZODIAC.forEach((sign, i) => {
    const b = document.createElement('button');
    b.className = 'zodiac-btn';
    b.innerHTML = `<span class="zodiac-ic">${sign.ic}</span>${sign.name}`;
    b.onclick = () => {
      picked = i;
      try { localStorage.setItem('cinderella_zodiac', String(i)); } catch { /* ignore */ }
      render();
    };
    grid.appendChild(b);
  });
  render();
}


// --- mirror of sweet words: a new compliment every tap
const COMPLIMENTS = [
  'المراية بتقول: النهاردة شكلك أحلى من امبارح، وده صعب أصلًا.',
  'عيونك النهاردة فيها لمعة تخطف القلب يا آلاء.',
  'ضحكتك دي أحلى حاجة في اليوم كله، خليها على طول.',
  'وشك منور زي القمر، والمراية شاهدة.',
  'انتي النهاردة سندريلا بجد، مش بس اسم التطبيق.',
  'شعرك وحجابك وكل تفاصيلك حلوين أوي النهاردة.',
  'المراية بتسأل: هو في حد أجمل منك؟ والإجابة لأ.',
  'ابتسامتك دي دوا لأي حد يشوفها.',
  'النهاردة طلتك تخلي الدنيا أخف وأجمل.',
  'انتي مش بس حلوة، انتي راحة وسكينة.',
  'المراية شايفة قلبك قبل شكلك، وقلبك أجمل.',
  'كل يوم بتزيدي جمال، المراية تعبت من العد.',
  'نظرتك النهاردة فيها دلع الدنيا كله.',
  'انتي أجمل وردة في الحديقة دي كلها.',
  'وجودك بيخلي المكان أحلى، دي حقيقة مش مجاملة.',
  'المراية بتقولك: احمدي ربنا على الجمال ده، واحنا بنحمده عليكي.',
  'خدودك وردي وروحك أخف من النسيم النهاردة.',
  'انتي الحلوة اللي الكلام الحلو اتعمل عشانها.',
  'لو الجمال ليه عنوان، عنوانه آلاء ورد.',
  'النهاردة شكلك يفتح النفس على الحياة.',
  'عيونك بحر، واللي يبص فيهم يغرق وهو مبسوط.',
  'انتي نجمة، والمراية مجرد بتعكس نورك.',
  'كل تفصيلة فيكي حلوة، حتى سكوتك حلو.',
  'المراية بتختم: انتي أحلى صدفة في حياة أحمد.',
];
function initMirror() {
  const btn = $('mirrorBtn');
  if (!btn) return;
  let last = -1;
  btn.onclick = () => {
    let i = Math.floor(Math.random() * COMPLIMENTS.length);
    if (i === last) i = (i + 1) % COMPLIMENTS.length;
    last = i;
    const el = $('mirrorMsg');
    el.textContent = COMPLIMENTS[i];
    el.classList.remove('hidden');
  };
}


// --- fog mirror: wipe the fog to reveal her name + a sweet line
function initFogMirror() {
  const canvas = $('fogCanvas');
  if (!canvas) return;
  const lines = [
    'أجمل وش شافته المراية دي هو وشك يا سندريلا ♡',
    'الضباب بيروح، وحبك في قلبي ما بيروحش.',
    'كل ما تمسحي الضباب، قلبي بينور أكتر.',
    'اسمك مكتوب على المراية وعلى قلبي.',
    'انتي النور اللي بيبان بعد الضباب.',
    'وشك أحلى من القمر في السحاب.',
    'المراية دي ما بتعكسش غير جمالك.',
  ];
  const dayIdx = Math.abs(Math.floor(Date.now() / 86400000)) % lines.length;
  $('fogMsg').textContent = lines[dayIdx];
  const ctx = canvas.getContext('2d');
  function fog() {
    const r = canvas.parentElement.getBoundingClientRect();
    canvas.width = Math.max(r.width, 200);
    canvas.height = 220;
    const g = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    g.addColorStop(0, 'rgba(235,240,245,0.97)');
    g.addColorStop(0.5, 'rgba(210,220,232,0.96)');
    g.addColorStop(1, 'rgba(235,240,245,0.97)');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 90; i += 1) {
      ctx.beginPath();
      ctx.arc(Math.random() * canvas.width, Math.random() * canvas.height, 8 + Math.random() * 26, 0, 7);
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fill();
    }
  }
  fog();
  let wiping = false;
  function wipe(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) * (canvas.width / r.width);
    const y = (e.clientY - r.top) * (canvas.height / r.height);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(x, y, 34, 0, 7);
    ctx.fill();
  }
  canvas.addEventListener('pointerdown', (e) => { wiping = true; wipe(e); });
  canvas.addEventListener('pointermove', (e) => { if (wiping) wipe(e); });
  window.addEventListener('pointerup', () => { wiping = false; });
  $('fogReset').onclick = fog;
}

// --- hourglass: flip it, hearts fall, then a message appears
function initHourglass() {
  const canvas = $('hourglassCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const lines = [
    'كل ثانية بتعدي، بحبك فيها أكتر من اللي قبلها ♡',
    'الوقت بيعدي، وانتي ثابتة في قلبي.',
    'لو الزمن يرجع، هختارك كل مرة.',
    'كل قلب نزل ده نبضة من قلبي ليكي.',
    'استنيتي لحد الآخر؟ أنا هستناكي العمر كله.',
    'الرمل بيخلص، وحبي ليكي ما بيخلصش.',
    'انتي أحلى وقت في يومي يا سندريلا.',
  ];
  let running = false;
  let flipped = false;
  function drawGlass(progress) {
    ctx.clearRect(0, 0, 200, 240);
    ctx.strokeStyle = 'rgba(255,120,180,0.9)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(45, 15); ctx.lineTo(155, 15); ctx.lineTo(105, 115);
    ctx.lineTo(155, 225); ctx.lineTo(45, 225); ctx.lineTo(95, 115);
    ctx.closePath(); ctx.stroke();
    ctx.fillStyle = '#8a5a2b';
    ctx.fillRect(35, 5, 130, 10);
    ctx.fillRect(35, 225, 130, 10);
    // hearts pile at bottom grows with progress; top pile shrinks
    ctx.font = '13px serif';
    const total = 26;
    const fallen = Math.floor(progress * total);
    for (let i = 0; i < total - fallen; i += 1) {
      const row = Math.floor(i / 7); const col = i % 7;
      ctx.fillText('♡', 62 + col * 12, 95 - row * 13);
    }
    for (let i = 0; i < fallen; i += 1) {
      const row = Math.floor(i / 8); const col = i % 8;
      ctx.fillText('♥', 58 + col * 12, 218 - row * 13);
    }
  }
  drawGlass(1);
  $('hourglassFlip').onclick = () => {
    if (running) return;
    running = true;
    flipped = !flipped;
    canvas.style.transform = flipped ? 'rotate(180deg)' : 'rotate(0deg)';
    $('hourglassMsg').classList.add('hidden');
    setTimeout(() => {
      canvas.style.transform = 'rotate(0deg)';
      flipped = false;
      const start = performance.now();
      const dur = 6000;
      function frame(now) {
        const t = Math.min((now - start) / dur, 1);
        drawGlass(t);
        if (t < 1) {
          // falling heart stream
          ctx.font = '14px serif';
          ctx.fillText('♥', 94, 120 + ((now / 9) % 80));
          requestAnimationFrame(frame);
        } else {
          running = false;
          const idx = Math.abs(Math.floor(Date.now() / 86400000)) % lines.length;
          const el = $('hourglassMsg');
          el.textContent = lines[idx];
          el.classList.remove('hidden');
        }
      }
      requestAnimationFrame(frame);
    }, 850);
  };
}

// --- key to her heart + soap bubble
function initCertificate(){ const b=$('certBtn'),c=$('certificateBox'); if(!b||!c) return; b.onclick=()=>{c.classList.remove('cert-open'); void c.offsetWidth; c.classList.add('cert-open');}; }
function initPillowMsg(){ const b=$('pillowBtn'),m=$('pillowMsg'); if(!b||!m) return; const lines=['صباحك ورد يا سندريلا، ربنا يخلي ضحكتك منورة الدنيا 🌹','نامي مطمنة يا آلاء، دعواتي حواليكي في كل وقت 🤲','انتي أجمل حكاية يا سندريلا، وكل يوم بيكي أحلى 💗','ربنا يحفظك يا آلاء ويبعد عنك كل تعب 🌸','وجودك نعمة يا سندريلا، ربنا يديمها عليا وعليكي ✨','قلبك أبيض يا آلاء، وربنا يجبر خاطرك دايمًا 🌹','تصبحي على خير يا سندريلا، وأحلامك كلها ورد 🌙']; b.onclick=()=>{m.textContent=DAILY_LINES(lines); m.classList.remove('hidden');}; }
const DAILY_LINES = (arr) => arr[Math.abs(Math.floor(Date.now() / 86400000)) % arr.length];
function initHeartKey() {
  const btn = $('heartKeyBtn');
  if (!btn) return;
  const lines = [
    'قلبك اتفتح، ولقيت نفسي جواه من زمان ♡',
    'المفتاح ده ما بيفتحش غير قلبك انتي.',
    'كل ما تفتحي قلبك، حبي بيزيد نور.',
    'قلبك أأمن مكان في الدنيا ليا.',
    'فتحتي القلب، وطلع منه حب يكفي العمر كله.',
    'انتي المفتاح والقفل والقلب كله.',
    'قلبك بيقول: أحمد ساكن هنا على طول.',
  ];
  btn.onclick = () => {
    $('heartLock').classList.add('open');
    $('heartLock').textContent = '💗';
    const el = $('heartKeyMsg');
    el.textContent = DAILY_LINES(lines);
    el.classList.remove('hidden');
  };
}
function initSoapBubble() {
  const bubble = $('soapBubble');
  if (!bubble) return;
  const lines = [
    'فرقعتي الفقاعة، وطلع منها حب ما بيفرقعش ♡',
    'كل فقاعة بتطير، قلبي بيطير وراكي.',
    'انتي خفيفة على قلبي زي الفقاعة، وحاضرة فيه على طول.',
    'الفقاعة راحت، وكلمتي ليكي ثابتة: بحبك.',
    'ضحكتك أجمل من ألف فقاعة ملونة.',
    'كل ما تفرقعي واحدة، تطلع واحدة جديدة بحب جديد.',
    'انتي الفقاعة اللي عمري ما عايزها تفرقع.',
  ];
  bubble.onclick = () => {
    bubble.classList.add('pop');
    const el = $('bubbleMsg');
    el.textContent = DAILY_LINES(lines);
    el.classList.remove('hidden');
    setTimeout(() => bubble.classList.remove('pop'), 900);
  };
}

// --- wish lantern + star jar
function initLantern() {
  const btn = $('lanternBtn');
  if (!btn) return;
  const duas = [
    'ربنا يحفظك يا آلاء ويبارك في عمرك وصحتك ♡',
    'اللهم ارزق آلاء سعادة ما بتنتهيش وطمأنينة في قلبها.',
    'ربنا يفتح لآلاء أبواب الخير من حيث لا تحتسب.',
    'اللهم اجعل أيام آلاء كلها نور وفرح ورضا.',
    'ربنا يحقق لآلاء كل اللي بتتمناه ويزيدها من فضله.',
    'اللهم احفظ آلاء من كل سوء واجعلها في أمانك دايمًا.',
    'ربنا يرزق آلاء ضحكة ما تفارقش وشها أبدًا.',
  ];
  btn.onclick = () => {
    btn.classList.add('fly');
    const el = $('lanternMsg');
    el.textContent = DAILY_LINES(duas);
    el.classList.remove('hidden');
    setTimeout(() => btn.classList.remove('fly'), 3200);
  };
}
function initStarJar() {
  const jar = $('starJar');
  if (!jar) return;
  const lines = [
    'كل نجمة في البرطمان ده يوم شفتك فيه أو فكرت فيكي ♡',
    'نجومك بتزيد، وحبي ليكي بيزيد معاها.',
    'انتي نجمة البرطمان ونجمة قلبي.',
    'كل يوم تدخلي، السما بتقرب مننا أكتر.',
    'البرطمان هيتملى، وقلبي مليان بيكي من زمان.',
    'نجمة النهاردة بتقول: بحبك يا سندريلا.',
    'انتي ألمع نجمة في سما أيامي.',
  ];
  const start = Date.parse('2026-12-08T00:00:00+02:00');
  const days = Math.max(Math.floor((Date.now() - start) / 86400000) + 1, 1);
  const count = Math.min(days, 60);
  jar.textContent = '⭐'.repeat(count);
  $('starJarCount').textContent = `في البرطمان ${days} نجمة، نجمة لكل يوم من يوم ما التطبيق اتعمل عشانك ♡`;
  jar.onclick = () => {
    jar.classList.remove('shake');
    void jar.offsetWidth;
    jar.classList.add('shake');
    const el = $('starJarMsg');
    el.textContent = DAILY_LINES(lines);
    el.classList.remove('hidden');
  };
}

// --- mailbox + wheel of fortune (own sections)
function initMailbox(){
  const btn=$('mailboxBtn'); if(!btn) return;
  const letters=[
    'إلى سندريلا قلبي، وجودك في حياتي أجمل صدفة، وكل يوم بحبك أكتر من اللي قبله.',
    'يا آلاء، ضحكتك هي الشمس اللي بتنور أيامي، ما تحرمينيش منها أبدًا.',
    'لو النجوم بتتكلم كانت قالت إنك أجمل ما في السما والأرض.',
    'ربنا يخليكي ليا يا أغلى الناس، ويحفظ قلبك من كل حزن.',
    'انتي مش بس حبيبتي، انتي راحتي وطمأنينتي وبيتي.',
    'كل ما أشوفك بحس إن الدنيا لسه بخير، وإن الحب الحقيقي موجود.',
    'وعد مني: هفضل جنبك في الفرح قبل الحزن، لآخر العمر.',
  ];
  btn.onclick=()=>{
    btn.classList.remove('open'); void btn.offsetWidth; btn.classList.add('open');
    $('letterText').textContent=DAILY_LINES(letters);
    $('letterBox').classList.remove('hidden');
  };
}
function initWheel(){
  const wheel=$('wheelEl'), btn=$('wheelBtn'); if(!wheel||!btn) return;
  const prizes=[
    'حظك النهاردة: دعاء من قلبي ليكي بالسعادة والرضا ♡',
    'حظك النهاردة: حضن كبير مستنيكي من أحمد 🤗',
    'حظك النهاردة: انتي أجمل بنت في الدنيا، وده مش حظ ده حقيقة ♡',
    'حظك النهاردة: وردة حمرا ليكي يا سندريلا 🌹',
    'حظك النهاردة: يومك هيبقى حلو زي قلبك بالظبط.',
    'حظك النهاردة: بحبك، ودي أكبر جايزة في العجلة كلها ♡',
    'حظك النهاردة: ربنا هيحقق لك أمنية قريبة بإذن الله.',
    'حظك النهاردة: ابتسامتك النهاردة هتنور الدنيا كلها.',
  ];
  let deg=0;
  btn.onclick=()=>{
    const idx=Math.floor(Math.random()*prizes.length);
    deg += 1440 + (360 - idx*45) - (deg % 360);
    wheel.style.transform='rotate('+deg+'deg)';
    const el=$('wheelMsg'); el.classList.add('hidden');
    setTimeout(()=>{ el.textContent=prizes[idx]; el.classList.remove('hidden'); }, 4100);
  };
}

// --- snow globe + compass + cloud
function initSnowGlobe(){
  const g=$('snowGlobe'); if(!g) return;
  $('snowFlakes').textContent='❄ '.repeat(60);
  const lines=['قلبك أبيض زي الثلج يا آلاء، وربنا يحفظه من كل حزن ♡','كل ندفة ثلج بتدعيلك بالسعادة والطمأنينة.','انتي دفا قلبي في عز البرد.','ربنا يجعل أيامك بيضا ونقية زي الثلج.','حبك في قلبي ما بيدوبش أبدًا.','يا أجمل من كل فصول السنة.','وجودك بيخلي الشتا ربيع.'];
  g.onclick=()=>{ g.classList.remove('shake'); void g.offsetWidth; g.classList.add('shake');
    const el=$('snowMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); };
}
function initCompass(){
  const c=$('compassEl'), n=$('compassNeedle'); if(!c||!n) return;
  const lines=['النجمة بتقول: ربنا يحفظك يا آلاء ويبارك في عمرك ⭐','النجمة بتقول: طريقك كله نور وفرح بإذن الله.','النجمة بتقول: انتي وجهة قلبي الوحيدة ♡','النجمة بتقول: أمنيتك قريبة، اصبري وابتسمي.','النجمة بتقول: بحبك في كل الاتجاهات.','النجمة بتقول: يومك هيبقى أجمل مما تتخيلي.','النجمة بتقول: انتي نجمة سمايا اللي ما بتغيبش.'];
  let deg=0;
  c.onclick=()=>{ deg+=720+Math.floor(Math.random()*360); n.style.transform='rotate('+deg+'deg)';
    const el=$('compassMsg'); el.classList.add('hidden');
    setTimeout(()=>{ el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); },2700); };
}
function initCloud(){
  const b=$('cloudBtn'); if(!b) return;
  const lines=['سحابة الأمنيات بتمطر عليكي حب وسعادة يا سندريلا ♡','كل قلب نازل من السحابة دعوة ليكي بالخير.','ربنا يمطر على قلبك فرح ما بينتهيش.','انتي الغيمة الحلوة اللي بتظلل أيامي.','أمنيتك وصلت السما، واستني الفرج القريب.','حبك مطر بيروي قلبي كل يوم.','يا أجمل سحابة عدت في سمايا.'];
  b.onclick=()=>{ $('cloudRain').textContent='💗'.repeat(12);
    const el=$('cloudMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); };
}

// --- crown + lamp + train + balloon
function initCrown(){
  const b=$('crownBtn'); if(!b) return;
  const titles=['لقبك النهاردة: أميرة قلبي 👑','لقبك النهاردة: ملكة أيامي 👑','لقبك النهاردة: سندريلا الحكاية كلها 👑','لقبك النهاردة: نجمة السما والأرض 👑','لقبك النهاردة: أجمل بنت في الدنيا 👑','لقبك النهاردة: حبيبة عمري 👑','لقبك النهاردة: وردة قلبي 👑'];
  b.onclick=()=>{ b.classList.remove('sparkle'); void b.offsetWidth; b.classList.add('sparkle');
    const el=$('crownMsg'); el.textContent=DAILY_LINES(titles); el.classList.remove('hidden'); };
}
function initLamp(){
  const b=$('lampBtn'); if(!b) return;
  const lines=['المصباح بيقول: أمنيتك هتتحقق قريب يا آلاء 🪔','المصباح بيقول: ربنا هيفتح لك أبواب الخير كلها.','المصباح بيقول: انتي أغلى أمنية اتحققت في حياتي ♡','المصباح بيقول: سعادتك جاية في الطريق.','المصباح بيقول: بحبك، ودي أمنية ما بتخلصش.','المصباح بيقول: قلبك هيطمن قريب بإذن الله.','المصباح بيقول: انتي نور المصباح ونور أيامي.'];
  b.onclick=()=>{ const el=$('lampMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); };
}
function initTrain(){
  const t=$('trainEl'), b=$('trainBtn'); if(!t||!b) return;
  const lines=['القطار جايب لك رسالة: وحشتيني يا سندريلا 🚂','القطار جايب لك باقة ورد وكلمة بحبك 🌹','القطار جايب لك دعوة بالسعادة والرضا.','القطار جايب لك حضن كبير من أحمد 🤗','القطار جايب لك خبر حلو قريب بإذن الله.','القطار جايب لك قلبي، خليه معاكي على طول ♡','القطار جايب لك ابتسامة تنور يومك.'];
  b.onclick=()=>{ t.classList.remove('go'); void t.offsetWidth; t.classList.add('go');
    const el=$('trainMsg'); el.classList.add('hidden');
    setTimeout(()=>{ el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); },1800); };
}
function initBalloon(){
  const b=$('balloonBtn'); if(!b) return;
  const lines=['البالونة طايرة شايلة كلمة: بحبك يا آلاء 🎈','البالونة شايلة دعوة ليكي بالفرح والطمأنينة.','كل ما البالونة تعلى، حبي ليكي يعلى معاها.','البالونة شايلة أمنيتك للسما، وهترجع لك محققة.','انتي خفيفة على قلبي زي البالونة، وغالية زي السما.','البالونة بتقول: ابتسمي يا سندريلا.','حبك بيطير بيا فوق الدنيا كلها.'];
  b.onclick=()=>{ b.classList.add('fly');
    const el=$('balloonMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden');
    setTimeout(()=>b.classList.remove('fly'),3400); };
}

// --- bridge + sundial + well sections
function initBridge(){
  const b=$('bridgeBtn'); if(!b) return;
  const lines=['جسر القمر بيوصّل قلبي بقلبك كل ليلة يا آلاء 🌙','امشي على جسر النور، هتلاقيني مستنيكي في آخره ♡','ربنا ينور طريقك زي ما القمر منور الجسر.','انتي القمر، وأنا الجسر اللي بيوصّل ليكي.','كل خطوة على الجسر دعوة ليكي بالسعادة.','حبك نور ما بيطفيش أبدًا.','يا أجمل من القمر في ليلة تمامه.'];
  b.onclick=()=>{ $('bridgeArc').classList.add('show');
    const el=$('bridgeMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); };
}
function initSundial(){
  const d=$('sundialEl'), sh=$('sundialShadow'); if(!d||!sh) return;
  const lines=['ساعة الشمس بتقول: وقتك كله فرح يا سندريلا ☀️','الشمس بتقول: انتي شمس أيامي اللي ما بتغيبش.','الظل وقف على كلمة: بحبك ♡','الشمس بتقول: يومك منور زي وشك.','كل ساعة بتعدي حبي ليكي بيزيد.','ربنا يجعل أيامك كلها نور ودفا.','انتي دفا قلبي في كل الفصول.'];
  let deg=0;
  d.onclick=()=>{ deg+=360+Math.floor(Math.random()*360); sh.style.transform='rotate('+deg+'deg)';
    const el=$('sundialMsg'); el.classList.add('hidden');
    setTimeout(()=>{ el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); },2500); };
}
function initWell(){
  const b=$('wellBtn'); if(!b) return;
  const lines=['البير بيقول: أمنيتك هتتحقق قريب يا آلاء ⛲','عملة القلب وصلت، والدعوة اتسمعت.','ربنا يحقق لك كل اللي بتتمنيه ويزيد.','أمنيتي أنا اتحققت من يوم ما عرفتك ♡','البير بيقول: الفرح جاي في الطريق.','قلبك يستاهل كل خير الدنيا.','استني البشرى القريبة بإذن الله.'];
  b.onclick=()=>{ const el=$('wellMsg'); el.textContent='💗 '+DAILY_LINES(lines); el.classList.remove('hidden'); };
}



function initRoseWheel(){
  const w=$('roseWheel'), b=$('roseWheelBtn'); if(!w||!b) return;
  const lines=['الوردة الحمرا بتقولك: بحبك يا آلاء 🌹','وردة النهاردة دعاء: ربنا يفرح قلبك ويحفظك 🤲','الوردة الوردي بتقول: ضحكتك أجمل من كل الورد 🌸','رسالة الوردة: انتي سندريلا قلبي، النهاردة وكل يوم ♡','الوردة بتقولك: يومك هيبقى حلو زيك بإذن الله 🌷','قلبك يستاهل بستان ورد كله فرح يا آلاء 💗','الوردة الأخيرة بتقول: ربنا ما يحرمني منك أبدًا 💐'];
  let deg=0;
  b.onclick=()=>{ deg+=1080+Math.floor(Math.random()*360); w.style.transform='rotate('+deg+'deg)';
    const el=$('roseWheelMsg'); el.classList.add('hidden');
    setTimeout(()=>{ el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); },2600); };
}
function initNileBoat(){
  const b=$('nileBoat'); if(!b) return;
  const lines=['المركب شايل وردة باسمك يا آلاء وبيقولك: ربنا يروق بالك ويفرح قلبك 🌹','موجة النيل بتدعيلك بيوم هادي وجميل زي ضحكتك.','كل ما المركب يعدي، حبي ليكي بيزيد يا سندريلا ♡','ربنا يجعل طريقك سلس زي مية النيل، من غير تعب ولا حزن.','الوردة اللي على المركب دي انتي: أجمل ما في النيل كله.','يا آلاء، انتي المرسى اللي قلبي بيرتاح عنده.','النهاردة المركب جايبلك خبر حلو بإذن الله، ابتسمي.'];
  b.onclick=()=>{ b.classList.remove('sail'); void b.offsetWidth; b.classList.add('sail');
    const el=$('nileMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); };
}
function initWishCandle(){
  const c=$('wishCandle'); if(!c) return;
  const duas=['ربنا يحققلك أمنيتك يا آلاء ويكتبلك الخير حيث كان 🤲','يا رب احفظ آلاء وبارك في عمرها وصحتها وفرح قلبها.','ربنا يرزقك يا آلاء سعادة ما تنتهيش وطمأنينة ما تزولش.','يا رب اجعل أيام آلاء كلها نور ورضا وبركة.','ربنا يبعد عنك كل هم وحزن يا آلاء ويقربلك كل خير.','يا رب حقق لآلاء ما تتمنى وزيادة من فضلك الكريم.','ربنا يجعل قلبك مطمئن دايمًا يا آلاء وينور طريقك.'];
  c.onclick=()=>{ const el=$('candleMsg');
    if(c.classList.contains('lit')){ c.classList.remove('lit'); el.textContent='طفيتي الشمعة واتمنيتي ♡ '+DAILY_LINES(duas); }
    else { c.classList.add('lit'); el.textContent='الشمعة ولعت تاني بدعاء جديد ليكي يا آلاء 🕯️ '+DAILY_LINES(duas); }
    el.classList.remove('hidden'); };
}

function initMsgBird(){
  const b=$('msgBird'); if(!b) return;
  const lines=['العصفور بيقولك يا آلاء: انتي أجمل خبر في يومي كله 🐦♡','رسالة النهاردة: ربنا يفرح قلبك زي ما فرحتيني بوجودك.','العصفور جابلك دعوة: يا رب احفظ آلاء وبارك في عمرها.','بيقولك: ضحكتك دي رزق، ربنا ما يحرمني منها.','رسالتك النهاردة: انتي سندريلا قلبي، النهاردة وكل يوم.','العصفور بيغني باسمك يا آلاء وبيتمنالك يوم جميل.','من قلبي لقلبك: بحبك وربنا يخليكي ليا يا آلاء ♡'];
  b.onclick=()=>{ b.classList.remove('fly'); void b.offsetWidth; b.classList.add('fly');
    setTimeout(()=>{ const el=$('birdMsg'); el.textContent=DAILY_LINES(lines); el.classList.remove('hidden'); },900); };
}
// --- puzzle of her photo: tap two tiles to swap, complete the picture
// photo changes daily at 12 noon Cairo, like Mahra (Ahmed, 2026-12-14)
let puzzleSrc = './welcome-bg.jpg';
let puzzleDay = '';
function dailyPuzzleSrc() {
  const tOf = (p) => { const t = p.at || p.createdAt; return t && t.toMillis ? t.toMillis() : 0; };
  const sorted = photosCache.filter((p) => photoSrc(p)).sort((a, b) => tOf(a) - tOf(b));
  if (!sorted.length) return './welcome-bg.jpg';
  const slot = Math.max(welcomeSlot(), 0);
  return photoSrc(sorted[slot % sorted.length]) || './welcome-bg.jpg';
}
function initPuzzle() {
  const board = $('puzzle');
  if (!board) return;
  const N = 3;
  let order = [];
  let picked = -1;
  let moves = 0;
  const msgs = [
    'برافو يا سندريلا 🎉 ركبتي الصورة، وقلبي متركب عليكي من زمان ♡',
    'كملتيها يا قمر 🌙 زي ما انتي مكملة أيامي.',
    'أجمل صورة لأجمل واحدة، وخلصتيها بسرعة كمان ♡',
  ];
  function render() {
    board.innerHTML = '';
    order.forEach((tile, pos) => {
      const b = document.createElement('button');
      b.className = 'puzzle-tile' + (pos === picked ? ' picked' : '');
      const col = tile % N;
      const row = Math.floor(tile / N);
      b.style.backgroundImage = `url("${puzzleSrc}")`;
      b.style.backgroundSize = '300% 300%';
      b.style.backgroundPosition = `${(col / (N - 1)) * 100}% ${(row / (N - 1)) * 100}%`;
      b.setAttribute('aria-label', 'قطعة بازل');
      b.onclick = () => {
        if (board.classList.contains('done')) return;
        if (picked === -1) { picked = pos; render(); return; }
        if (picked === pos) { picked = -1; render(); return; }
        [order[picked], order[pos]] = [order[pos], order[picked]];
        picked = -1;
        moves += 1;
        render();
        if (order.every((t, i) => t === i)) {
          board.classList.add('done');
          const el = $('puzzleMsg');
          el.textContent = msgs[Math.floor(Math.random() * msgs.length)] + ` (في ${moves} حركة)`;
          el.classList.remove('hidden');
        }
      };
      board.appendChild(b);
    });
  }
  function shuffle() {
    order = Array.from({ length: N * N }, (_, i) => i);
    do {
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    } while (order.every((t, i) => t === i));
    picked = -1;
    moves = 0;
    board.classList.remove('done');
    $('puzzleMsg').classList.add('hidden');
    render();
  }
  $('puzzleShuffle').onclick = shuffle;
  window.__puzzleRefresh = () => {
    const src = dailyPuzzleSrc();
    const day = String(welcomeSlot());
    if (src !== puzzleSrc || day !== puzzleDay) { puzzleSrc = src; puzzleDay = day; shuffle(); }
  };
  puzzleSrc = dailyPuzzleSrc();
  puzzleDay = String(welcomeSlot());
  shuffle();
}


// --- photo tree: every leaf is one of her photos
function initPhotoTree() {
  const tree = $('photoTree');
  if (!tree) return;
  try {
    onSnapshot(collection(db, 'photos'), (snap) => {
      const items = [];
      snap.forEach((d) => {
        const data = d.data();
        const src = data.url || data.imageData;
        if (src) items.push({ src, at: data.at || data.createdAt });
      });
      items.sort((a, b) => {
        const tOf = (d) => (d.at && d.at.toMillis ? d.at.toMillis() : 0);
        return tOf(a) - tOf(b);
      });
      const leaves = items.slice(0, 14);
      tree.innerHTML = '';
      if (!leaves.length) {
        tree.innerHTML = '<p class="muted" style="text-align:center;padding-top:120px">الشجرة مستنية أول صورة 🌳</p>';
      }
      leaves.forEach((it, i) => {
        const angle = (i / Math.max(leaves.length, 1)) * Math.PI * 2;
        const ring = i % 3;
        const rx = 26 + ring * 13;
        const ry = 30 + ring * 10;
        const size = 58 - ring * 8;
        const leaf = document.createElement('div');
        leaf.className = 'tree-leaf';
        leaf.style.width = size + 'px';
        leaf.style.height = size + 'px';
        leaf.style.left = `calc(${50 + Math.cos(angle) * rx}% - ${size / 2}px)`;
        leaf.style.top = `calc(${38 + Math.sin(angle) * ry}% - ${size / 2}px)`;
        leaf.style.backgroundImage = `url("${it.src}")`;
        leaf.style.animationDelay = (i * 0.35) + 's';
        leaf.style.zIndex = String(10 - ring);
        tree.appendChild(leaf);
      });
      $('photoTreeCount').textContent = items.length
        ? `في الشجرة ${items.length} ${items.length === 1 ? 'صورة' : items.length === 2 ? 'صورتين' : 'صور'} وبتكبر مع كل صورة جديدة 🌳`
        : '';
    }, () => {});
  } catch { /* silent */ }
}


// --- a star that follows her finger and leaves a trail of light
function initTouchStar() {
  const canvas = $('touchStar');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const bgStars = Array.from({ length: 80 }, () => ({
    x: Math.random() * W, y: Math.random() * H,
    r: 0.5 + Math.random() * 1.2, phase: Math.random() * Math.PI * 2,
  }));
  let star = { x: W / 2, y: H / 2 };
  let target = { x: W / 2, y: H / 2 };
  let trail = [];
  function toCanvas(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  }
  canvas.addEventListener('pointermove', (e) => { target = toCanvas(e); });
  canvas.addEventListener('pointerdown', (e) => { target = toCanvas(e); });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    bgStars.forEach((st) => {
      ctx.globalAlpha = 0.25 + 0.3 * (0.5 + 0.5 * Math.sin(t / 900 + st.phase));
      ctx.fillStyle = '#e9d5ff';
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    });
    star.x += (target.x - star.x) * 0.12;
    star.y += (target.y - star.y) * 0.12;
    trail.push({ x: star.x, y: star.y, life: 1 });
    if (trail.length > 42) trail.shift();
    trail.forEach((pt) => {
      pt.life -= 0.022;
      if (pt.life <= 0) return;
      ctx.globalAlpha = pt.life * 0.8;
      ctx.fillStyle = '#fde68a';
      ctx.shadowColor = 'rgba(253,230,138,0.95)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1 + pt.life * 3.2, 0, Math.PI * 2);
      ctx.fill();
    });
    trail = trail.filter((pt) => pt.life > 0);
    ctx.globalAlpha = 1;
    ctx.font = '34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(253,230,138,1)';
    ctx.shadowBlur = 22;
    ctx.fillText('⭐', star.x, star.y);
    ctx.shadowBlur = 0;
    if (!reduced) requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}


// --- word order game: arrange the words into Ahmed's sentence
const WORD_SENTENCES = [
  'انتي أجمل حاجة حصلت في حياتي',
  'ضحكتك بتنور أيامي كلها يا سندريلا',
  'قلبي اختارك من أول نظرة',
  'وجودك جنبي بيخلي الدنيا أخف',
  'انتي القمر اللي منور ليلي',
  'كل يوم معاكي عيد يا آلاء',
  'ربنا يخليكي ليا طول العمر',
  'عيونك بحر وأنا غرقان فيه',
  'انتي وردة عمري وفرحة قلبي',
  'مهما الدنيا تلف هرجع لك',
  'اسمك محفور في قلبي على طول',
  'انتي سكينة قلبي وراحة بالي',
];
function initWordGame() {
  const bank = $('wordGameBank');
  if (!bank) return;
  const answer = $('wordGameAnswer');
  let sentence = [];
  let placed = [];
  function render() {
    answer.innerHTML = '';
    if (!placed.length) {
      answer.innerHTML = '<span class="muted">دوسي على الكلمات بالترتيب هنا</span>';
    }
    placed.forEach((w) => {
      const b = document.createElement('button');
      b.className = 'word-chip placed';
      b.textContent = w;
      b.onclick = () => {
        placed.splice(placed.indexOf(w), 1);
        render();
      };
      answer.appendChild(b);
    });
    bank.innerHTML = '';
    shuffled.forEach((w) => {
      const b = document.createElement('button');
      b.className = 'word-chip' + (placed.filter((x) => x === w).length >= sentence.filter((x) => x === w).length && placed.includes(w) ? ' used' : '');
      b.textContent = w;
      b.onclick = () => {
        if (placed.length >= sentence.length) return;
        placed.push(w);
        render();
        if (placed.length === sentence.length) {
          const el = $('wordGameMsg');
          if (placed.join(' ') === sentence.join(' ')) {
            el.textContent = 'برافو يا سندريلا 🎉 رتبتيها صح، والجملة دي من قلبي ليكي ♡';
          } else {
            el.textContent = 'قربتي يا قمر 🙈 دوسي على الكلمات اللي فوق عشان تشيليها وحاولي تاني.';
          }
          el.classList.remove('hidden');
        }
      };
      bank.appendChild(b);
    });
  }
  let shuffled = [];
  let lastIdx = -1;
  function newRound() {
    let idx = Math.floor(Math.random() * WORD_SENTENCES.length);
    if (idx === lastIdx) idx = (idx + 1) % WORD_SENTENCES.length;
    lastIdx = idx;
    sentence = WORD_SENTENCES[idx].split(' ');
    shuffled = [...sentence];
    do {
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
    } while (shuffled.join(' ') === sentence.join(' '));
    placed = [];
    $('wordGameMsg').classList.add('hidden');
    render();
  }
  $('wordGameNext').onclick = newRound;
  newRound();
}


// --- app age counter: days since the app was made for her (2026-12-08)
function initAppAge() {
  const el = $('appAgeText');
  if (!el) return;
  const start = new Date('2026-12-08T00:00:00+02:00');
  const nowCairo = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
  const days = Math.floor((nowCairo - start) / 86400000) + 1;
  el.textContent = 'التطبيق ده معمول عشانك من ' + days + ' أيام ♡ وكل يوم بيكبر بحبك';
}

// --- mood of the day (a sad mood notifies Ahmed via the sender poll)
const MOODS = [
  { v: 'love', ic: '😍', label: 'مبسوطة أوي', reply: 'يا رب دايمًا مبسوطة كده ♡' },
  { v: 'happy', ic: '🥰', label: 'حاسة بحب', reply: 'وأحمد بيحبك أكتر ♡' },
  { v: 'good', ic: '😊', label: 'كويسة', reply: 'الحمد لله، ربنا يديمها عليكي ♡' },
  { v: 'ok', ic: '😐', label: 'عادي', reply: 'بكرة أحلى بإذن الله ♡' },
  { v: 'sad', ic: '😔', label: 'زعلانة', reply: 'ربنا يطبطب على قلبك... أحمد هيطمن عليكي ♡' },
  { v: 'tired', ic: '😢', label: 'تعبانة', reply: 'ربنا يقويكي... أحمد هيطمن عليكي ♡' },
];
function initMood() {
  const row = $('moodRow');
  if (!row) return;
  const today = cairoDayKey();
  let picked = null;
  try { picked = localStorage.getItem('cinderella_mood_' + today); } catch { /* ignore */ }
  MOODS.forEach((m) => {
    const b = document.createElement('button');
    b.className = 'mood-btn' + (picked === m.v ? ' picked' : '');
    b.innerHTML = `<span class="mood-ic">${m.ic}</span>${m.label}`;
    b.onclick = () => {
      row.querySelectorAll('.mood-btn').forEach((x) => x.classList.remove('picked'));
      b.classList.add('picked');
      try { localStorage.setItem('cinderella_mood_' + today, m.v); } catch { /* ignore */ }
      $('moodStatus').textContent = m.reply;
      try {
        addDoc(collection(db, 'moods'), {
          day: today, mood: m.v, emoji: m.ic, label: m.label,
          who: 'alaa', at: serverTimestamp(),
        }).catch(() => {});
      } catch { /* silent */ }
    };
    row.appendChild(b);
  });
  const current = MOODS.find((m) => m.v === picked);
  if (current) $('moodStatus').textContent = current.reply;
}

// --- message bottle: a random note from Ahmed on every tap
const BOTTLE_STARTERS = [
  'افتكري دايمًا إنك أجمل حاجة حصلت في حياتي ♡',
  'لو الدنيا ضاقت بيكي، أنا هنا... دايمًا هنا.',
  'ضحكتك هي أحلى أغنية سمعتها في حياتي.',
  'ربنا يخليكي ليا يا سندريلا ♡',
  'كل يوم معاكي هو عيد صغير.',
];
let bottleMessages = [];
let lastBottleIdx = -1;
function initBottle() {
  const btn = $('bottleBtn');
  if (!btn) return;
  try {
    onSnapshot(collection(db, 'bottle_messages'), (snap) => {
      bottleMessages = [];
      snap.forEach((d) => { const t = (d.data().text || '').trim(); if (t) bottleMessages.push(t); });
    }, () => {});
  } catch { /* silent */ }
  btn.onclick = () => {
    const list = bottleMessages.length ? bottleMessages : BOTTLE_STARTERS;
    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === lastBottleIdx) idx = (idx + 1) % list.length;
    lastBottleIdx = idx;
    const el = $('bottleMsg');
    el.textContent = list[idx];
    el.classList.remove('hidden');
  };
}

// --- star wish: one wish a night becomes a star in her sky
function renderWishSky(count) {
  const sky = $('wishSky');
  if (!sky) return;
  sky.innerHTML = '';
  const shown = Math.min(count, 120);
  for (let i = 0; i < shown; i += 1) {
    const star = document.createElement('span');
    star.className = 'wish-star';
    star.textContent = '✦';
    // deterministic pseudo-random placement so stars don't jump around
    const x = ((i * 37.7 + 13) % 96) + 1;
    const y = ((i * 53.3 + 7) % 86) + 4;
    star.style.left = x + '%';
    star.style.top = y + '%';
    star.style.fontSize = (10 + ((i * 7) % 9)) + 'px';
    star.style.animationDelay = ((i * 0.37) % 2.6) + 's';
    sky.appendChild(star);
  }
  $('wishCount').textContent = count > 0
    ? `عندك ${count} ${count === 1 ? 'نجمة' : count === 2 ? 'نجمتين' : 'نجوم'} في السماء ⭐`
    : 'لسه مفيش نجوم... اكتبي أول أمنية ⭐';
}
function initWish() {
  try {
    onSnapshot(doc(db, 'stars', 'state'), (snap) => {
      renderWishSky(snap.exists() ? (snap.data().count || 0) : 0);
    }, () => renderWishSky(0));
  } catch { renderWishSky(0); }
  const btn = $('wishBtn');
  if (!btn) return;
  const today = cairoDayKey();
  let wished = false;
  try { wished = localStorage.getItem('cinderella_wish_day') === today; } catch { /* ignore */ }
  if (wished) $('wishStatus').textContent = 'أمنية النهاردة اتعلقت على نجمة خلاص ⭐ ارجعي بكرة لأمنية جديدة.';
  btn.onclick = async () => {
    const text = $('wishInput').value.trim();
    if (!text) { $('wishStatus').textContent = 'اكتبي أمنيتك الأول ♡'; return; }
    if (wished) { $('wishStatus').textContent = 'أمنية واحدة كل ليلة يا سندريلا ⭐ ارجعي بكرة.'; return; }
    wished = true;
    try { localStorage.setItem('cinderella_wish_day', today); } catch { /* ignore */ }
    $('wishInput').value = '';
    $('wishStatus').textContent = 'أمنيتك اتعلقت على نجمة ⭐ ربنا يحققها ليكي ♡';
    try {
      await addDoc(collection(db, 'wishes'), { text, day: today, who: 'alaa', at: serverTimestamp() });
      await setDoc(doc(db, 'stars', 'state'), { count: increment(1) }, { merge: true });
    } catch { /* silent */ }
  };
}




// --- Alaa's star: named after her, shines brighter every day she visits
function initAlaaStar() {
  const star = $('alaaStar');
  if (!star) return;
  function shine(total) {
    const level = Math.min(total || 0, 60);
    star.style.fontSize = (54 + level * 1.4) + 'px';
    star.style.filter = `drop-shadow(0 0 ${14 + level}px rgba(253,230,138,${0.45 + Math.min(level, 40) / 80}))`;
    $('alaaStarText').textContent = total
      ? `نجمة آلاء لمعت ${total} ${total === 1 ? 'مرة' : total === 2 ? 'مرتين' : 'مرات'}، وكل ما تدخلي تلمع أكتر ♡`
      : 'نجمة متسمية باسمك في سما التطبيق، وبتلمع أكتر كل ما تدخلي ♡';
  }
  shine(0);
  try {
    onSnapshot(doc(db, 'garden', 'state'), (snap) => {
      shine(snap.exists() ? (snap.data().total || 0) : 0);
    }, () => {});
  } catch { /* silent */ }
}

// --- her name written in stars: sample the letters, light them as stars
function initNameStars() {
  const canvas = $('nameStars');
  if (!canvas) return;
  const W = canvas.width;
  const H = canvas.height;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const octx = off.getContext('2d');
  octx.fillStyle = '#fff';
  octx.textAlign = 'center';
  octx.textBaseline = 'middle';
  octx.font = '700 150px system-ui, sans-serif';
  octx.fillText('آلاء', W / 2, H / 2 - 30);
  octx.font = '700 64px system-ui, sans-serif';
  octx.fillText('ورد', W / 2, H / 2 + 95);
  let points = [];
  try {
    const data = octx.getImageData(0, 0, W, H).data;
    for (let y = 0; y < H; y += 5) {
      for (let x = 0; x < W; x += 5) {
        if (data[(y * W + x) * 4 + 3] > 140 && Math.random() < 0.72) {
          points.push({
            x: x + (Math.random() * 4 - 2),
            y: y + (Math.random() * 4 - 2),
            r: 1 + Math.random() * 1.9,
            phase: Math.random() * Math.PI * 2,
            speed: 0.6 + Math.random() * 1.6,
          });
        }
      }
    }
  } catch { points = []; }
  const bgStars = Array.from({ length: 90 }, () => ({
    x: Math.random() * W, y: Math.random() * H,
    r: 0.5 + Math.random() * 1.1, phase: Math.random() * Math.PI * 2,
  }));
  const ctx = canvas.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let meteor = null;
  let nextMeteor = performance.now() + 1200;
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    if (!reduced && !meteor && t > nextMeteor) {
      meteor = { x: W * (0.55 + Math.random() * 0.4), y: 20 + Math.random() * 70, start: t };
    }
    if (meteor) {
      const p = (t - meteor.start) / 1100;
      if (p >= 1) { meteor = null; nextMeteor = t + 3500 + Math.random() * 4000; }
      else {
        const hx = meteor.x - p * 340;
        const hy = meteor.y + p * 150;
        const grad = ctx.createLinearGradient(hx, hy, hx + 110, hy - 48);
        grad.addColorStop(0, 'rgba(255,255,255,0.95)');
        grad.addColorStop(1, 'rgba(253,230,138,0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(hx + 110, hy - 48);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(255,255,255,0.95)';
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }
    bgStars.forEach((st) => {
      ctx.globalAlpha = 0.25 + 0.3 * (0.5 + 0.5 * Math.sin(t / 900 + st.phase));
      ctx.fillStyle = '#e9d5ff';
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    });
    points.forEach((pt) => {
      const tw = 0.55 + 0.45 * Math.sin(t / 700 * pt.speed + pt.phase);
      ctx.globalAlpha = tw;
      ctx.fillStyle = '#fde68a';
      ctx.shadowColor = 'rgba(253,230,138,0.95)';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    if (!reduced) requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}

// --- word garden: every sweet word from Ahmed is a flower she can tap
const FLOWER_EMOJIS = ['🌸', '🌹', '🌷', '🌻', '🌺', '🌼', '💐', '🪷'];
function initWordGarden() {
  const garden = $('wordGarden');
  if (!garden) return;
  try {
    onSnapshot(collection(db, 'word_flowers'), (snap) => {
      const items = [];
      snap.forEach((d) => { const t = (d.data().text || '').trim(); if (t) items.push({ text: t, at: d.data().at }); });
      items.sort((a, b) => {
        const tOf = (d) => (d.at && d.at.toMillis ? d.at.toMillis() : 0);
        return tOf(a) - tOf(b);
      });
      garden.innerHTML = '';
      if (!items.length) {
        garden.innerHTML = '<p class="muted">الحديقة مستنية أول وردة من أحمد 🌸</p>';
      }
      items.forEach((it, i) => {
        const b = document.createElement('button');
        b.className = 'word-flower';
        b.textContent = FLOWER_EMOJIS[i % FLOWER_EMOJIS.length];
        b.style.fontSize = (30 + ((i * 13) % 22)) + 'px';
        b.setAttribute('aria-label', 'وردة');
        b.onclick = () => {
          const el = $('wordFlowerMsg');
          el.textContent = it.text;
          el.classList.remove('hidden');
        };
        garden.appendChild(b);
      });
      $('wordGardenCount').textContent = items.length
        ? `في الحديقة ${items.length} ${items.length === 1 ? 'وردة' : items.length === 2 ? 'وردتين' : 'وردات'} من أحمد 🌸`
        : '';
    }, () => {});
  } catch { /* silent */ }
}

// --- gratitude box: a happy thing every day, kept on her device + Firestore
function gratitudeArchive() {
  try { return JSON.parse(localStorage.getItem('cinderella_gratitude') || '[]'); } catch { return []; }
}
function renderGratitude() {
  const list = $('gratitudeList');
  if (!list) return;
  const items = gratitudeArchive();
  list.innerHTML = '';
  items.slice(0, 30).forEach((it) => {
    const div = document.createElement('div');
    div.className = 'gratitude-item';
    const date = document.createElement('div');
    date.className = 'gratitude-date';
    date.textContent = new Date(it.day + 'T12:00:00').toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
    const text = document.createElement('div');
    text.textContent = it.text;
    div.append(date, text);
    list.appendChild(div);
  });
}
function initGratitude() {
  renderGratitude();
  const btn = $('gratitudeBtn');
  if (!btn) return;
  btn.onclick = () => {
    const text = $('gratitudeInput').value.trim();
    if (!text) return;
    const today = cairoDayKey();
    const items = gratitudeArchive();
    items.unshift({ day: today, text });
    try { localStorage.setItem('cinderella_gratitude', JSON.stringify(items.slice(0, 365))); } catch { /* ignore */ }
    $('gratitudeInput').value = '';
    renderGratitude();
    try {
      addDoc(collection(db, 'gratitude'), { text, day: today, who: 'alaa', at: serverTimestamp() }).catch(() => {});
    } catch { /* silent */ }
  };
}

// --- bouquet from Ahmed: card in the garden + a surprise overlay when new
function listenBouquet() {
  try {
    onSnapshot(doc(db, 'bouquet', 'current'), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      const atMs = d.at && d.at.toMillis ? d.at.toMillis() : 0;
      $('bouquetCard').classList.remove('hidden');
      $('bouquetMsg').textContent = d.message || 'من غير مناسبة... بس عشان بحبك ♡';
      $('bouquetDate').textContent = atMs
        ? new Date(atMs).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' })
        : '';
      let seen = 0;
      try { seen = Number(localStorage.getItem('cinderella_bouquet_seen') || 0); } catch { /* ignore */ }
      if (atMs > seen && !isAdminDevice()) {
        $('bouquetOverlayMsg').textContent = d.message || 'من غير مناسبة... بس عشان بحبك ♡';
        const petals = $('bouquetPetals');
        petals.innerHTML = '';
        for (let i = 0; i < 26; i += 1) {
          const petal = document.createElement('span');
          petal.className = 'bouquet-petal';
          petal.textContent = i % 3 === 0 ? '🌸' : '♡';
          petal.style.left = ((i * 41) % 100) + '%';
          petal.style.fontSize = (14 + ((i * 11) % 18)) + 'px';
          petal.style.animationDuration = (5 + ((i * 7) % 6)) + 's';
          petal.style.animationDelay = ((i * 0.53) % 5) + 's';
          petals.appendChild(petal);
        }
        $('bouquetOverlay').classList.remove('hidden');
        $('bouquetCloseBtn').onclick = () => {
          try { localStorage.setItem('cinderella_bouquet_seen', String(atMs)); } catch { /* ignore */ }
          $('bouquetOverlay').classList.add('hidden');
        };
      }
    }, () => {});
  } catch { /* silent */ }
}

// --- welcome photo: new photo fixed until 2026-12-13, then rotates
// through the Photos section every 12 hours (Ahmed's request 2026-12-12)
const WELCOME_ROTATE_FROM = '2026-12-12'; // shifted 2026-12-14 so welcome+puzzle move to next photo now
function welcomeSlot() {
  const start = Date.parse(WELCOME_ROTATE_FROM + 'T00:00:00+02:00');
  return Math.floor((Date.now() - start - 43200000) / 86400000); // changes daily at 12 noon Cairo
}
function updateWelcomePhoto() {
  if (!welcomeOverlay || !photosCache.length) return;
  if (cairoDayKey() < WELCOME_ROTATE_FROM) return; // keep the new welcome-bg.jpg
  const tOf = (p) => {
    const t = p.at || p.createdAt;
    return t && t.toMillis ? t.toMillis() : 0;
  };
  const sorted = photosCache.filter((p) => photoSrc(p)).sort((a, b) => tOf(a) - tOf(b));
  if (!sorted.length) return;
  const slot = Math.max(welcomeSlot(), 0);
  const src = photoSrc(sorted[slot % sorted.length]);
  if (!src) return;
  welcomeOverlay.style.backgroundImage =
    'radial-gradient(ellipse 90% 60% at 50% 110%, rgba(var(--glow-c), 0.20), transparent 60%),' +
    'linear-gradient(180deg, rgba(var(--scrim), 0.78) 0%, rgba(var(--scrim), 0.48) 38%, rgba(var(--scrim), 0.45) 55%, rgba(var(--scrim), 0.82) 100%),' +
    `url("${src}")`;
  welcomeOverlay.style.backgroundSize = 'auto, auto, cover';
  welcomeOverlay.style.backgroundPosition = 'center, center, center 30%';
  welcomeOverlay.style.backgroundRepeat = 'no-repeat';
}
// Rollover while the app stays open: new message at Cairo midnight,
// welcome photo every 12 hours from 2026-12-13.
let lastCairoDay = cairoDayKey();
let lastWelcomeSlot = welcomeSlot();
setInterval(() => {
  const now = cairoDayKey();
  const slot = welcomeSlot();
  if (now !== lastCairoDay) {
    lastCairoDay = now;
    renderToday();
    readStatus = { ahmed: false, alaa: false };
    listenReadStatus();
    updateReadButton();
  }
  if (slot !== lastWelcomeSlot) {
    lastWelcomeSlot = slot;
    updateWelcomePhoto();
    if (window.__puzzleRefresh) window.__puzzleRefresh();
  }
}, 60000);

// ---------- boot ----------
renderToday();
resolveReadButton(); // start the admin check for the read-receipt button
listenReadStatus();
updateReadButton();
listenDailyMessages();
listenPoems();
listenPhotos();
// No visit is logged here: the welcome-screen tap IS the registration
// (see dismissWelcome() above), and the default 'messages' section visit
// is logged when the overlay is dismissed.
listenUpdates();
initGarden();
initMoon();
initNamedRose();
initHoroscope();
initMirror();
initFogMirror();
initHourglass();
initHeartKey();
initSoapBubble();
initLantern();
renderSongAlbum();
initPuzzle();
initPhotoTree();
initTouchStar();
initWordGame();
initAppAge();
initMood();
initBottle();
initWish();
initGratitude();
initWordGarden();
initNameStars();
initAlaaStar();
listenBouquet();
initThemes(); // Themes section: cached theme paints instantly, Firestore syncs live
// Deep link from a notification tap: ?view=messages|poems|photos|themes
try {
  const v = new URLSearchParams(window.location.search).get('view');
  if (v && SECTION_VIEWS.includes(v)) pendingDeepLinkView = v;
} catch { /* ignore */ }
// FCM token (native v2.0 wrapper only): register now, and again once
// identity has resolved (~2.5s) so the `who` field is right.
requestPushToken();
setTimeout(requestPushToken, 2500);
// In-app update banner for the old v1.5 wrapper (HEAD-guarded: only when
// the v2.0 APK actually exists on the site).
maybeShowUpdateBanner();

// ---------- ambient falling hearts (behind all content, never covers text) ----------
// Small pink hearts fall slowly with a slight side-to-side drift, looping forever.
// Each heart randomizes its size (8–18px), fall time (14–20s) and opacity (0.25–0.4);
// a negative animation-delay spreads them along the fall path so ~10–14 are on
// screen at once. The layer is pointer-events: none and z-index 0 (behind #app,
// the nav and the modal), and inside the welcome overlay it sits above the photo
// but below the welcome text — so hearts can never cover text or intercept taps.
function spawnHearts(containerId, count) {
  const container = document.getElementById(containerId);
  if (!container) return;
  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'falling-heart';
    el.textContent = '♡';
    const duration = 14 + Math.random() * 6; // 14–20s slow fall
    el.style.left = (Math.random() * 100).toFixed(2) + '%';
    el.style.fontSize = (8 + Math.random() * 10).toFixed(0) + 'px'; // 8–18px
    el.style.setProperty('--heart-opacity', (0.25 + Math.random() * 0.15).toFixed(2));
    el.style.animationDuration = duration.toFixed(1) + 's';
    el.style.animationDelay = (-Math.random() * duration).toFixed(1) + 's';
    container.appendChild(el);
  }
}
spawnHearts('heartsRain', 12);    // main pages: behind the cards, visible in the gaps/edges
spawnHearts('welcomeHearts', 10); // welcome screen: over the photo, behind the text

// PWA service worker (best-effort, only when served over http)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
