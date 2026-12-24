/* Beengo Study — админ-панель статей */
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const CATS = { admission: 'Поступление', programs: 'Программы', docs: 'Документы', life: 'Жизнь в Китае', grants: 'Стипендии' };
const CATS_EN = { admission: 'Admission', programs: 'Programs', docs: 'Documents', life: 'Life in China', grants: 'Scholarships' };
const CAT_COLORS = { admission: ['#e6f0ff', '#1a5fd1'], programs: ['#ffe9d6', '#b5400e'], docs: ['#fff4c7', '#8a6200'], life: ['#ffe2dc', '#b8261c'], grants: ['#e3e8f6', '#1f3a7a'] };
let ME = null;

// ---------- запросы к серверу
async function api(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Beengo': '1' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { showLogin(); throw new Error('Нужно войти заново'); }
  if (!r.ok) throw new Error(j.error || ('Ошибка ' + r.status));
  return j;
}
function toast(t, kind) {
  const d = document.createElement('div'); d.className = 'toast ' + (kind || ''); d.textContent = t;
  $('#toasts').appendChild(d); setTimeout(() => d.remove(), kind === 'err' ? 6000 : 3000);
}
function escH(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }); }
function busy(btn, on) { if (btn) btn.classList.toggle('busy', on); }

// окно ввода
function ask(title, text, value, placeholder) {
  return new Promise(res => {
    const d = $('#dlg'); $('#dlgTitle').textContent = title; $('#dlgText').textContent = text || '';
    const inp = $('#dlgInput'); inp.hidden = value === null; inp.value = value || ''; inp.placeholder = placeholder || '';
    d.returnValue = ''; d.showModal(); if (!inp.hidden) setTimeout(() => inp.focus(), 30);
    d.addEventListener('close', () => res(d.returnValue === 'ok' ? (inp.hidden ? true : inp.value.trim()) : null), { once: true });
  });
}

function askChoice(title, text, okLabel, noLabel) {
  return new Promise(res => {
    const d = $('#dlg'), ok = $('#dlgOk'), no = $('#dlgNo'), o1 = ok.textContent, o2 = no.textContent;
    $('#dlgTitle').textContent = title; $('#dlgText').textContent = text || ''; $('#dlgInput').hidden = true;
    ok.textContent = okLabel; no.textContent = noLabel;
    d.returnValue = ''; d.showModal();
    d.addEventListener('close', () => { ok.textContent = o1; no.textContent = o2; res(d.returnValue); }, { once: true });
  });
}

// ---------- безопасный HTML (вставка из буфера и ответы ИИ)
const OK_TAGS = { P: 'p', H1: 'h2', H2: 'h2', H3: 'h3', H4: 'h3', UL: 'ul', OL: 'ol', LI: 'li', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u', BLOCKQUOTE: 'blockquote', BR: 'br', A: 'a', IMG: 'img', DIV: 'p' };
function cleanHtml(html) {
  const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
  const walk = (node, out) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 3) { out.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = OK_TAGS[n.tagName];
      if (/^(SCRIPT|STYLE|IFRAME|OBJECT|SVG|TEMPLATE)$/.test(n.tagName)) continue;
      if (!tag) { walk(n, out); continue; }
      const el = document.createElement(tag);
      if (tag === 'a') { const h = n.getAttribute('href') || ''; if (/^(https?:|mailto:|tel:|\/|#)/i.test(h)) el.setAttribute('href', h); }
      if (tag === 'img') { const s = n.getAttribute('src') || ''; if (/^(https?:|\/)/i.test(s)) { el.setAttribute('src', s); el.setAttribute('alt', n.getAttribute('alt') || ''); } else continue; }
      walk(n, el); out.appendChild(el);
    }
  };
  const box = document.createElement('div'); walk(doc.body, box);
  // текст и «строчные» элементы верхнего уровня собираем в абзацы
  const BLOCK = /^(P|H2|H3|UL|OL|BLOCKQUOTE)$/;
  let para = null;
  for (const n of [...box.childNodes]) {
    if (n.nodeType === 1 && BLOCK.test(n.tagName)) { para = null; continue; }
    if (n.nodeType === 1 && n.tagName === 'BR') { para = null; n.remove(); continue; }
    if (n.nodeType === 3 && !n.nodeValue.trim()) { if (!para) n.remove(); else para.appendChild(n); continue; }
    if (n.nodeType === 1 && n.tagName === 'IMG') { const p = document.createElement('p'); box.insertBefore(p, n); p.appendChild(n); para = null; continue; }
    if (!para) { para = document.createElement('p'); box.insertBefore(para, n); }
    para.appendChild(n);
  }
  box.querySelectorAll('p').forEach(p => { if (!p.textContent.trim() && !p.querySelector('img')) p.remove(); });
  // текст без абзацев (например, из блокнота) — превращаем строки в абзацы
  if (!box.querySelector('p,h2,h3,ul,ol,blockquote') && box.textContent.includes('\n')) {
    return box.textContent.split(/\n{1,}/).map(s => s.trim()).filter(Boolean).map(s => '<p>' + escH(s) + '</p>').join('');
  }
  return box.innerHTML;
}
function textFromMarkdownish(t) {
  // если ИИ ответил обычным текстом — оформляем в абзацы и заголовки
  return t.split(/\n{2,}/).map(b => b.trim()).filter(Boolean).map(b => {
    const h = b.match(/^#{1,3}\s+(.*)$/); if (h) return '<h2>' + escH(h[1]) + '</h2>';
    if (/^[-•*]\s/m.test(b)) return '<ul>' + b.split('\n').map(l => '<li>' + escH(l.replace(/^[-•*]\s*/, '')) + '</li>').join('') + '</ul>';
    return '<p>' + escH(b).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>') + '</p>';
  }).join('');
}

// ---------- картинки: уменьшаем и сжимаем перед загрузкой
function toWebp(src, maxW) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxW / img.naturalWidth), w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
      let d = c.toDataURL('image/webp', 0.86); if (!d.startsWith('data:image/webp')) d = c.toDataURL('image/jpeg', 0.88);
      res(d);
    };
    img.onerror = () => rej(new Error('Не удалось открыть картинку'));
    img.src = src;
  });
}
function readFile(f) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); }); }
async function uploadImage(src, maxW) { const data = await toWebp(src, maxW); return (await api('POST', '/api/upload', { data })).url; }

// ---------- вход
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; }
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; $('#loginErr').hidden = true;
  try { await api('POST', '/api/login', { user: f.user.value, pass: f.pass.value }); f.pass.value = ''; await boot(); }
  catch (er) { $('#loginErr').textContent = er.message; $('#loginErr').hidden = false; }
});
$('#logout').onclick = async () => { await api('POST', '/api/logout').catch(() => {}); showLogin(); };

async function boot() {
  try { ME = await api('GET', '/api/me'); } catch { return showLogin(); }
  $('#login').hidden = true; $('#app').hidden = false;
  $('#userName').textContent = ME.user; $('#ava').textContent = (ME.user[0] || 'A').toUpperCase();
  aiInit(); route(); crmWarn(ME.crm); setBadge(ME.newLeads);
}

// ---------- маршруты
let listCache = [];
async function route() {
  if (!$('#app').hidden && leaveGuard()) return;
  const h = location.hash;
  const m = h.match(/^#\/edit\/([a-z0-9-]+)/);
  if (h === '#/site') return showSite();
  if (h === '#/leads') return showLeads();
  if (h === '#/new') return openEditor(null);
  if (m) return openEditor(m[1]);
  showList();
}
let lastHash = location.hash;
addEventListener('hashchange', () => {
  if (editorDirty && lastHash.match(/^#\/(new|edit)/) && !location.hash.startsWith(lastHash) && !confirm('Есть несохранённые изменения. Уйти без сохранения?')) { history.replaceState(null, '', lastHash); return; }
  if (lastHash === '#/site' && location.hash !== '#/site' && pickDirty()) {
    if (!confirm('Изменение текста не подтверждено. Уйти без сохранения?')) { history.replaceState(null, '', lastHash); return; }
    discardPick();
  }
  lastHash = location.hash; editorDirty = false; route();
});
function leaveGuard() { return false; }
addEventListener('beforeunload', e => { if (editorDirty || pickDirty()) { e.preventDefault(); e.returnValue = ''; } });
function hideViews() { ['#viewList', '#viewEdit', '#viewSite', '#viewLeads'].forEach(v => { $(v).hidden = true; }); $('#app').classList.remove('site-mode', 'leads-mode'); }
function setNav(n) { $$('.side-nav a[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === n)); }

// ---------- список статей
let statusF = 'all';
async function showList() {
  hideViews(); $('#viewList').hidden = false; setNav('list'); document.title = 'Статьи — админ-панель';
  try { listCache = (await api('GET', '/api/articles')).articles; } catch (e) { toast(e.message, 'err'); }
  renderList();
}
function renderList() {
  const q = $('#listSearch').value.trim().toLowerCase();
  const rows = listCache.filter(a => (statusF === 'all' || a.status === statusF) && (!q || (a.title || '').toLowerCase().includes(q)));
  $('#list').innerHTML = rows.length ? rows.map(a => {
    const th = a.cover ? `<img class="th" src="${escH(a.cover)}" alt="">` : `<div class="th cv-${a.cat}">${escH(CATS[a.cat] || '')}</div>`;
    return `<div class="li" data-id="${a.id}">${th}
      <div class="tt">${escH(a.title || 'Без заголовка')}<small>${a.en ? 'RU + EN' : 'только RU'}${a.featured ? ' · на главной' : ''}</small></div>
      <div class="ct">${escH(CATS[a.cat] || '')}</div>
      <div><span class="chip ${a.status === 'published' ? 'st-pub' : 'st-draft'}">${a.status === 'published' ? 'Опубликована' : 'Черновик'}</span></div>
      <div class="dt">${fmtDate(a.status === 'published' ? a.date : a.updated)}</div>
      <div class="acts">${a.status === 'published' ? `<a href="/article.html#${a.id}" target="_blank" rel="noopener" title="Открыть на сайте"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg></a>` : ''}
        <button type="button" data-del="${a.id}" title="Удалить"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button></div></div>`;
  }).join('') : `<div class="empty">${listCache.length ? 'Ничего не найдено' : 'Статей пока нет — создайте первую'}</div>`;
}
$('#list').addEventListener('click', async e => {
  const del = e.target.closest('[data-del]');
  if (del) { e.stopPropagation(); return deleteArticle(del.dataset.del); }
  if (e.target.closest('a')) return;
  const li = e.target.closest('.li'); if (li) location.hash = '#/edit/' + li.dataset.id;
});
$('#statusFilter').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; statusF = b.dataset.s; $$('#statusFilter button').forEach(x => x.classList.toggle('on', x === b)); renderList(); });
$('#listSearch').addEventListener('input', renderList);
async function deleteArticle(id) {
  const a = listCache.find(x => x.id === id) || cur;
  if (!(await ask('Удалить статью?', `«${(a && (a.title || (a.ru && a.ru.title))) || id}» исчезнет с сайта. Это нельзя отменить.`, null))) return;
  try { await api('DELETE', '/api/articles/' + id); toast('Статья удалена', 'ok'); editorDirty = false; if (location.hash !== '#/') location.hash = '#/'; else showList(); }
  catch (e) { toast(e.message, 'err'); }
}

// ---------- редактор
let cur = null, lang = 'ru', editorDirty = false;
const blank = () => ({ id: '', cat: 'admission', status: 'draft', featured: false, cover: '', date: '', ru: { title: '', lead: '', html: '' }, en: { title: '', lead: '', html: '' } });
$('#cats').innerHTML = Object.entries(CATS).map(([k, v]) => `<button type="button" data-c="${k}">${v}</button>`).join('');

async function openEditor(id) {
  hideViews(); $('#viewEdit').hidden = false; setNav('list');
  if (id) {
    try { cur = (await api('GET', '/api/articles/' + id)).article; } catch (e) { toast(e.message, 'err'); location.hash = '#/'; return; }
    cur.en = cur.en || { title: '', lead: '', html: '' };
  } else cur = blank();
  lang = 'ru'; editorDirty = false; fillEditor(); markSaved(id ? 'Сохранено' : '');
  scrollTo(0, 0);
}
function fillEditor() {
  $$('#langTabs button').forEach(b => b.classList.toggle('on', b.dataset.l === lang));
  $('#enMark').textContent = cur.en && cur.en.title ? '✓' : '';
  $$('#cats button').forEach(b => b.classList.toggle('on', b.dataset.c === cur.cat));
  const L = cur[lang];
  $('#fTitle').value = L.title; $('#fLead').value = L.lead; $('#rte').innerHTML = L.html;
  $('#fTitle').placeholder = lang === 'en' ? 'e.g. How to choose a study program in China' : 'Например: Как выбрать программу обучения в Китае';
  $('#fLead').placeholder = lang === 'en' ? '1–2 sentences: what the article is about' : '1–2 предложения: о чём статья и чем она поможет';
  $('#fFeatured').checked = !!cur.featured;
  $('#fTelegram').checked = false; fillTg();
  setCover(cur.cover);
  const pub = cur.status === 'published';
  $('#edTitle').textContent = cur.id ? (cur.ru.title || 'Без заголовка') : 'Новая статья';
  $('#crumbCur').textContent = cur.id ? 'Редактирование' : 'Новая статья';
  $('#edStatus').textContent = pub ? 'Опубликована' : 'Черновик'; $('#edStatus').className = 'chip ' + (pub ? 'st-pub' : 'st-draft');
  $('#statusLine').innerHTML = pub ? `<b>Опубликована</b> ${fmtDate(cur.date)} — видна всем на сайте` : '<b>Черновик</b> — видите только вы';
  $('#btnDraft').hidden = pub; $('#btnUnpub').hidden = !pub; $('#btnDelete').hidden = !cur.id;
  $('#btnPublish').lastChild.textContent = pub ? 'Сохранить изменения' : 'Опубликовать';
  document.title = (cur.id ? cur.ru.title || 'Статья' : 'Новая статья') + ' — админ-панель';
  leadCount(); words(); renderCard();
}
function fillTg() {
  const tgOk = ME && ME.telegram; $('#fTelegram').disabled = !tgOk; $('#tgRow').classList.toggle('off', !tgOk);
  $('#tgHint').textContent = !tgOk ? (ME.tgError || 'Не подключено: нужен бот и канал в настройках сервера')
    : (cur.telegram ? `Уже отправлено ${fmtDate(cur.telegram.sentAt)} — отметьте, чтобы отправить ещё раз` : `Отправить пост со ссылкой в «${ME.tgTitle || 'канал'}» при публикации`);
}
function collect() {
  const L = cur[lang];
  L.title = $('#fTitle').value.trim(); L.lead = $('#fLead').value.trim(); L.html = cleanHtml($('#rte').innerHTML);
  cur.featured = $('#fFeatured').checked;
}
function dirty() { editorDirty = true; markSaved('Есть несохранённые изменения', true); }
function markSaved(t, isDirty) { const s = $('#edSaved'); s.textContent = t; s.classList.toggle('dirty', !!isDirty); }
function leadCount() { $('#leadCount').textContent = $('#fLead').value.length + '/200'; }
function words() { const n = ($('#rte').innerText || '').trim().split(/\s+/).filter(Boolean).length; $('#words').textContent = n ? `${n} слов · ~${Math.max(2, Math.round(n / 160))} мин чтения` : ''; }
function renderCard() {
  const L = cur[lang].title || cur[lang].lead ? cur[lang] : cur.ru;
  const title = $('#fTitle').value.trim() || L.title, lead = $('#fLead').value.trim() || L.lead;
  const [bg, fg] = CAT_COLORS[cur.cat];
  const cover = cur.cover ? `<div class="pc-cover img"><img src="${escH(cur.cover)}" alt=""></div>` : `<div class="pc-cover cv-${cur.cat}">${escH(title) || '<span class="ph">Заголовок статьи</span>'}</div>`;
  $('#pcard').innerHTML = `${cover}<span class="pc-cat" style="background:${bg};color:${fg}">${(lang === 'en' ? CATS_EN : CATS)[cur.cat]}</span>
    <h4>${escH(title) || '<span class="ph">Заголовок статьи</span>'}</h4><p>${escH(lead) || '<span class="ph">Короткое описание появится здесь</span>'}</p>
    <span class="pc-more">${lang === 'en' ? 'Read article' : 'Читать статью'}</span>`;
}
$('#langTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.dataset.l === lang) return; collect(); lang = b.dataset.l; fillEditor(); });
$('#cats').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; cur.cat = b.dataset.c; $$('#cats button').forEach(x => x.classList.toggle('on', x === b)); renderCard(); dirty(); });
$('#fTitle').addEventListener('input', () => { renderCard(); dirty(); });
$('#fLead').addEventListener('input', () => { leadCount(); renderCard(); dirty(); });
$('#fFeatured').addEventListener('change', dirty);
$('#rte').addEventListener('input', () => { words(); dirty(); });

// обложка
function setCover(url) {
  cur.cover = url || ''; $('#coverImg').hidden = !url; $('#coverEmpty').hidden = !!url; $('#coverDel').hidden = !url;
  if (url) $('#coverImg').src = url; renderCard();
}
$('#coverFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  $('#coverBox').classList.add('busy');
  try { setCover(await uploadImage(await readFile(f), 1600)); dirty(); toast('Обложка загружена', 'ok'); } catch (er) { toast(er.message, 'err'); }
  $('#coverBox').classList.remove('busy');
});
$('#coverDel').onclick = () => { setCover(''); dirty(); };
$('#coverAi').onclick = async () => {
  if (!ME.aiImage) return toast('Генерация обложек не подключена: нужен ключ Gemini или OpenAI в настройках сервера', 'err');
  const topic = await ask('Обложка с помощью ИИ', 'Опишите, что должно быть на картинке. Текст на обложке ИИ не пишет.', $('#fTitle').value || cur.ru.title, 'Например: студенты в кампусе китайского университета');
  if (!topic) return;
  const btn = $('#coverAi'); busy(btn, true); $('#coverBox').classList.add('busy');
  try { const j = await api('POST', '/api/ai/image', { prompt: topic }); setCover(await uploadImage(j.image, 1600)); dirty(); toast('Обложка готова', 'ok'); }
  catch (er) { toast(er.message, 'err'); }
  busy(btn, false); $('#coverBox').classList.remove('busy');
};

// текстовый редактор
const rte = $('#rte');
document.execCommand('defaultParagraphSeparator', false, 'p');
$('#rteBar').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
$('#rteBar').addEventListener('click', async e => {
  const b = e.target.closest('button[data-cmd]'); if (!b) return;
  rte.focus();
  const cmd = b.dataset.cmd;
  if (cmd === 'quote') document.execCommand('formatBlock', false, 'blockquote');
  else if (cmd === 'link') {
    const sel = getSelection(); const range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const url = await ask('Ссылка', 'Выделите текст в статье и вставьте адрес ссылки.', 'https://', 'https://…');
    if (!url) return; rte.focus(); if (range) { sel.removeAllRanges(); sel.addRange(range); }
    if (range && range.collapsed) document.execCommand('insertHTML', false, `<a href="${escH(url)}">${escH(url)}</a>`);
    else document.execCommand('createLink', false, url);
  } else if (cmd === 'removeFormat') { document.execCommand('removeFormat'); document.execCommand('formatBlock', false, 'p'); }
  else document.execCommand(cmd);
  words(); dirty(); syncBlock();
});
$('#rteBlock').addEventListener('change', e => { rte.focus(); document.execCommand('formatBlock', false, e.target.value); dirty(); });
function syncBlock() {
  const sel = getSelection(); if (!sel.rangeCount) return;
  let n = sel.anchorNode; while (n && n !== rte) { if (n.nodeType === 1 && /^(H2|H3|P)$/.test(n.tagName)) { $('#rteBlock').value = n.tagName.toLowerCase(); return; } n = n.parentNode; }
  $('#rteBlock').value = 'p';
}
document.addEventListener('selectionchange', () => { if (document.activeElement === rte) syncBlock(); });
rte.addEventListener('paste', e => {
  e.preventDefault();
  const html = e.clipboardData.getData('text/html'), text = e.clipboardData.getData('text/plain');
  const clean = html ? cleanHtml(html) : text.split(/\n{2,}|\r\n\r\n/).map(s => s.trim()).filter(Boolean).map(s => '<p>' + escH(s).replace(/\n/g, '<br>') + '</p>').join('');
  document.execCommand('insertHTML', false, clean); words(); dirty();
});
$('#rteImg').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const url = await uploadImage(await readFile(f), 1400); rte.focus(); document.execCommand('insertHTML', false, `<p><img src="${url}" alt=""></p>`); dirty(); }
  catch (er) { toast(er.message, 'err'); }
});

// сохранение и публикация
async function save(quiet) {
  collect();
  const body = { cat: cur.cat, featured: cur.featured, cover: cur.cover, ru: cur.ru, en: cur.en };
  if (!cur.ru.title && !cur.en.title) throw new Error('Добавьте заголовок (на русском)');
  const j = cur.id ? await api('PUT', '/api/articles/' + cur.id, body) : await api('POST', '/api/articles', body);
  const wasNew = !cur.id; cur = j.article; cur.en = cur.en || { title: '', lead: '', html: '' };
  editorDirty = false;
  if (wasNew) { lastHash = '#/edit/' + cur.id; history.replaceState(null, '', lastHash); }
  markSaved('Сохранено в ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
  if (!quiet) toast('Черновик сохранён', 'ok');
  return cur;
}
$('#btnDraft').onclick = async () => { const b = $('#btnDraft'); busy(b, true); try { await save(); fillEditor(); } catch (e) { toast(e.message, 'err'); } busy(b, false); };
$('#btnPublish').onclick = async () => {
  const b = $('#btnPublish'); busy(b, true);
  try {
    const wasPub = cur.status === 'published';
    await save(true);
    if (!wasPub) cur = (await api('POST', `/api/articles/${cur.id}/publish`)).article;
    toast(wasPub ? 'Изменения опубликованы' : 'Статья опубликована на сайте', 'ok');
    if ($('#fTelegram').checked) {
      try { await api('POST', `/api/articles/${cur.id}/telegram`); toast('Пост отправлен в Telegram', 'ok'); cur = (await api('GET', '/api/articles/' + cur.id)).article; }
      catch (e) { toast(e.message, 'err'); }
    }
    cur.en = cur.en || { title: '', lead: '', html: '' }; fillEditor(); markSaved('Опубликовано');
  } catch (e) { toast(e.message, 'err'); }
  busy(b, false);
};
$('#btnUnpub').onclick = async () => {
  if (!(await ask('Снять с публикации?', 'Статья исчезнет с сайта и станет черновиком. Её можно будет опубликовать снова.', null))) return;
  try { await save(true); cur = (await api('POST', `/api/articles/${cur.id}/unpublish`)).article; cur.en = cur.en || { title: '', lead: '', html: '' }; fillEditor(); toast('Статья снята с публикации', 'ok'); }
  catch (e) { toast(e.message, 'err'); }
};
$('#btnDelete').onclick = () => deleteArticle(cur.id);
$('#btnPreview').onclick = () => {
  collect();
  const L = lang;
  try { localStorage.setItem('beengo-preview', JSON.stringify({ id: cur.id || 'preview', cat: cur.cat, cover: cur.cover, ru: cur.ru, en: cur.en, t: Date.now() })); }
  catch { return toast('Браузер не дал сохранить предпросмотр', 'err'); }
  window.open(`/article.html?preview=1&lang=${L}`, '_blank');
};
addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !$('#viewEdit').hidden) { e.preventDefault(); (cur.status === 'published' ? $('#btnPublish') : $('#btnDraft')).click(); }
});

// ---------- ИИ-помощник (Gemini или ChatGPT — какой ключ указан на сервере)
let chat = [];
let STATUS = null;
function aiInit() {
  $('#ai').classList.toggle('off', !ME.ai);
  $('#aiName').textContent = ME.ai ? ME.aiName : 'ИИ-помощник';
  $('#ai').classList.toggle('gemini', ME.aiName === 'Gemini');
  chat = []; $('#aiMsgs').innerHTML = '';
  if (!ME.ai) addMsg('sys', 'Помощник не подключён. Чтобы он заработал, добавьте ключ Gemini (GEMINI_API_KEY) или OpenAI (OPENAI_API_KEY) в файл настроек на сервере и перезапустите админку.');
  else addMsg('bot', 'Привет! Я помогу подготовить статью: напишу черновик по теме, улучшу текст, придумаю заголовок или переведу на английский. Выберите действие ниже или напишите свою просьбу.');
  checkStatus();
}
// проверка подключений: ChatGPT и Telegram
async function checkStatus(manual) {
  const el = $('#aiStatus'); el.className = 'ai-status'; el.textContent = 'Проверяем подключение…';
  try { STATUS = await api('GET', '/api/status'); } catch (e) { el.className = 'ai-status bad'; el.textContent = e.message; return; }
  const a = STATUS.ai;
  if (!a.on) { el.className = 'ai-status bad'; el.textContent = 'Не подключён'; }
  else if (a.ok) { el.className = 'ai-status ok'; el.textContent = 'Подключён · ' + a.model; }
  else { el.className = 'ai-status bad'; el.textContent = 'Ошибка подключения'; addMsg('err', a.error); }
  $('#ai').classList.toggle('off', !a.on || a.ok === false);
  if (a.on && a.ok && manual) toast(a.name + ' работает', 'ok');
  const t = STATUS.telegram;
  if (t.on && t.ok === false) { ME.telegram = false; ME.tgError = t.error; if (!$('#viewEdit').hidden && cur) fillTg(); if (manual) toast(t.error, 'err'); }
  if (t.on && t.ok) { ME.telegram = true; ME.tgError = ''; ME.tgTitle = t.title; if (!$('#viewEdit').hidden && cur) fillTg(); if (manual) toast('Telegram: бот может публиковать в «' + t.title + '»', 'ok'); }
}
function addMsg(kind, text, opts = {}) {
  const d = document.createElement('div'); d.className = 'msg ' + kind;
  if (opts.html) { d.innerHTML = `<div class="msg-html">${opts.html}</div>`; } else d.textContent = text;
  if (opts.actions) {
    const a = document.createElement('div'); a.className = 'acts';
    opts.actions.forEach(([label, fn]) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = fn; a.appendChild(b); });
    d.appendChild(a);
  }
  $('#aiMsgs').appendChild(d); $('#aiMsgs').scrollTop = 1e9; return d;
}
function articleCtx() { if ($('#viewEdit').hidden || !cur) return null; collect(); return { title: cur[lang].title, lead: cur[lang].lead, html: cur[lang].html }; }
function parseJson(t) { const m = t.match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } }
async function aiSend(prompt, kind, shown) {
  if (!ME.ai) return;
  if (!cur && kind !== 'chat') { toast('Откройте статью в редакторе', 'err'); return; }
  addMsg('user', shown || prompt);
  chat.push({ role: 'user', content: prompt });
  const wait = addMsg('bot typing', 'Печатает…');
  try {
    const j = await api('POST', '/api/ai/chat', { messages: chat, article: articleCtx(), lang, json: kind === 'meta' || kind === 'translate' });
    wait.remove(); const reply = j.reply || ''; chat.push({ role: 'assistant', content: reply });
    showReply(reply, kind);
  } catch (e) { wait.remove(); addMsg('err', e.message); chat.pop(); }
}
function showReply(reply, kind) {
  if (kind === 'meta') {
    const o = parseJson(reply);
    if (o && (o.title || o.lead)) return addMsg('bot', '', { html: `<p><b>${escH(o.title || '')}</b></p><p>${escH(o.lead || '')}</p>`, actions: [['Применить', () => { if (o.title) $('#fTitle').value = o.title; if (o.lead) $('#fLead').value = o.lead.slice(0, 400); leadCount(); renderCard(); dirty(); toast('Заголовок и описание обновлены', 'ok'); }]] });
  }
  if (kind === 'translate') {
    const o = parseJson(reply);
    if (o && (o.title || o.html)) return addMsg('bot', '', {
      html: `<p><b>${escH(o.title || '')}</b></p><p>${escH(o.lead || '')}</p>${cleanHtml(o.html || '')}`,
      actions: [['Заполнить английскую версию', () => { collect(); cur.en = { title: o.title || '', lead: (o.lead || '').slice(0, 400), html: cleanHtml(o.html || '') }; lang = 'en'; fillEditor(); dirty(); toast('Английская версия заполнена — проверьте и сохраните', 'ok'); }]],
    });
  }
  const isHtml = /<(p|h2|h3|ul|ol)\b/i.test(reply);
  const html = isHtml ? cleanHtml(reply.replace(/^```(html)?|```$/gim, '')) : textFromMarkdownish(reply);
  // кнопки вставки — для любого текста статьи (абзацы, разделы, списки); короткие реплики в диалоге без них
  const long = /<(h2|h3|ul|ol)\b/i.test(html) || (/<p\b/i.test(html) && (kind !== 'chat' || reply.length > 160));
  addMsg('bot', '', {
    html, actions: long ? [
      ['Вставить в редактор', () => { $('#rte').focus(); document.execCommand('insertHTML', false, html); words(); dirty(); toast('Текст добавлен', 'ok'); }],
      ['Заменить весь текст', async () => { if ($('#rte').innerText.trim() && !(await ask('Заменить текст статьи?', 'Текущий текст будет заменён ответом помощника. Отменить можно кнопкой «Отменить» в редакторе.', null))) return; $('#rte').innerHTML = html; words(); dirty(); toast('Текст заменён', 'ok'); }],
    ] : null,
  });
}
const L_NAME = () => lang === 'en' ? 'на английском' : 'на русском';
$('#aiQuick').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if ($('#viewEdit').hidden) return toast('Сначала откройте или создайте статью', 'err');
  const q = b.dataset.q;
  if (q === 'draft') {
    const topic = await ask('Статья по теме', 'О чём написать? Помощник подготовит черновик с разделами — его можно будет поправить.', $('#fTitle').value, 'Например: как получить грант CSC');
    if (!topic) return;
    return aiSend(`Напиши статью ${L_NAME()} для блога на тему: «${topic}». 4–6 разделов с заголовками <h2>, короткие абзацы, где уместно — списки. Объём 500–800 слов. Ответ — только HTML.`, 'html', 'Написать статью: ' + topic);
  }
  if (q === 'improve') return aiSend(`Улучши текст статьи ${L_NAME()}: исправь ошибки, сделай понятнее и живее, сохрани структуру и факты. Ответ — только HTML всей статьи.`, 'html', 'Улучшить текст статьи');
  if (q === 'short') return aiSend(`Сократи текст статьи ${L_NAME()} примерно на треть без потери смысла, сохрани разделы. Ответ — только HTML всей статьи.`, 'html', 'Сделать текст короче');
  if (q === 'meta') return aiSend(`Предложи для этой статьи ${L_NAME()} цепкий заголовок (до 70 символов) и короткое описание для карточки (до 160 символов). Ответь только JSON: {"title":"…","lead":"…"}`, 'meta', 'Придумать заголовок и описание');
  if (q === 'translate') {
    collect(); const R = cur.ru;
    if (!R.title && !R.html) return toast('Сначала заполните русскую версию', 'err');
    return aiSend(`Переведи статью на английский язык естественно, как для англоязычного читателя. Сохрани HTML-разметку текста.
Заголовок: ${R.title}
Описание: ${R.lead}
Текст (HTML): ${R.html}
Ответь только JSON: {"title":"…","lead":"…","html":"…"}`, 'translate', 'Перевести статью на английский');
  }
});
$('#aiForm').addEventListener('submit', e => { e.preventDefault(); const t = $('#aiInput').value.trim(); if (!t) return; $('#aiInput').value = ''; aiSend(t, 'chat'); });
$('#aiInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#aiForm').requestSubmit(); } });
$('#aiClear').onclick = () => aiInit();
$('#aiCheck').onclick = () => checkStatus(true);

boot();

// ---------- редактор сайта: тексты главной страницы, даты и контакты
const SECTIONS = { hero: 'Первый экран', header: 'Шапка и меню', why: 'Почему Китай', programs: 'Направления обучения', pains: 'Сами или с Beengo', docs: 'Документы', finance: 'Форматы финансирования', about: 'О компании', geo: 'География', stories: 'Истории студентов', unis: 'Университеты', process: '5 шагов к зачислению', articles: 'Статьи на главной', checklist: 'Чек-лист', faq: 'Вопросы и ответы', lead: 'Заявка', footer: 'Подвал', modal: 'Окно заявки' };
let SITE = null, pick = null, siteLang = 'ru', siteMode = 'edit', siteDev = 1440, siteY = 0, restoreY = null, pendingFind = null;
const nrm = s => String(s || '').replace(/\s+/g, ' ').trim();
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const short = (s, n = 60) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// для истории: показываем изменившийся кусок длинного текста с небольшим контекстом
function diffShort(a, b, n = 70) {
  a = String(a || ''); b = String(b || '');
  if (a.length <= n && b.length <= n) return [a, b];
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const cut = s => { const st = Math.max(0, i - 25), en = Math.min(s.length, s.length - j + 25); return (st > 0 ? '…' : '') + short(s.slice(st, en), n) + (en < s.length ? '…' : ''); };
  return [cut(a), cut(b)];
}
const sframe = () => $('#siteFrame');
const toFrame = msg => { const w = sframe().contentWindow; if (w) w.postMessage(Object.assign({ beengo: 1 }, msg), location.origin); };
const savedVal = (L, k) => (SITE && own(SITE[L], k) ? SITE[L][k] : k);
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const fmtDay = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : v; };
const fmtTime = iso => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const setShown = (n, v) => v ? (n === 'deadline' ? fmtDay(v) : v) : (n === 'deadline' ? '31 марта (как было)' : n === 'telegram' ? 'по номеру телефона (как было)' : (SITE.defaults[n] || '') + ' (как было)');

async function showSite() {
  hideViews(); $('#viewSite').hidden = false; $('#app').classList.add('site-mode'); setNav('site');
  document.title = 'Редактор сайта — админ-панель';
  try { SITE = await api('GET', '/api/site'); } catch (e) { toast(e.message, 'err'); return; }
  fillSettings(); renderChanges();
  if (!sframe().getAttribute('src')) loadFrame();
  fitFrame();
}
function loadFrame() {
  $('#frameLoad').hidden = false;
  sframe().src = `/index.html?edit=1&lang=${siteLang}&t=${Date.now()}`;
}
function reloadFrame() { restoreY = siteY; loadFrame(); }
// сайт показываем в настоящей ширине (компьютер 1440, планшет 820, телефон 390) и уменьшаем под окно
function fitFrame() {
  if ($('#viewSite').hidden) return;
  const wrap = $('#frameWrap'), f = sframe(), W = wrap.clientWidth, H = wrap.clientHeight;
  if (!W || !H) return;
  const k = Math.min(1, W / siteDev);
  f.style.width = siteDev + 'px'; f.style.height = Math.round(H / k) + 'px';
  f.style.transform = k < 1 ? `scale(${k})` : ''; f.style.left = Math.max(0, Math.round((W - siteDev * k) / 2)) + 'px';
}
new ResizeObserver(fitFrame).observe($('#frameWrap'));
const segOn = (id, attr, v) => $$(`#${id} button`).forEach(b => b.classList.toggle('on', b.dataset[attr] === String(v)));
$('#siteLang').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b || b.dataset.l === siteLang) return;
  if (!(await settlePick())) return;
  toFrame({ type: 'lang', lang: b.dataset.l });
});
$('#siteMode').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; siteMode = b.dataset.m; segOn('siteMode', 'm', siteMode); toFrame({ type: 'mode', mode: siteMode }); });
$('#siteDev').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; siteDev = +b.dataset.w; segOn('siteDev', 'w', siteDev); fitFrame(); });
$('#siteReload').onclick = async () => { if (await settlePick()) reloadFrame(); };
function openTab(t) {
  segOn('siteTabs', 't', t);
  $('#tabText').hidden = t !== 'text'; $('#tabSettings').hidden = t !== 'settings'; $('#tabChanges').hidden = t !== 'changes';
}
$('#siteTabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) openTab(b.dataset.t); });

// сообщения от страницы сайта в рамке
addEventListener('message', e => {
  if (e.origin !== location.origin || !e.data || !e.data.beengo || e.source !== sframe().contentWindow) return;
  const m = e.data;
  if (m.type === 'ready') {
    $('#frameLoad').hidden = true; siteLang = m.lang; segOn('siteLang', 'l', siteLang);
    toFrame({ type: 'mode', mode: siteMode });
    if (restoreY) toFrame({ type: 'scroll', y: restoreY });
    if (pick && pickDirty()) preview(true);
    if (pick && pick.lang === siteLang) toFrame({ type: 'find', key: pick.key, quiet: true });
  }
  if (m.type === 'loaded' && restoreY !== null) { toFrame({ type: 'scroll', y: restoreY }); restoreY = null; }
  if (m.type === 'scrolled') siteY = m.y;
  if (m.type === 'lang') {
    siteLang = m.lang; segOn('siteLang', 'l', siteLang);
    if (pendingFind) { toFrame({ type: 'find', key: pendingFind }); pendingFind = null; }
    else if (pick && pick.lang === siteLang) toFrame({ type: 'find', key: pick.key, quiet: true });
    if (nrm($('#siteFind').value).length >= 2) search();
  }
  if (m.type === 'select') onPick(m);
  if (m.type === 'setting') {
    if (m.name === 'articles') return toast('Статьи на главной меняются в разделе «Статьи» (галочка «На главной»)');
    const n = m.name === 'instagram' ? (siteLang === 'en' ? 'instagramEn' : 'instagramRu') : m.name;
    openTab('settings');
    const box = $(`.set[data-name="${n}"]`); if (box) { box.scrollIntoView({ block: 'nearest' }); $('.input', box).focus(); }
  }
  if (m.type === 'results') renderFind(m);
  if (m.type === 'nav') toast('В редакторе открыта только главная страница. Статьи меняются в разделе «Статьи».');
  if (m.type === 'notFound') toast('Этот текст сейчас не найден на странице. Возможно, он на другом языке — переключите RU/EN.', 'err');
  if (m.type === 'hiddenText') toast('Этот текст сейчас скрыт (во вкладке или меню). Его всё равно можно изменить справа.');
});

// ---------- выбранный текст
// открыт ли в панели этот текст (сам или его пара на другом языке)
const pickHas = (L, k) => !!pick && ((pick.lang === L && pick.key === k) || (!!pick.pair && pick.pair.lang === L && pick.pair.key === k));
function refreshPick(L, k) { if (pickHas(L, k)) { fillPick(); syncFrame(pickItems()); } }
function pickDirty() {
  if (!pick) return false;
  if (nrm($('#pickVal').value) !== savedVal(pick.lang, pick.key)) return true;
  return !!pick.pair && nrm($('#pairVal').value) !== savedVal(pick.pair.lang, pick.pair.key);
}
// есть неподтверждённая правка — спросить, что с ней делать. false — остаться
async function settlePick() {
  if (!pickDirty()) return true;
  const r = await askChoice('Изменения не подтверждены', `Сохранить новый текст вместо «${short(pick.key)}»?`, 'Подтвердить', 'Не сохранять');
  if (r === 'ok') return savePick();
  if (r === 'cancel') { discardPick(); return true; }
  return false;
}
async function onPick(m) {
  if (pick && pick.lang === m.lang && pick.key === m.key) { openTab('text'); return; }
  if (!(await settlePick())) { if (pick && pick.lang === siteLang) toFrame({ type: 'find', key: pick.key, quiet: true }); return; }
  pick = { lang: m.lang, key: m.key, section: m.section, pair: m.pair, counter: m.counter, count: m.count || 1 };
  fillPick(); openTab('text');
}
function fillPick() {
  $('#pickEmpty').hidden = true; $('#pick').hidden = false; $('#findRes').hidden = true;
  $('#pickLang').textContent = pick.lang === 'en' ? 'EN' : 'RU';
  $('#pickSec').textContent = SECTIONS[pick.section] || '';
  $('#pickOrig').textContent = pick.key;
  $('#pickVal').value = savedVal(pick.lang, pick.key);
  $('#pickCounter').hidden = !pick.counter;
  $('#pickMulti').hidden = !(pick.count > 1);
  $('#pickMulti').textContent = `Такой же текст есть на странице ещё ${pick.count - 1 === 1 ? 'в 1 месте' : 'в ' + (pick.count - 1) + ' местах'} (например, в меню) — он изменится везде.`;
  const pr = pick.pair;
  $('#pairBox').hidden = !pr;
  if (pr) {
    $('#pairLbl').textContent = pr.lang === 'en' ? 'В английской версии' : 'В русской версии';
    $('#pairVal').value = savedVal(pr.lang, pr.key);
    $('#pairOrig').textContent = 'Изначально: ' + pr.key;
  }
  updPick();
  setTimeout(() => {
    const t = $('#pickVal'); t.focus({ preventScroll: true }); t.setSelectionRange(t.value.length, t.value.length);
    if (innerWidth <= 1100) $('#pick').scrollIntoView({ block: 'nearest', behavior: 'smooth' });   // панель под сайтом — показываем её
  }, 30);
}
function updPick() {
  if (!pick) return;
  const v = nrm($('#pickVal').value), d = pickDirty();
  const changed = own(SITE[pick.lang], pick.key) || (!!pick.pair && own(SITE[pick.pair.lang], pick.pair.key));
  const empty = !v || (!!pick.pair && !nrm($('#pairVal').value));
  $('#pickSave').disabled = !d || empty; $('#pickCancel').disabled = !d;
  $('#pickChanged').hidden = !changed; $('#pickReset').hidden = !changed;
  const long = v.length > pick.key.length * 1.5 + 20;
  $('#pickCount').textContent = long ? `${v.length} симв. — заметно длиннее исходного (${pick.key.length}), проверьте вид на телефоне` : `${v.length} симв.`;
  $('#pickCount').style.color = long ? '#a46a00' : '';
  $('#pickErr').hidden = !(d && empty);
  $('#pickErr').textContent = 'Текст не может быть пустым. Чтобы вернуть исходный, нажмите «Вернуть исходный текст».';
  $('#pickState').textContent = d ? 'Изменение видно только вам, пока вы его не подтвердите' : (changed ? 'Сохранено, уже на сайте' : 'Как на сайте изначально');
}
let pvT = 0;
function pickItems() {
  const items = [{ lang: pick.lang, key: pick.key, value: $('#pickVal').value }];
  if (pick.pair) items.push({ lang: pick.pair.lang, key: pick.pair.key, value: $('#pairVal').value });
  return items;
}
function preview(now) {
  clearTimeout(pvT);
  const go = () => { if (pick) toFrame({ type: 'preview', items: pickItems() }); };
  if (now) go(); else pvT = setTimeout(go, 120);
}
const syncFrame = items => toFrame({ type: 'preview', items: items.map(i => ({ lang: i.lang, key: i.key, value: savedVal(i.lang, i.key) })) });
['#pickVal', '#pairVal'].forEach(id => {
  $(id).addEventListener('input', () => { updPick(); preview(); });
  $(id).addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('#pickSave').disabled) { e.preventDefault(); savePick(); } });
});
async function savePick() {
  if (!pick) return true;
  const items = pickItems(), btn = $('#pickSave');
  busy(btn, true);
  try {
    SITE = await api('POST', '/api/site/text', { items });
    syncFrame(items); updPick(); renderChanges();
    toast('Сохранено — изменение уже на сайте', 'ok');
    return true;
  } catch (e) { toast(e.message, 'err'); return false; }
  finally { busy(btn, false); }
}
function discardPick() {
  if (!pick) return;
  $('#pickVal').value = savedVal(pick.lang, pick.key);
  if (pick.pair) $('#pairVal').value = savedVal(pick.pair.lang, pick.pair.key);
  syncFrame(pickItems()); updPick();
}
$('#pickSave').onclick = () => savePick();
$('#pickCancel').onclick = () => discardPick();
$('#pickReset').onclick = async () => {
  const r = await askChoice('Вернуть исходный текст?', `На сайте снова будет «${short(pick.key, 120)}»${pick.pair ? ' (и исходный перевод)' : ''}. Это можно отменить в «Все правки».`, 'Вернуть', 'Отмена');
  if (r !== 'ok') return;
  const items = pickItems().map(i => ({ lang: i.lang, key: i.key, value: '' }));
  try { SITE = await api('POST', '/api/site/text', { items }); syncFrame(items); fillPick(); renderChanges(); toast('Исходный текст возвращён', 'ok'); }
  catch (e) { toast(e.message, 'err'); }
};
$('#pickClose').onclick = async () => {
  if (!(await settlePick())) return;
  pick = null; $('#pick').hidden = true; $('#pickEmpty').hidden = false; toFrame({ type: 'clearSel' });
};

// поиск текста на странице
let sfT = 0;
function search() { const q = nrm($('#siteFind').value); if (q.length < 2) { $('#findRes').hidden = true; return; } toFrame({ type: 'search', q }); }
$('#siteFind').addEventListener('input', () => { clearTimeout(sfT); sfT = setTimeout(search, 200); });
$('#siteFind').addEventListener('keydown', e => { if (e.key === 'Escape') { $('#siteFind').value = ''; $('#findRes').hidden = true; } });
function renderFind(m) {
  if (nrm(m.q) !== nrm($('#siteFind').value)) return;
  const box = $('#findRes'); box.hidden = false;
  box.innerHTML = m.items.length ? m.items.map(it => `<button type="button" data-key="${escH(it.key)}">${escH(short(it.value, 110))}<small>${escH(SECTIONS[it.section] || '')}${it.hidden ? ' · скрыт во вкладке или меню' : ''}${it.value !== it.key ? ' · изменён' : ''}</small></button>`).join('')
    : `<div class="none">На странице (${siteLang === 'en' ? 'EN' : 'RU'}) такого текста нет</div>`;
}
$('#findRes').addEventListener('click', e => { const b = e.target.closest('button[data-key]'); if (b) toFrame({ type: 'find', key: b.dataset.key }); });

// ---------- даты и контакты: у каждого поля своё подтверждение
function fillSettings(only) {
  $$('.set').forEach(box => {
    if (only && box !== only) return;
    const n = box.dataset.name, inp = $('.input', box);
    inp.value = SITE.settings[n] || (n === 'deadline' || n === 'telegram' ? '' : SITE.defaults[n]);
    if (n === 'telegram') inp.placeholder = 'Сейчас: https://t.me/+' + (SITE.settings.phone || SITE.defaults.phone).replace(/\D/g, '');
    box.dataset.saved = inp.value; updSet(box);
  });
}
function updSet(box) { const ch = $('.input', box).value.trim() !== box.dataset.saved; box.classList.toggle('changed', ch); $('.btn', box).hidden = !ch; }
async function saveSetting(box) {
  const n = box.dataset.name, btn = $('.btn', box);
  busy(btn, true);
  try {
    SITE = await api('POST', '/api/site/settings', { name: n, value: $('.input', box).value.trim() });
    fillSettings(box); if (n === 'phone') fillSettings($('.set[data-name="telegram"]')); renderChanges();
    if (['deadline', 'phone', 'instagramRu', 'instagramEn', 'telegram'].includes(n)) reloadFrame();
    toast(SITE.names[n] + ': сохранено — уже на сайте', 'ok');
  } catch (e) { toast(e.message, 'err'); }
  finally { busy(btn, false); }
}
$('#tabSettings').addEventListener('input', e => { const box = e.target.closest('.set'); if (box) updSet(box); });
$('#tabSettings').addEventListener('click', e => { const b = e.target.closest('.set .btn'); if (b) saveSetting(b.closest('.set')); });
$('#tabSettings').addEventListener('keydown', e => { const box = e.target.closest('.set'); if (box && e.key === 'Enter' && !$('.btn', box).hidden) { e.preventDefault(); saveSetting(box); } });

// ---------- все правки и история
function renderChanges() {
  if (!SITE) return;
  const q = nrm($('#chSearch').value).toLowerCase(), rows = [];
  for (const n of Object.keys(SITE.settings)) rows.push({ set: n, k: SITE.names[n] || n, from: setShown(n, ''), v: setShown(n, SITE.settings[n]) });
  for (const L of ['ru', 'en']) for (const k of Object.keys(SITE[L])) rows.push({ L, k, from: k, v: SITE[L][k] });
  $('#chCount').textContent = rows.length || '';
  const list = rows.filter(r => !q || (r.k + ' ' + r.v).toLowerCase().includes(q));
  $('#chList').innerHTML = list.length ? list.map(r => r.set
    ? `<div class="ch"><div class="ch-top"><span class="chip st-pub">Контакты</span><span>${escH(r.k)}</span><span class="acts"><button class="link" type="button" data-open-set="${r.set}">Открыть</button></span></div><s>${escH(r.from)}</s><b>${escH(r.v)}</b></div>`
    : `<div class="ch"><div class="ch-top"><span class="chip">${r.L.toUpperCase()}</span><span class="acts"><button class="link" type="button" data-show="${r.L}" data-key="${escH(r.k)}">Показать</button><button class="link danger" type="button" data-orig="${r.L}" data-key="${escH(r.k)}">Вернуть исходный</button></span></div><s>${escH(r.from)}</s><b>${escH(r.v)}</b></div>`).join('')
    : `<div class="ch-empty">${rows.length ? 'Ничего не найдено' : 'Правок пока нет — на сайте всё как было изначально.'}</div>`;
  const undone = new Set(SITE.history.filter(h => h.undo).map(h => h.undo));
  const canUndo = h => !undone.has(h.id) && (h.kind === 'text' ? (own(SITE[h.lang], h.key) ? SITE[h.lang][h.key] : null) === h.to : (SITE.settings[h.name] || '') === h.to);
  $('#histList').innerHTML = SITE.history.length ? SITE.history.slice(0, 120).map(h => {
    const what = h.kind === 'text'
      ? (([a, c]) => `Текст ${h.lang.toUpperCase()}: <i>«${escH(a)}»</i> → «${escH(c)}»${h.to === null ? ' <i>(исходный)</i>' : ''}`)(diffShort(h.from === null ? h.key : h.from, h.to === null ? h.key : h.to))
      : `${escH(SITE.names[h.name] || h.name)}: <i>${escH(setShown(h.name, h.from))}</i> → ${escH(setShown(h.name, h.to))}`;
    return `<div class="hi${undone.has(h.id) ? ' undone' : ''}"><time>${fmtTime(h.at)}${h.undo ? ' · отмена' : ''}${undone.has(h.id) ? ' · отменено' : ''}</time><div class="what">${what}</div>${canUndo(h) ? `<button class="link" type="button" data-revert="${h.id}">Отменить</button>` : ''}</div>`;
  }).join('') : '<div class="ch-empty">Здесь появится каждое подтверждённое изменение.</div>';
}
$('#chSearch').addEventListener('input', renderChanges);
$('#tabChanges').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.openSet) { openTab('settings'); const box = $(`.set[data-name="${b.dataset.openSet}"]`); box.scrollIntoView({ block: 'nearest' }); $('.input', box).focus(); return; }
  if (b.dataset.show) {
    if (!(await settlePick())) return;
    if (b.dataset.show !== siteLang) { pendingFind = b.dataset.key; toFrame({ type: 'lang', lang: b.dataset.show }); }
    else toFrame({ type: 'find', key: b.dataset.key });
    return;
  }
  if (b.dataset.orig) {
    const items = [{ lang: b.dataset.orig, key: b.dataset.key, value: '' }];
    try { SITE = await api('POST', '/api/site/text', { items }); syncFrame(items); renderChanges(); refreshPick(items[0].lang, items[0].key); toast('Исходный текст возвращён', 'ok'); }
    catch (er) { toast(er.message, 'err'); }
    return;
  }
  if (b.dataset.revert) {
    const h = SITE.history.find(x => x.id === b.dataset.revert);
    try {
      SITE = await api('POST', '/api/site/revert', { id: b.dataset.revert });
      renderChanges();
      if (h && h.kind === 'setting') { fillSettings(); reloadFrame(); }
      if (h && h.kind === 'text') { syncFrame([{ lang: h.lang, key: h.key }]); refreshPick(h.lang, h.key); }
      toast('Правка отменена', 'ok');
    } catch (er) { toast(er.message, 'err'); }
  }
});

// ---------- заявки с сайта уходят в CRM; здесь только предупреждение, если они не доходят
function crmWarn(c) {
  const w = $('#crmWarn'); if (!c) return;
  let t = '';
  if (!c.on) t = c.waiting ? `<b>CRM не подключена.</b> С сайта пришло заявок: ${c.waiting}. Они сохранены на сервере и уйдут в CRM, как только в настройках сервера появится адрес CRM (CRM_URL).` : '';
  else if (c.waiting) t = `<b>${c.waiting} ${c.waiting === 1 ? 'заявка не дошла' : 'заявки не дошли'} до CRM.</b> ${escH(c.last && c.last.error || '')}. Заявки сохранены на сервере и отправляются повторно каждые 5 минут.`;
  if (t && c.waiting) t += ' <a class="link" href="#/leads">Открыть лиды</a>';
  w.innerHTML = t; w.hidden = !t;
}
setInterval(async () => { if (!ME || $('#app').hidden) return; try { ME = await api('GET', '/api/me'); crmWarn(ME.crm); setBadge(ME.newLeads); } catch {} }, 120000);

// ---------- лиды: заявки с сайта, хранятся здесь и одновременно уходят в CRM
let LEADS = null, leadF = 'all', openId = null;
let leadV = (() => { try { return localStorage.getItem('beengo-leads-view') === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } })();
const ST = { new: 'Новый', work: 'В работе', done: 'Обработан' };
const ST_HINT = { new: 'Ещё не связались', work: 'Общаемся, ведём', done: 'Всё сделано' };
const FORM_SHORT = { lead: 'Заявка', quiz: 'Разбор шансов', checklist: 'Чек-лист' };
const QZ = { education: 'Образование', budget: 'Бюджет', languages: 'Языки' };
// иллюстрации сайта: у каждой формы своя
const ILL = { quiz: '/assets/opt/st1.webp', lead: '/assets/opt/st3.webp', checklist: '/assets/opt/st4.webp' };
const ILL_STAT = { all: '/assets/opt/st3.webp', new: '/assets/opt/st1.webp', work: '/assets/opt/st2.webp', done: '/assets/opt/trophy.webp' };
const I = {
  wa: '<svg viewBox="0 0 24 24"><path d="M20.5 11.6a8.5 8.5 0 0 1-12.6 7.5L3.5 20.5l1.4-4.3A8.5 8.5 0 1 1 20.5 11.6z"/><path d="M9 8.6c.2-.4.4-.4.7-.4h.5c.2 0 .4 0 .5.4l.7 1.6c.1.2 0 .4-.1.6l-.5.6c-.1.1-.2.3 0 .5.6 1 1.4 1.8 2.4 2.4.2.1.4.1.5 0l.6-.6c.2-.2.4-.2.6-.1l1.6.7c.3.1.4.3.4.5v.5c0 .3 0 .5-.4.7-.5.3-1.4.6-2.3.3-1.9-.6-4.4-3-5-5-.2-.9 0-1.8.3-2.3z"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><path d="M5 4h3l2 5-2.5 1.5a11 11 0 0 0 6 6L15 14l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>',
  tg: '<svg viewBox="0 0 24 24"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z"/><path d="M9 13l8-6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  arrow: '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
};
const ill = (l, cls) => `<span class="ld-ill ${cls || ''}"><img src="${ILL[l.form] || ILL.lead}" alt="" loading="lazy" decoding="async"></span>`;
function ago(iso) {
  const d = new Date(iso), now = new Date(), m = Math.round((now - d) / 60000);
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (m < 1) return 'только что';
  if (m < 60) return m + ' мин назад';
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dd = Math.round((day(now) - day(d)) / 864e5);
  if (dd === 0) return 'сегодня, ' + hm;
  if (dd === 1) return 'вчера, ' + hm;
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + ', ' + hm;
}
const contactOf = l => l.phone || (l.telegram ? '@' + l.telegram : '—');
const status = s => `<span class="ld-st s-${s}">${ST[s] || s}</span>`;
function crmOf(l) {
  if (!LEADS.crm.on) return { k: 'wait', t: 'Ждёт отправки в CRM', d: 'Адрес CRM ещё не указан в настройках сервера' };
  if (l.crm && l.crm.sent) return { k: 'ok', t: 'Передан в CRM', d: fmtTime(l.crm.at) };
  return { k: 'bad', t: 'Не дошёл до CRM', d: ((l.crm && l.crm.error) || 'CRM не ответила') + '. Повторяем каждые 5 минут.' };
}
const crmText = l => { const c = crmOf(l); return `<span class="ld-crm ${c.k}" title="${escH(c.d)}">${c.k === 'ok' ? 'В CRM' : c.t}</span>`; };
function interestOf(l) {
  const out = [];
  if (l.program) out.push(l.program);
  for (const k of ['education', 'budget', 'languages']) if (l.quiz && l.quiz[k]) out.push(l.quiz[k]);
  if (l.checklist_channel) out.push('чек-лист в ' + (l.checklist_channel === 'telegram' ? 'Телеграм' : 'WhatsApp'));
  return out;
}
const sourceOf = l => (l.utm && l.utm.utm_source) ? [l.utm.utm_source, l.utm.utm_medium].filter(Boolean).join(' · ') : '';
function links(l) {
  const d = escH(l.phone_digits || ''), o = [];
  if (l.phone && l.checklist_channel !== 'telegram') o.push(['wa', `https://wa.me/${d}`, 'WhatsApp', I.wa]);
  if (l.telegram) o.push(['tg', `https://t.me/${escH(l.telegram)}`, 'Телеграм', I.tg]);
  if (!l.telegram && l.phone && l.checklist_channel === 'telegram') o.push(['tg', `https://t.me/+${d}`, 'Телеграм', I.tg]);
  if (l.phone) o.push(['call', `tel:+${d}`, 'Позвонить', I.phone]);
  return o;
}
const quick = l => links(l).map(([k, h, t, ic]) => `<a class="ld-q ${k}" href="${h}"${k === 'call' ? '' : ' target="_blank" rel="noopener"'} title="${t}">${ic}</a>`).join('');

function setBadge(n) { const b = $('#leadBadge'); b.textContent = n > 99 ? '99+' : String(n || ''); b.hidden = !n; }
async function showLeads() {
  hideViews(); $('#viewLeads').hidden = false; $('#app').classList.add('leads-mode'); setNav('leads');
  document.title = 'Лиды — админ-панель';
  await loadLeads();
}
async function loadLeads(quiet) {
  try { LEADS = await api('GET', '/api/leads'); }
  catch (e) { if (!quiet) toast(e.message, 'err'); return; }
  setBadge(LEADS.counts.new); crmWarn(LEADS.crm);
  const typing = document.activeElement && document.activeElement.closest('#ldDrawer textarea');
  if (!$('#viewLeads').hidden) renderLeads();
  if (openId && !typing) renderDrawer();
}
setInterval(() => { if (ME && !$('#app').hidden) loadLeads(true); }, 60000);

function filtered() {
  const q = nrm($('#leadSearch').value).toLowerCase(), qd = q.replace(/\D/g, '');
  return LEADS.items.filter(l => (leadF === 'all' || l.status === leadF) && (!q
    || [l.name, l.telegram, l.message, l.note, l.program].join(' ').toLowerCase().includes(q) || (qd.length >= 3 && String(l.phone_digits || '').includes(qd))));
}
function renderLeads() {
  if (!LEADS) return;
  const c = LEADS.counts;
  $('#ldStats').innerHTML = [['all', 'Все лиды', c.all], ['new', 'Новые', c.new], ['work', 'В работе', c.work], ['done', 'Обработаны', c.done]]
    .map(([k, t, n]) => `<button type="button" class="ld-stat s-${k}${leadF === k ? ' on' : ''}" data-f="${k}"><span class="ld-stat-t"><small>${t}</small><b>${n || 0}</b></span><img src="${ILL_STAT[k]}" alt="" loading="lazy" decoding="async"></button>`).join('');
  $('#leadsCsv').href = '/api/leads.csv' + (leadF === 'all' ? '' : '?status=' + leadF);
  $('#leadsNote').textContent = LEADS.crm.on ? 'Заявки со всех форм сайта. Каждая сохраняется здесь и сразу уходит в CRM.' : 'Заявки со всех форм сайта. В CRM они уйдут, когда на сервере будет указан её адрес.';
  segOn('leadView', 'v', leadV);
  const box = $('#leads'); box.className = 'ld-wrap ' + leadV;
  const list = filtered();
  if (!list.length) {
    box.innerHTML = `<div class="ld-empty"><img src="/assets/opt/st4.webp" alt=""><b>${LEADS.items.length ? 'Ничего не найдено' : 'Лидов пока нет'}</b><p>${LEADS.items.length ? 'Попробуйте другой фильтр или запрос.' : 'Как только кто-то оставит заявку на сайте, она появится здесь.'}</p></div>`;
    return;
  }
  if (leadV === 'grid') {
    box.innerHTML = list.map(l => {
      const it = interestOf(l), src = sourceOf(l);
      return `<article class="ld-card" data-id="${escH(l.id)}" tabindex="0" role="button" aria-label="Открыть лид ${escH(l.name || '')}">
        <header>${ill(l)}<div class="ld-who"><b>${escH(l.name || 'Без имени')}</b><small>${escH(FORM_SHORT[l.form] || '')} · ${ago(l.created_at)}</small></div>${status(l.status)}</header>
        <div class="ld-contact">${escH(contactOf(l))}</div>
        ${it.length ? `<p class="ld-int">${escH(it.join(' · '))}</p>` : ''}
        ${l.message ? `<p class="ld-msg">«${escH(l.message)}»</p>` : ''}
        ${l.note ? `<p class="ld-note">${escH(l.note)}</p>` : ''}
        <footer>${crmText(l)}${src ? `<span class="ld-src">${escH(src)}</span>` : ''}<span class="ld-quick">${quick(l)}</span></footer>
      </article>`;
    }).join('');
  } else {
    box.innerHTML = `<div class="ld-row ld-th"><span>Лид</span><span>Контакт</span><span>Интерес</span><span>Статус</span><span>CRM</span><span></span></div>` + list.map(l => {
      const it = interestOf(l);
      return `<div class="ld-row" data-id="${escH(l.id)}" tabindex="0" role="button">
        <span class="ld-cell-who">${ill(l, 'sm')}<span class="ld-who"><b>${escH(l.name || 'Без имени')}</b><small>${escH(FORM_SHORT[l.form] || '')} · ${ago(l.created_at)}</small></span></span>
        <span class="ld-cell-contact">${escH(contactOf(l))}<span class="ld-quick">${quick(l)}</span></span>
        <span class="ld-cell-int">${it.length ? escH(it.slice(0, 2).join(' · ')) : '<i>—</i>'}</span>
        <span>${status(l.status)}</span>
        <span>${crmText(l)}</span>
        <span class="ld-go">${I.arrow}</span>
      </div>`;
    }).join('');
  }
}
$('#ldStats').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; leadF = b.dataset.f; renderLeads(); });
$('#leadView').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return; leadV = b.dataset.v; try { localStorage.setItem('beengo-leads-view', leadV); } catch {} renderLeads(); });
$('#leadSearch').addEventListener('input', () => renderLeads());
$('#leads').addEventListener('click', e => { if (e.target.closest('a')) return; const c = e.target.closest('[data-id]'); if (c) openLead(c.dataset.id); });
$('#leads').addEventListener('keydown', e => { if (e.key !== 'Enter' && e.key !== ' ') return; const c = e.target.closest('[data-id]'); if (c && !e.target.closest('a')) { e.preventDefault(); openLead(c.dataset.id); } });

// ---------- лид в большом окне
function openLead(id) {
  openId = id; renderDrawer();
  const d = $('#ldDrawer'); d.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => d.classList.add('on')));
  document.documentElement.classList.add('ld-lock');
}
function closeLead() {
  const d = $('#ldDrawer'); d.classList.remove('on'); openId = null;
  document.documentElement.classList.remove('ld-lock');
  setTimeout(() => { if (!openId) d.hidden = true; }, 260);
}
function renderDrawer() {
  const l = LEADS && LEADS.items.find(x => x.id === openId); if (!l) return closeLead();
  const c = crmOf(l), list = filtered(), i = list.findIndex(x => x.id === l.id);
  const rows = [];
  if (l.program) rows.push(['Программа', l.program]);
  for (const k of ['education', 'budget', 'languages']) if (l.quiz && l.quiz[k]) rows.push([QZ[k], l.quiz[k]]);
  if (l.checklist_channel) rows.push(['Чек-лист прислать в', l.checklist_channel === 'telegram' ? 'Телеграм' : 'WhatsApp']);
  rows.push(['Форма на сайте', l.form_title || FORM_SHORT[l.form] || '']);
  rows.push(['Версия сайта', l.site_lang === 'en' ? 'Английская' : 'Русская']);
  const UTM = { utm_source: 'Источник', utm_medium: 'Канал', utm_campaign: 'Кампания', utm_content: 'Объявление', utm_term: 'Ключевое слово' };
  const src = [];
  if (l.utm) for (const k in UTM) if (l.utm[k]) src.push([UTM[k], l.utm[k]]);
  if (l.referrer) { let h = l.referrer; try { h = new URL(l.referrer).host; } catch {} src.push(['Пришёл с сайта', h]); }
  const acts = links(l).map(([k, h, t, ic]) => `<a class="ld-act ${k}" href="${h}"${k === 'call' ? '' : ' target="_blank" rel="noopener"'}>${ic}<span>${t}</span></a>`).join('');
  $('#ldPanel').innerHTML = `
    <header class="ldm-top">
      <div class="ldm-id">${ill(l, 'big')}<div><h2>${escH(l.name || 'Без имени')}</h2><p>${escH(FORM_SHORT[l.form] || '')} · ${escH(fmtTime(l.created_at))}</p></div></div>
      <div class="ldm-ctl">
        <button type="button" class="ldm-ic" data-step="-1" title="Предыдущий"${i <= 0 ? ' disabled' : ''}>${I.up}</button>
        <button type="button" class="ldm-ic" data-step="1" title="Следующий"${i < 0 || i >= list.length - 1 ? ' disabled' : ''}>${I.down}</button>
        <button type="button" class="ldm-ic close" data-close title="Закрыть (Esc)">${I.x}</button>
      </div>
    </header>
    <div class="ldm-grid">
      <div class="ldm-main">
        <div class="ldm-contact"><small>Контакт</small><b>${escH(contactOf(l))}</b><div class="ldm-acts">${acts}</div></div>
        <section><h3>Детали</h3><dl>${rows.map(([k, v]) => `<dt>${escH(k)}</dt><dd>${escH(v)}</dd>`).join('')}</dl></section>
        ${l.message ? `<section><h3>Сообщение</h3><blockquote>${escH(l.message)}</blockquote></section>` : ''}
        ${src.length ? `<section><h3>Откуда пришёл</h3><dl>${src.map(([k, v]) => `<dt>${escH(k)}</dt><dd>${escH(v)}</dd>`).join('')}</dl></section>` : ''}
        <section><h3>Заметка менеджера <em id="ldNoteState"></em></h3><textarea id="ldNote" rows="3" placeholder="Например: созвонились, ждёт документы до пятницы">${escH(l.note || '')}</textarea></section>
      </div>
      <aside class="ldm-side">
        <div class="ldm-box">
          <h3>Статус</h3>
          <div class="ldm-status" role="radiogroup" aria-label="Статус">${Object.entries(ST).map(([k, v]) => `<button type="button" role="radio" aria-checked="${l.status === k}" data-st="${k}" class="s-${k}${l.status === k ? ' on' : ''}"><b>${v}</b><small>${ST_HINT[k]}</small></button>`).join('')}</div>
        </div>
        <div class="ldm-box ldm-crm ${c.k}"><h3>CRM</h3><b>${escH(c.t)}</b><small>${escH(c.d)}</small></div>
        <div class="ldm-foot">
          ${l.status === 'done'
            ? `<div class="ldm-done"><img src="/assets/opt/trophy.webp" alt=""><b>Лид обработан</b></div><button type="button" class="btn" data-st="work">Вернуть в работу</button>`
            : `<button type="button" class="btn primary ldm-main-btn" data-st="done">${I.check}Отметить обработанным</button>`}
          <button type="button" class="link ldm-del" data-del>Удалить лид</button>
        </div>
      </aside>
    </div>`;
}
async function setLeadStatus(st) {
  const id = openId;
  try {
    LEADS = await api('POST', '/api/leads/' + id, { status: st });
    setBadge(LEADS.counts.new); renderLeads(); renderDrawer();
    if (st === 'done') toast('Лид обработан', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}
$('#ldDrawer').addEventListener('click', async e => {
  if (e.target.closest('[data-close]')) return closeLead();
  const st = e.target.closest('[data-st]'); if (st) return setLeadStatus(st.dataset.st);
  const step = e.target.closest('[data-step]');
  if (step) { const list = filtered(), i = list.findIndex(x => x.id === openId), n = list[i + +step.dataset.step]; if (n) { openId = n.id; renderDrawer(); } return; }
  if (e.target.closest('[data-del]')) {
    if ((await askChoice('Удалить лид?', 'Он пропадёт из списка. Если он ещё не ушёл в CRM, туда он тоже не уйдёт.', 'Удалить', 'Отмена')) !== 'ok') return;
    try { LEADS = await api('DELETE', '/api/leads/' + openId); setBadge(LEADS.counts.new); closeLead(); renderLeads(); toast('Лид удалён', 'ok'); } catch (er) { toast(er.message, 'err'); }
  }
});
$('#ldDrawer').addEventListener('change', async e => {
  if (!e.target.matches('#ldNote')) return;
  const s = $('#ldNoteState'); s.textContent = 'сохраняем…';
  try { LEADS = await api('POST', '/api/leads/' + openId, { note: e.target.value }); s.textContent = 'сохранено'; renderLeads(); }
  catch (er) { s.textContent = ''; toast(er.message, 'err'); }
});
addEventListener('keydown', e => {
  if (!openId) return;
  if (e.key === 'Escape' && !$('#dlg').open) { e.preventDefault(); closeLead(); }
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.target.closest('textarea,input')) {
    e.preventDefault(); const b = $(`#ldPanel [data-step="${e.key === 'ArrowRight' ? 1 : -1}"]`); if (b && !b.disabled) b.click();
  }
});
