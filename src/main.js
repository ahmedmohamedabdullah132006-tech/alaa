import './styles.css';
import { db, auth, storage, ADMIN_EMAIL } from './firebase.js';
import { DAILY_MESSAGES, todayMessage } from './messages.js';
import {
  collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, serverTimestamp, getDocs, query, orderBy, limit,
} from 'firebase/firestore';
import { signInWithEmailAndPassword, signOut, onAuthStateChanged } from 'firebase/auth';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const isAdminDeviceHidden = () => localStorage.getItem('alaa_world_admin_hidden') === '1';

let isAdmin = false;
let editingPoemId = null;
let remoteMessages = new Map(); // dayNumber -> text
let poemsCache = [];
let photosCache = [];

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
  const input = $('todayMessageInput');
  if (input && document.activeElement !== input) input.value = finalText;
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

// Admin: edit today's message
$('saveTodayMessageBtn').addEventListener('click', async () => {
  if (!isAdmin) return;
  const { dayNumber } = todayMessage(new Date());
  const text = $('todayMessageInput').value.trim();
  if (!text) return;
  const btn = $('saveTodayMessageBtn');
  btn.disabled = true;
  try {
    await setDoc(doc(db, 'daily_messages', `day-${dayNumber}`), {
      day: dayNumber, text, updatedAt: serverTimestamp(), updatedBy: ADMIN_EMAIL,
    });
    markContentUpdated('message', 'أحمد حدّث رسالة اليوم');
    alert('تم حفظ رسالة اليوم، وهتوصل لكل الأجهزة فورًا.');
  } catch (e) {
    alert('تعذّر الحفظ: ' + (e.message || e));
  } finally {
    btn.disabled = false;
  }
});

// ---------- poems ----------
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
    if (isAdmin) {
      const row = document.createElement('div');
      row.className = 'btn-row';
      const edit = document.createElement('button');
      edit.className = 'btn small secondary';
      edit.textContent = 'تعديل';
      edit.onclick = () => startEditPoem(p);
      const del = document.createElement('button');
      del.className = 'btn small danger';
      del.textContent = 'حذف';
      del.onclick = () => deletePoem(p.id);
      row.append(edit, del);
      div.appendChild(row);
    }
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

function startEditPoem(p) {
  editingPoemId = p.id;
  $('poemTitle').value = p.title || '';
  $('poemText').value = p.text || '';
  $('adminPoemForm').classList.remove('hidden');
  $('savePoemBtn').textContent = 'حفظ التعديل';
  showView('poems');
  $('poemText').focus();
}

async function deletePoem(id) {
  if (!isAdmin) return;
  if (!confirm('تحذف الكتابة دي؟')) return;
  try {
    await deleteDoc(doc(db, 'poems', id));
    markContentUpdated('poem', 'تحديث جديد في كتابات أحمد');
  } catch (e) { alert('تعذّر الحذف: ' + (e.message || e)); }
}

$('addPoemBtn').addEventListener('click', () => {
  editingPoemId = null;
  $('poemTitle').value = '';
  $('poemText').value = '';
  $('savePoemBtn').textContent = 'حفظ الكتابة';
  $('adminPoemForm').classList.remove('hidden');
  $('poemText').focus();
});
$('cancelPoemBtn').addEventListener('click', () => {
  editingPoemId = null;
  $('adminPoemForm').classList.add('hidden');
});
$('savePoemBtn').addEventListener('click', async () => {
  if (!isAdmin) return;
  const title = $('poemTitle').value.trim();
  const text = $('poemText').value.trim();
  if (!text) { alert('اكتب النص الأول.'); return; }
  const btn = $('savePoemBtn');
  btn.disabled = true;
  const wasEditing = !!editingPoemId;
  try {
    if (editingPoemId) {
      await updateDoc(doc(db, 'poems', editingPoemId), { title, text, updatedAt: serverTimestamp() });
    } else {
      await addDoc(collection(db, 'poems'), { title, text, createdAt: serverTimestamp(), createdBy: ADMIN_EMAIL });
    }
    markContentUpdated('poem', wasEditing ? 'أحمد عدّل كتابة في كتابات أحمد' : 'أحمد أضاف كتابة جديدة في كتابات أحمد');
    editingPoemId = null;
    $('adminPoemForm').classList.add('hidden');
    $('poemTitle').value = '';
    $('poemText').value = '';
  } catch (e) {
    alert('تعذّر الحفظ: ' + (e.message || e));
  } finally {
    btn.disabled = false;
  }
});

// ---------- photos ----------
function renderPhotos() {
  const grid = $('photosGrid');
  const empty = $('photosEmpty');
  grid.innerHTML = '';
  if (!photosCache.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  photosCache.forEach((p) => {
    const img = document.createElement('img');
    img.src = p.url;
    img.alt = 'صورة';
    img.loading = 'lazy';
    img.onclick = () => {
      $('photoModalImg').src = p.url;
      $('photoModalMeta').textContent = (p.addedBy || 'صورة') +
        (p.createdAt?.toDate ? ' — ' + p.createdAt.toDate().toLocaleDateString('ar-EG') : '');
      $('photoModal').classList.remove('hidden');
    };
    grid.appendChild(img);
  });
}

function listenPhotos() {
  try {
    onSnapshot(collection(db, 'photos'), (snap) => {
      photosCache = [];
      snap.forEach((d) => photosCache.push({ id: d.id, ...d.data() }));
      photosCache.sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return tb - ta;
      });
      renderPhotos();
    }, () => renderPhotos());
  } catch {
    renderPhotos();
  }
}

function downscaleImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 900;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('تعذّر تجهيز الصورة'))), 'image/jpeg', 0.75);
    };
    img.onerror = () => reject(new Error('تعذّر قراءة الصورة'));
    img.src = url;
  });
}

$('photoInput').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const status = $('photoStatus');
  status.textContent = 'جاري رفع الصورة…';
  const addedBy = isAdmin ? 'أحمد (الأدمن)' : 'آلاء';
  try {
    const blob = await downscaleImage(file);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    let url = null;
    let storedAs = 'storage';
    try {
      const storageRef = ref(storage, `photos/${name}`);
      await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
      url = await getDownloadURL(storageRef);
    } catch (storageErr) {
      // Fallback: Storage not enabled / rules block upload — store as data URL in Firestore.
      storedAs = 'dataUrl';
      url = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
      status.textContent = 'ملاحظة: التخزين السحابي غير متاح حاليًا، فاتحفظت الصورة داخل قاعدة البيانات (قد تكون أبطأ). فعّل Firebase Storage من Console لرفع أسرع.';
    }
    await addDoc(collection(db, 'photos'), {
      url, storedAs, addedBy, createdAt: serverTimestamp(),
    });
    markContentUpdated('photo', 'صورة جديدة في الألبوم');
    if (storedAs === 'storage') status.textContent = 'تمت إضافة الصورة بنجاح ✨';
  } catch (err) {
    status.textContent = 'تعذّر إضافة الصورة: ' + (err.message || err);
  }
});

$('photoModalClose').addEventListener('click', () => $('photoModal').classList.add('hidden'));
$('photoModal').addEventListener('click', (e) => {
  if (e.target === $('photoModal')) $('photoModal').classList.add('hidden');
});

// ---------- admin: hidden reveal + login ----------
function showAdminModal() {
  $('adminError').classList.add('hidden');
  $('adminModal').classList.remove('hidden');
  $('adminPassword').value = '';
  $('adminPassword').focus();
}

let tapCount = 0;
let tapTimer = null;
const titleEl = $('appTitle');
titleEl.addEventListener('click', () => {
  tapCount += 1;
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => { tapCount = 0; }, 3000);
  if (tapCount >= 5) {
    tapCount = 0;
    revealAdmin();
  }
});
// Long-press (2s) also reveals
let pressTimer = null;
titleEl.addEventListener('pointerdown', () => {
  pressTimer = setTimeout(() => revealAdmin(), 2000);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
  titleEl.addEventListener(ev, () => clearTimeout(pressTimer)));

function revealAdmin() {
  localStorage.removeItem('alaa_world_admin_hidden');
  if (isAdmin) {
    openAdminPanel();
  } else {
    showAdminModal();
  }
}

function applyAdminUI() {
  const show = isAdmin && !isAdminDeviceHidden();
  $('adminStrip').classList.toggle('hidden', !show);
  $('addPoemRow').style.display = isAdmin ? 'flex' : 'none';
  if (!isAdmin) $('adminPoemForm').classList.add('hidden');
  $('adminMessageEdit').classList.toggle('hidden', !isAdmin);
  $('adminEmailShown').textContent = isAdmin ? ADMIN_EMAIL : '';
  $('vipSection').classList.toggle('hidden', !isAdmin);
  renderPoems();
}

$('adminModalClose').addEventListener('click', () => $('adminModal').classList.add('hidden'));
$('adminLoginBtn').addEventListener('click', async () => {
  const email = $('adminEmail').value.trim();
  const password = $('adminPassword').value;
  const err = $('adminError');
  err.classList.add('hidden');
  if (email.toLowerCase() !== ADMIN_EMAIL) {
    err.textContent = 'الدخول ده للأدمن بس بالإيميل المحدد.';
    err.classList.remove('hidden');
    return;
  }
  if (!password) {
    err.textContent = 'اكتب كلمة السر.';
    err.classList.remove('hidden');
    return;
  }
  const btn = $('adminLoginBtn');
  btn.disabled = true;
  btn.textContent = 'جاري الدخول…';
  try {
    await signInWithEmailAndPassword(auth, email, password);
    localStorage.setItem('alaa_world_admin', '1');
    localStorage.removeItem('alaa_world_admin_hidden');
    $('adminModal').classList.add('hidden');
    openAdminPanel();
  } catch (e) {
    const code = e.code || '';
    err.textContent =
      code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found'
        ? 'الإيميل أو كلمة السر غلط، أو لسه ما اتعملش حساب أدمن بالإيميل ده في Firebase. راجع README لخطوات إنشاء الحساب.'
        : 'تعذّر الدخول: ' + (e.message || e);
    err.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'دخول';
  }
});

function openAdminPanel() {
  $('panelModal').classList.remove('hidden');
  if (isAdmin) {
    $('vipSection').classList.remove('hidden');
    loadVipVisits();
    loadMessageReads();
  }
}
$('adminBtn').addEventListener('click', openAdminPanel);
$('panelClose').addEventListener('click', () => $('panelModal').classList.add('hidden'));
$('panelGoPoems').addEventListener('click', () => {
  $('panelModal').classList.add('hidden');
  showView('poems');
  $('addPoemBtn').click();
});
$('panelGoMessages').addEventListener('click', () => {
  $('panelModal').classList.add('hidden');
  showView('messages');
  $('adminMessageEdit').classList.remove('hidden');
  $('todayMessageInput').focus();
});
$('panelGoPhotos').addEventListener('click', () => {
  $('panelModal').classList.add('hidden');
  showView('photos');
});
$('vipRefreshBtn').addEventListener('click', loadVipVisits);
$('readsRefreshBtn').addEventListener('click', loadMessageReads);

async function doLogout() {
  try { await signOut(auth); } catch { /* ignore */ }
  localStorage.removeItem('alaa_world_admin');
  localStorage.removeItem('alaa_world_admin_hidden');
  $('panelModal').classList.add('hidden');
}
$('logoutBtn').addEventListener('click', doLogout);
$('panelLogout').addEventListener('click', doLogout);
$('hideAdminBtn').addEventListener('click', () => {
  localStorage.setItem('alaa_world_admin_hidden', '1');
  $('panelModal').classList.add('hidden');
  applyAdminUI();
  alert('تم إخفاء زر الإدارة من الجهاز ده. لإظهاره تاني، اضغط على عنوان «Cinderella» فوق 5 مرات بسرعة.');
});

onAuthStateChanged(auth, (user) => {
  isAdmin = !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;
  if (isAdmin) localStorage.setItem('alaa_world_admin', '1');
  applyAdminUI();
});

// ---------- VIP visits (admin only) ----------
async function loadVipVisits() {
  const total = $('vipTotal');
  const list = $('vipList');
  if (!total || !list) return;
  total.textContent = 'جاري تحميل الزيارات…';
  list.innerHTML = '';
  try {
    const snap = await getDocs(query(collection(db, 'visits'), orderBy('at', 'desc'), limit(50)));
    const visits = [];
    snap.forEach((d) => {
      const v = d.data();
      if (v.at && v.at.toDate) visits.push(v);
    });
    total.textContent = `عدد الزيارات: ${visits.length}`;
    if (!visits.length) {
      list.innerHTML = '<p class="muted">لا توجد بيانات بعد أو لا توجد صلاحية للعرض.</p>';
      return;
    }
    const fmt = new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo',
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
    visits.forEach((v) => {
      const div = document.createElement('div');
      div.className = 'vip-item';
      div.textContent = fmt.format(v.at.toDate());
      list.appendChild(div);
    });
  } catch {
    total.textContent = '';
    list.innerHTML = '<p class="muted">لا توجد بيانات بعد أو لا توجد صلاحية للعرض.</p>';
  }
}

// Admin-only: list of message reads (same pattern as VIP visits).
async function loadMessageReads() {
  const total = $('readsTotal');
  const list = $('readsList');
  if (!total || !list) return;
  total.textContent = 'جاري تحميل القراءات…';
  list.innerHTML = '';
  try {
    const snap = await getDocs(query(collection(db, 'message_reads'), orderBy('at', 'desc'), limit(50)));
    const reads = [];
    snap.forEach((d) => {
      const r = d.data();
      if (r.at && r.at.toDate) reads.push(r);
    });
    total.textContent = `عدد القراءات: ${reads.length}`;
    if (!reads.length) {
      list.innerHTML = '<p class="muted">لا توجد بيانات بعد أو لا توجد صلاحية للعرض.</p>';
      return;
    }
    const fmt = new Intl.DateTimeFormat('ar-EG', {
      timeZone: 'Africa/Cairo',
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
    reads.forEach((r) => {
      const div = document.createElement('div');
      div.className = 'vip-item';
      const dayLabel = r.day ? `رسالة اليوم ${r.day}` : 'رسالة اليوم';
      div.textContent = `${dayLabel} — ${fmt.format(r.at.toDate())}`;
      list.appendChild(div);
    });
  } catch {
    total.textContent = '';
    list.innerHTML = '<p class="muted">لا توجد بيانات بعد أو لا توجد صلاحية للعرض.</p>';
  }
}

// Log this visit (fails silently if Firestore rules block the write).
function logVisit() {
  try {
    addDoc(collection(db, 'visits'), {
      at: serverTimestamp(),
      ua: (navigator.userAgent || '').slice(0, 120),
    }).catch(() => {});
  } catch { /* silent */ }
}

// ---------- what's new alerts ----------
const LAST_SEEN_KEY = 'cinderella_last_seen';
const KIND_VIEW = { poem: 'poems', photo: 'photos', message: 'messages' };
let pendingUpdate = null; // { ms, kind, label }

async function markContentUpdated(kind, label) {
  try {
    await setDoc(doc(db, 'meta', 'updates'), {
      updatedAt: serverTimestamp(), kind, label,
    });
  } catch { /* silent — rules may block */ }
}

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
