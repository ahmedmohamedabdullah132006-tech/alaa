import './styles.css';
import { db, auth, storage, ADMIN_EMAIL } from './firebase.js';
import { DAILY_MESSAGES, todayMessage } from './messages.js';
import {
  collection, doc, setDoc, addDoc, updateDoc, deleteDoc,
  onSnapshot, serverTimestamp,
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
  $('dayNumber').textContent = `اليوم ${dayNumber} من ${total}`;
  $('todayMessage').textContent = finalText;
  $('messageSource').textContent = remote
    ? 'رسالة محدَّثة من Firebase — بتوصل فورًا من غير تحميل جديد'
    : 'رسالة اليوم من الرسائل الـ 100 المحفوظة في التطبيق';
  const input = $('todayMessageInput');
  if (input && document.activeElement !== input) input.value = finalText;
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
    list.innerHTML = '<div class="empty">لسه مفيش أشعار…<br/>أول قصيدة هيكتبها أحمد هتظهر هنا.</div>';
    return;
  }
  list.innerHTML = '';
  poemsCache.forEach((p) => {
    const div = document.createElement('div');
    div.className = 'card poem';
    div.style.padding = '16px';
    div.style.marginTop = '12px';
    const title = document.createElement('h3');
    title.textContent = p.title || 'قصيدة';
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
  if (!confirm('تحذف القصيدة دي؟')) return;
  try { await deleteDoc(doc(db, 'poems', id)); }
  catch (e) { alert('تعذّر الحذف: ' + (e.message || e)); }
}

$('addPoemBtn').addEventListener('click', () => {
  editingPoemId = null;
  $('poemTitle').value = '';
  $('poemText').value = '';
  $('savePoemBtn').textContent = 'حفظ القصيدة';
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
  if (!text) { alert('اكتب نص القصيدة الأول.'); return; }
  const btn = $('savePoemBtn');
  btn.disabled = true;
  try {
    if (editingPoemId) {
      await updateDoc(doc(db, 'poems', editingPoemId), { title, text, updatedAt: serverTimestamp() });
    } else {
      await addDoc(collection(db, 'poems'), { title, text, createdAt: serverTimestamp(), createdBy: ADMIN_EMAIL });
    }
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
  alert('تم إخفاء زر الإدارة من الجهاز ده. لإظهاره تاني، اضغط على عنوان «Alaa World» فوق 5 مرات بسرعة.');
});

onAuthStateChanged(auth, (user) => {
  isAdmin = !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL;
  if (isAdmin) localStorage.setItem('alaa_world_admin', '1');
  applyAdminUI();
});

// ---------- boot ----------
renderToday();
listenDailyMessages();
listenPoems();
listenPhotos();

// PWA service worker (best-effort, only when served over http)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
