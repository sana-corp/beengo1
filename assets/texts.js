/* Beengo Study — тексты и настройки сайта из админки.
   Данные приходят из /data/site-texts.js (window.BEENGO_TEXTS):
     ru/en: { "исходный текст": "новый текст" } — замены по точному совпадению текста на странице
     settings: дата окончания приёма, телефон, ссылки на соцсети
   Если админка не работает, файл данных не загрузится — сайт покажет исходные тексты.
   В режиме ?edit=1 (страница открыта внутри админки) здесь же работает выбор текста по клику. */
(() => {
  const RAW = window.BEENGO_TEXTS || {};
  const D = { ru: Object.assign({}, RAW.ru), en: Object.assign({}, RAW.en) };
  const S = RAW.settings || {};
  let EDIT = false;
  try { EDIT = /[?&]edit=1/.test(location.search) && window.parent !== window && window.parent.location.origin === location.origin; } catch (e) { EDIT = false; }
  window.BEENGO_EDIT = EDIT;
  window.BEENGO_SETTINGS = S;
  const post = msg => { if (EDIT) window.parent.postMessage(Object.assign({ beengo: 1 }, msg), location.origin); };

  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const BASE = new WeakMap();      // узел -> исходный текст (до замены)
  const LAST = new WeakMap();      // узел -> текст, который мы поставили
  const applied = new Set();       // узлы, где сейчас стоит замена
  let cur = 'ru';

  // ---------- настройки: дата окончания приёма
  const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dl = /^\d{4}-\d{2}-\d{2}$/.test(S.deadline || '') ? new Date(S.deadline + 'T23:59:59') : null;
  if (dl && !isNaN(dl)) {
    const ru = dl.getDate() + ' ' + MONTHS_RU[dl.getMonth()], en = MONTHS_EN[dl.getMonth()] + ' ' + dl.getDate();
    const auto = { ru: { '31 марта': ru, 'до 31 марта': 'до ' + ru, 'Приём на грант 2026/27 закрывается 31 марта': 'Приём на грант 2026/27 закрывается ' + ru },
                   en: { 'March 31': en, 'until March 31': 'until ' + en, 'Grant applications for 2026/27 close on March 31': 'Grant applications for 2026/27 close on ' + en } };
    for (const L of ['ru', 'en']) for (const k in auto[L]) if (!(k in D[L])) D[L][k] = auto[L][k];
    window.BEENGO_DEADLINE = dl;
  }
  // ---------- настройки: телефон
  const OLD_PHONE = '8613073044160', OLD_PHONE_TEXT = '+86 130 7304 4160';
  const phone = /^\d{7,15}$/.test(S.phone || '') ? S.phone : '';
  if (phone && phone !== OLD_PHONE) {
    const txt = S.phoneText || ('+' + phone);
    for (const L of ['ru', 'en']) if (!(OLD_PHONE_TEXT in D[L])) D[L][OLD_PHONE_TEXT] = txt;
  }
  const okUrl = u => /^https:\/\/[^\s"'<>]+$/.test(u || '');
  function applyLinks() {
    const tgSet = okUrl(S.telegram);
    document.querySelectorAll('a[href]').forEach(a => {
      const h = a.getAttribute('href');
      if (tgSet && /^https:\/\/t\.me\/\+/.test(h) && h.includes(OLD_PHONE)) { a.setAttribute('href', S.telegram); return; }
      if (phone && phone !== OLD_PHONE && h.includes(OLD_PHONE) && /^(https:\/\/wa\.me\/|tel:\+|https:\/\/t\.me\/\+)/.test(h)) a.setAttribute('href', h.replace(OLD_PHONE, phone));
    });
    const ig = document.querySelector('.soc a[aria-label="Instagram"]');
    if (ig) {
      if (okUrl(S.instagramRu)) { ig.setAttribute('href', S.instagramRu); if (ig.dataset.ruHref) ig.dataset.ruHref = S.instagramRu; }
      if (okUrl(S.instagramEn)) ig.dataset.enHref = S.instagramEn;
    }
  }

  // ---------- замена текстов
  // статьи на главной приходят из раздела «Статьи», их здесь не трогаем
  const skip = n => { const p = n.parentElement; return !p || !!p.closest('script,style,select,textarea,noscript,[data-noedit],[data-dyn]'); };
  function setVal(n, base, v) {
    const m = base.match(/^(\s*)[\s\S]*?(\s*)$/);
    const nv = m[1] + v + m[2];
    if (n.nodeValue !== nv) n.nodeValue = nv;
    // счётчики (98%, 50+): число берём из нового текста, иначе анимация вернёт старое
    const p = n.parentElement;
    if (p && p.hasAttribute('data-count')) {
      const mm = v.match(/^(\D*?)(\d+)(\D*)$/);
      if (mm) { p.dataset.count = mm[2]; p.dataset.prefix = mm[1]; p.dataset.suffix = mm[3]; }
    }
  }
  function applyNode(n, L) {
    if (n.nodeType !== 3 || skip(n)) return;
    // сайт сам сменил текст узла (перевод, анимация) — считаем новый текст исходным
    if (applied.has(n) && n.nodeValue !== LAST.get(n)) { applied.delete(n); BASE.delete(n); LAST.delete(n); }
    const base = BASE.has(n) ? BASE.get(n) : n.nodeValue;
    const k = norm(base); if (!k) return;
    const v = D[L][k];
    if (v !== undefined && v !== k) { BASE.set(n, base); applied.add(n); setVal(n, base, v); LAST.set(n, n.nodeValue); }
    else if (applied.has(n)) { n.nodeValue = base; applied.delete(n); BASE.delete(n); LAST.delete(n); }
  }
  function applyTo(root, L) {
    L = L || cur;
    if (!root) return;
    if (root.nodeType === 3) return applyNode(root, L);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let n; const list = [];
    while ((n = w.nextNode())) list.push(n);
    list.forEach(x => applyNode(x, L));
  }
  function revert() {
    applied.forEach(n => { if (BASE.has(n) && n.nodeValue === LAST.get(n)) n.nodeValue = BASE.get(n); BASE.delete(n); LAST.delete(n); });
    applied.clear();
  }
  const has = () => EDIT || Object.keys(D.ru).length || Object.keys(D.en).length;
  let mo = null;
  function observe() {
    if (mo || !has()) return;
    mo = new MutationObserver(ms => ms.forEach(m => {
      if (m.type === 'characterData') applyNode(m.target, cur);
      else m.addedNodes.forEach(x => applyTo(x, cur));
    }));
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  // ---------- запуск (вызывается до основного скрипта страницы)
  function init() {
    // ключи заголовков — по исходному тексту, чтобы перевод на английский находил их и после правок
    document.querySelectorAll('.h2').forEach(h => {
      const c = h.cloneNode(true); c.querySelectorAll('br').forEach(b => b.replaceWith(' '));
      h.dataset.baseKey = norm(c.textContent);
    });
    // в редакторе числа не «набегают»: сразу видно итоговое значение, его и правим
    if (EDIT) document.querySelectorAll('[data-count]').forEach(el => { el.removeAttribute('data-count'); el.setAttribute('data-bt-count', ''); });
    applyLinks();
    if (has()) applyTo(document.body, 'ru');
    observe();
    if (EDIT) editMode();
  }
  window.beengoTexts = {
    revert,
    apply: L => { cur = L; applyTo(document.body, L); post({ type: 'lang', lang: L }); },
    applyTo,
    lang: () => cur,
    data: D,
  };

  // ---------- режим редактирования внутри админки
  function editMode() {
    const st = document.createElement('style');
    st.textContent = `html.bt-edit .wa-float{display:none!important}
      html.bt-edit [data-bt-hover]{outline:2px dashed rgba(11,108,240,.55);outline-offset:3px;border-radius:4px;cursor:text}
      html.bt-edit [data-bt-hover].bt-set{outline-color:rgba(26,163,90,.75);cursor:pointer}
      .bt-sel{position:absolute;z-index:2147483646;pointer-events:none;border:2px solid #0b6cf0;border-radius:6px;background:rgba(11,108,240,.08);box-shadow:0 0 0 4px rgba(11,108,240,.15);transition:all .12s}
      .bt-tip{position:absolute;z-index:2147483647;pointer-events:none;background:#071542;color:#fff;font:600 11px/1 system-ui,sans-serif;padding:5px 7px;border-radius:6px;white-space:nowrap}
      .reveal{opacity:1!important;transform:none!important;filter:none!important}`;
    document.head.appendChild(st);
    let mode = 'edit', hoverEl = null, selNode = null;
    const sel = document.createElement('div'); sel.className = 'bt-sel'; sel.hidden = true; sel.setAttribute('data-noedit', '');
    const tip = document.createElement('div'); tip.className = 'bt-tip'; tip.hidden = true; tip.setAttribute('data-noedit', '');
    document.body.append(sel, tip);
    const setMode = m => { mode = m; document.documentElement.classList.toggle('bt-edit', m === 'edit'); if (m !== 'edit') clearHover(); };
    const baseOf = n => BASE.has(n) ? BASE.get(n) : n.nodeValue;
    const textAt = (x, y) => {
      let node = null;
      if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) node = r.startContainer; }
      else if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) node = p.offsetNode; }
      if (!node || node.nodeType !== 3 || !norm(node.nodeValue) || skip(node)) return null;
      // точка действительно над текстом, а не рядом с ним
      const r = document.createRange(); r.selectNodeContents(node);
      const ok = [...r.getClientRects()].some(b => x >= b.left - 2 && x <= b.right + 2 && y >= b.top - 2 && y <= b.bottom + 2);
      return ok ? node : null;
    };
    // то, что меняется не текстом, а во вкладке «Даты и контакты» (и статьи — в своём разделе)
    const SET_EL = '[data-dyn],.urg-cd,.urg-date,.deadline b,.soc a,a[href^="tel:"],a.wa,a.wa-float';
    const settingOf = el => {
      el = el && el.closest && el.closest(SET_EL); if (!el) return null;
      if (el.closest('[data-dyn]')) return 'articles';
      if (el.closest('.urg-cd,.urg-date,.deadline b')) return 'deadline';
      if (el.closest('.soc')) { const l = el.getAttribute('aria-label'); return l === 'Instagram' ? 'instagram' : l === 'Telegram' ? 'telegram' : 'phone'; }
      return 'phone';
    };
    function clearHover() { if (hoverEl) { hoverEl.removeAttribute('data-bt-hover'); hoverEl.classList.remove('bt-set'); } hoverEl = null; tip.hidden = true; }
    function place() {
      if (!selNode || !selNode.isConnected) { sel.hidden = true; return; }
      const r = document.createRange(); r.selectNodeContents(selNode); const b = r.getBoundingClientRect();
      if (!b.width && !b.height) { sel.hidden = true; return; }
      Object.assign(sel.style, { left: (b.left + scrollX - 4) + 'px', top: (b.top + scrollY - 3) + 'px', width: (b.width + 8) + 'px', height: (b.height + 6) + 'px' }); sel.hidden = false;
    }
    addEventListener('scroll', place, { passive: true }); addEventListener('resize', place);
    // что под курсором: текст или настройка
    const target = e => {
      const set = settingOf(e.target), n = textAt(e.clientX, e.clientY);
      if (set && (!n || settingOf(n.parentElement))) return { set, el: e.target.closest(SET_EL) };
      if (n) return { n, el: n.parentElement };
      return null;
    };
    const TIPS = { articles: 'Статьи меняются в разделе «Статьи»', deadline: 'Дата — во вкладке «Даты и контакты»', phone: 'Телефон — во вкладке «Даты и контакты»', instagram: 'Ссылка — во вкладке «Даты и контакты»', telegram: 'Ссылка — во вкладке «Даты и контакты»' };
    document.addEventListener('mousemove', e => {
      if (mode !== 'edit') return;
      const t = target(e), el = t && t.el;
      if (el !== hoverEl) { clearHover(); if (el) { hoverEl = el; el.setAttribute('data-bt-hover', ''); el.classList.toggle('bt-set', !!t.set); } }
      if (el) { tip.textContent = t.set ? TIPS[t.set] : 'Нажмите, чтобы изменить текст'; Object.assign(tip.style, { left: (e.clientX + scrollX + 12) + 'px', top: (e.clientY + scrollY + 14) + 'px' }); tip.hidden = false; }
    }, { passive: true });
    document.addEventListener('mouseleave', clearHover);
    const isLang = e => e.target.closest && e.target.closest('.lang');
    // в режиме выбора нажатия на сайте не срабатывают (кроме переключателя языка)
    const block = e => {
      if (mode !== 'edit' || isLang(e)) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    };
    ['mousedown', 'pointerdown', 'touchstart', 'dblclick'].forEach(t => document.addEventListener(t, block, { capture: true, passive: false }));
    // формы на сайте в редакторе никогда не отправляются
    document.addEventListener('submit', e => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
    const I = () => window.beengoI18n;
    // тот же текст на другом языке — по словарю перевода сайта
    function pairOf(key, L) {
      const i = I(); if (!i) return null;
      if (L === 'ru') { const k = i.EN[key]; return k ? { lang: 'en', key: k, value: D.en[k] !== undefined ? D.en[k] : k } : null; }
      const k = Object.keys(i.EN).find(x => i.EN[x] === key);
      return k ? { lang: 'ru', key: k, value: D.ru[k] !== undefined ? D.ru[k] : k } : null;
    }
    const SECTION = 'section[id],section.hero,header,footer,.modal';
    const secOf = n => { const s = n.parentElement.closest(SECTION); return s ? (s.id || s.className.split(' ')[0] || s.tagName.toLowerCase()) : ''; };
    // сколько раз такой же текст встречается на странице (меняется везде сразу)
    function countOf(key) {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n, c = 0;
      while ((n = w.nextNode())) if (!skip(n) && norm(baseOf(n)) === key) c++;
      return c;
    }
    function pick(n) {
      selNode = n; place();
      const key = norm(baseOf(n)), L = cur;
      post({ type: 'select', lang: L, key, value: D[L][key] !== undefined ? D[L][key] : key, section: secOf(n), pair: pairOf(key, L), counter: !!n.parentElement.closest('[data-bt-count]'), count: countOf(key) });
    }
    document.addEventListener('click', e => {
      if (isLang(e)) return;
      if (mode !== 'edit') {
        // при просмотре не уходим на другие страницы — редактор работает на главной
        const a = e.target.closest && e.target.closest('a[href]');
        if (a) { const h = a.getAttribute('href') || ''; if (!h.startsWith('#') && a.target !== '_blank') { e.preventDefault(); post({ type: 'nav', href: h }); } }
        return;
      }
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const t = target(e); if (!t) return;
      if (t.set) { post({ type: 'setting', name: t.set }); return; }
      pick(t.n);
    }, true);
    const visible = n => { const p = n.parentElement; return !!(p && p.getClientRects().length && getComputedStyle(p).visibility !== 'hidden'); };
    function findNode(key) {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n, hidden = null;
      while ((n = w.nextNode())) {
        if (skip(n) || norm(baseOf(n)) !== key) continue;
        if (visible(n)) return n;
        if (!hidden) hidden = n;
      }
      return hidden;
    }
    addEventListener('message', e => {
      if (e.origin !== location.origin || e.source !== window.parent || !e.data || !e.data.beengo) return;
      const m = e.data;
      if (m.type === 'mode') setMode(m.mode);
      if (m.type === 'preview') {
        for (const p of m.items || []) {
          if (!D[p.lang] || !p.key) continue;
          if (p.value === undefined || p.value === null || norm(p.value) === '' || norm(p.value) === p.key) delete D[p.lang][p.key]; else D[p.lang][p.key] = norm(p.value);
        }
        applyTo(document.body, cur); place();
      }
      if (m.type === 'clearSel') { selNode = null; sel.hidden = true; }
      if (m.type === 'lang' && I() && m.lang !== cur) { selNode = null; sel.hidden = true; I().apply(m.lang); }
      if (m.type === 'scroll') scrollTo(0, m.y || 0);
      if (m.type === 'find') {
        const n = findNode(m.key);
        if (!n) { post({ type: 'notFound', key: m.key }); return; }
        const vis = visible(n);
        if (vis) n.parentElement.scrollIntoView({ block: 'center' });
        selNode = n; setTimeout(place, 80);
        if (!m.quiet) { pick(n); if (!vis) post({ type: 'hiddenText' }); }
      }
      if (m.type === 'search') {
        const q = norm(m.q).toLowerCase(); const out = [], seen = new Set();
        if (q.length >= 2) {
          const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
          while ((n = w.nextNode()) && out.length < 40) {
            if (skip(n)) continue;
            const key = norm(baseOf(n)); if (!key || seen.has(key)) continue;
            const shown = norm(n.nodeValue);
            if (!key.toLowerCase().includes(q) && !shown.toLowerCase().includes(q)) continue;
            seen.add(key);
            out.push({ key, value: shown, section: secOf(n), hidden: !visible(n) });
          }
        }
        post({ type: 'results', q: m.q, items: out });
      }
    });
    setMode('edit');
    addEventListener('scroll', () => post({ type: 'scrolled', y: scrollY }), { passive: true });
    const ready = () => post({ type: 'ready', lang: cur });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else setTimeout(ready);
    addEventListener('load', () => post({ type: 'loaded' }));
  }

  init();
})();
