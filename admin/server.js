#!/usr/bin/env node
/*
  Beengo Study — админка статей.
  Один файл, без сторонних библиотек (нужен только Node.js 18+).

  Что делает:
   • /admin/            — панель (логин, список статей, редактор, ИИ-помощник: Gemini или ChatGPT)
   • /api/...           — сохранение статей, загрузка картинок, ИИ, Telegram (только после входа)
   • /data/articles.json — опубликованные статьи для сайта (публично)
   • /data/site-texts.js — правки текстов главной, дата приёма, телефон и ссылки (публично)
   • /api/lead           — приём заявок с форм сайта: сохраняются в админке и передаются в CRM (публично, с защитой от спама)
   • /uploads/...       — обложки и картинки статей (публично)

  Настройки — переменные окружения (см. admin/.env.example).
*/
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

// ---------- настройки
const env = process.env;
const PORT = +env.PORT || 3100;
const HOST = env.HOST || '127.0.0.1';
const SITE_DIR = path.resolve(env.SITE_DIR || path.join(__dirname, '..'));
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_DIR = path.join(DATA_DIR, 'public');
const UPLOAD_DIR = path.join(PUBLIC_DIR, 'uploads');
const STORE = path.join(DATA_DIR, 'store.json');
const TEXTS_FILE = path.join(DATA_DIR, 'texts.json');
const CRM_QUEUE = path.join(DATA_DIR, 'crm-queue.json');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const SITE_URL = (env.SITE_URL || 'https://beengoclient.com').replace(/\/+$/, '');
const ADMIN_USER = env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';
const OPENAI_KEY = env.OPENAI_API_KEY || '';
const OPENAI_BASE = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const TG_BASE = (env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const OPENAI_MODEL = env.OPENAI_MODEL || 'gpt-4o-mini';
const OPENAI_IMAGE_MODEL = env.OPENAI_IMAGE_MODEL || 'gpt-image-1';
// Google Gemini (ключ: aistudio.google.com → Get API key). Модели можно не указывать — админка выберет сама
const GEMINI_KEY = env.GEMINI_API_KEY || '';
const GEMINI_BASE = (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const GEMINI_MODEL_SET = env.GEMINI_MODEL || '';
const GEMINI_IMAGE_SET = env.GEMINI_IMAGE_MODEL || '';
// какой ИИ работает в помощнике: Gemini, если указан его ключ, иначе ChatGPT
const AI = GEMINI_KEY ? 'gemini' : OPENAI_KEY ? 'openai' : '';
const AI_NAME = AI === 'gemini' ? 'Gemini' : 'ChatGPT';
const NO_AI = 'Помощник не подключён: добавьте ключ Gemini (GEMINI_API_KEY) или OpenAI (OPENAI_API_KEY) в настройки сервера.';
const TG_TOKEN = env.TELEGRAM_BOT_TOKEN || '';
const TG_CHAT = env.TELEGRAM_CHAT_ID || '';
// CRM: куда пересылать заявки с сайта (адрес приёма и ключ дают разработчики CRM)
const CRM_URL = env.CRM_URL || '';
const CRM_TOKEN = env.CRM_TOKEN || '';
const CRM_RETRY_MS = +env.CRM_RETRY_MS || 5 * 60 * 1000;
const COOKIE_SECURE = env.COOKIE_SECURE !== '0';
const CATS = ['admission', 'programs', 'docs', 'life', 'grants'];

if ((!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) && !process.argv.includes('--check') && !process.argv.includes('--crm-test')) {
  console.error('Укажите ADMIN_PASSWORD (не короче 8 символов) в файле настроек.');
  process.exit(1);
}

// ---------- пароль и сессии
const SALT = crypto.randomBytes(16);
const PASS_HASH = crypto.scryptSync(ADMIN_PASSWORD, SALT, 32);
const sessions = new Map();               // токен -> срок действия
const SESSION_MS = 12 * 3600 * 1000;
const attempts = new Map();               // ip -> {n, t}

function checkPassword(user, pass) {
  const u = Buffer.from(String(user || '')), eu = Buffer.from(ADMIN_USER);
  const uok = u.length === eu.length && crypto.timingSafeEqual(u, eu);
  const h = crypto.scryptSync(String(pass || ''), SALT, 32);
  return crypto.timingSafeEqual(h, PASS_HASH) && uok;
}
function newSession() {
  const t = crypto.randomBytes(32).toString('hex');
  sessions.set(t, Date.now() + SESSION_MS);
  return t;
}
function cookieOf(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
function authed(req) {
  const t = cookieOf(req, 'bsid');
  if (!t || !sessions.has(t)) return false;
  if (sessions.get(t) < Date.now()) { sessions.delete(t); return false; }
  return true;
}
function ipOf(req) { return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || ''; }
function tooMany(ip) {
  const a = attempts.get(ip), now = Date.now();
  if (!a || now - a.t > 10 * 60 * 1000) { attempts.set(ip, { n: 0, t: now }); return false; }
  return a.n >= 8;
}

// ---------- безопасный HTML для текста статьи
const ALLOWED = {
  p: [], h2: [], h3: [], ul: [], ol: [], li: [], strong: [], b: [], em: [], i: [], u: [], s: [],
  blockquote: [], br: [], a: ['href'], img: ['src', 'alt'], figure: [], figcaption: [],
};
const VOID = new Set(['br', 'img']);
function safeUrl(u, forImg) {
  u = String(u || '').trim();
  if (/^(https?:)?\/\//i.test(u) || /^\/[^/]/.test(u) || /^#/.test(u)) return u;
  if (!forImg && /^(mailto:|tel:)/i.test(u)) return u;
  if (/^[a-z0-9._-]+\.html(\?[^\s"<>]*)?(#[^\s"<>]*)?$/i.test(u)) return u;
  return '';
}
function esc(s) { return String(s).replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function sanitize(html) {
  html = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|embed|template|noscript|svg|math)[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|iframe|object|embed|template|noscript|svg|math)\b[^>]*>/gi, '');
  const out = [];
  const stack = [];
  for (const part of html.split(/(<[^>]*>)/)) {
    if (!part) continue;
    if (part[0] !== '<') { out.push(esc(part)); continue; }
    const m = part.match(/^<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*)>$/);
    if (!m) continue;
    let [, close, tag, rest] = m; tag = tag.toLowerCase();
    if (tag === 'h1') tag = 'h2';
    if (tag === 'h4' || tag === 'h5' || tag === 'h6') tag = 'h3';
    if (tag === 'div') tag = 'p';
    if (!(tag in ALLOWED)) continue;
    if (close) {
      const i = stack.lastIndexOf(tag);
      if (i === -1) continue;
      while (stack.length > i) out.push('</' + stack.pop() + '>');
      continue;
    }
    let attrs = '';
    const re = /([a-zA-Z-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g; let a;
    while ((a = re.exec(rest))) {
      const name = a[1].toLowerCase(), val = a[3] ?? a[4] ?? a[5] ?? '';
      if (!ALLOWED[tag].includes(name)) continue;
      if (name === 'href' || name === 'src') {
        const u = safeUrl(val.replace(/&amp;/g, '&'), name === 'src');
        if (!u) continue;
        attrs += ` ${name}="${esc(u)}"`;
      } else attrs += ` ${name}="${esc(val.replace(/&amp;/g, '&'))}"`;
    }
    if (tag === 'a') attrs += ' target="_blank" rel="noopener"';
    if (tag === 'img') attrs += ' loading="lazy"';
    out.push('<' + tag + attrs + '>');
    if (!VOID.has(tag) && !/\/\s*$/.test(rest)) stack.push(tag);
  }
  while (stack.length) out.push('</' + stack.pop() + '>');
  return out.join('').replace(/<p>(\s|&nbsp;|<br>)*<\/p>/g, '').trim();
}
function plain(s, n) { s = String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); return n ? s.slice(0, n) : s; }

// ---------- адрес статьи из заголовка
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
function slugify(t) {
  return String(t || '').toLowerCase().split('').map(c => TR[c] ?? c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 6).join('-') || 'statya';
}
function readMinutes(art) {
  const words = plain(art.ru.html).split(' ').filter(Boolean).length;
  return Math.max(2, Math.round(words / 160) || 2);
}

// ---------- хранилище
let store = { articles: [] };
async function saveStore() {
  const tmp = STORE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(store, null, 1));
  await fsp.rename(tmp, STORE);
  await writePublic();
}
function publicView(a) {
  const t = x => String(x || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const pick = l => ({ title: t(l.title), lead: t(l.lead), html: l.html || '' });
  const o = { id: a.id, cat: a.cat, read: a.read, date: a.date, featured: !!a.featured, cover: a.cover || '', ru: pick(a.ru) };
  if (a.en && (a.en.title || a.en.html)) o.en = pick(a.en);
  return o;
}
function sortedPublished() {
  return store.articles.filter(a => a.status === 'published')
    .sort((x, y) => (y.date || '').localeCompare(x.date || ''));
}
async function writePublic() {
  const body = JSON.stringify({ updated: new Date().toISOString(), articles: sortedPublished().map(publicView) });
  const f = path.join(PUBLIC_DIR, 'articles.json');
  await fsp.writeFile(f + '.tmp', body); await fsp.rename(f + '.tmp', f);
}
// первый запуск: переносим статьи, которые уже есть на сайте (articles-data.js)
function seedFromSite() {
  const file = path.join(SITE_DIR, 'articles-data.js');
  if (!fs.existsSync(file)) return [];
  const ctx = { window: {}, location: { search: '', href: 'https://x/' }, localStorage: { getItem() { return null; }, setItem() {} }, URLSearchParams, URL };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { timeout: 2000 });
  const RU = ctx.window.BEENGO_ARTICLES || [], ENM = ctx.window.BEENGO_ARTICLES_EN || {};
  const toHtml = secs => (secs || []).map(s => `<h2>${esc(s.q)}</h2>` + (s.p || []).map(t => `<p>${esc(t)}</p>`).join('')).join('');
  const now = Date.now();
  return RU.map((a, i) => {
    const en = ENM[a.id];
    const date = new Date(now - (i + 1) * 3600 * 1000).toISOString();
    return {
      id: a.id, cat: a.cat, status: 'published', featured: i < 3, cover: '', date, created: date, updated: date, read: a.read || 4,
      ru: { title: a.title, lead: a.lead, html: toHtml(a.sections) },
      en: en ? { title: en.title, lead: en.lead, html: toHtml(en.sections) } : { title: '', lead: '', html: '' },
    };
  });
}
// ---------- тексты сайта (редактор сайта)
// ru/en: { исходный текст: новый текст }, settings: дата приёма, телефон, ссылки, history: журнал правок
let texts = { ru: {}, en: {}, settings: {}, history: [] };
let textsJs = '', textsTag = '';
const SITE_DEFAULTS = { deadline: '', phone: '+86 130 7304 4160', instagramRu: 'https://www.instagram.com/beengo.study', instagramEn: 'https://www.instagram.com/beengo.china', telegram: 'https://t.me/+8613073044160', companyName: '', companyReg: '', companyAddress: '', companyEmail: '', metrika: '', ga: '' };
const SETTING_NAMES = { deadline: 'Дата окончания приёма', phone: 'Телефон', instagramRu: 'Instagram (русская версия)', instagramEn: 'Instagram (английская версия)', telegram: 'Telegram', companyName: 'Название компании', companyReg: 'Регистрационный номер', companyAddress: 'Адрес компании', companyEmail: 'Почта для вопросов о данных', metrika: 'Яндекс Метрика', ga: 'Google Analytics' };
// эти настройки видны сайту (остальное — только в админке)
const PUBLIC_SETTINGS = ['instagramRu', 'instagramEn', 'telegram', 'companyName', 'companyReg', 'companyAddress', 'companyEmail', 'metrika', 'ga'];
const normT = v => String(v ?? '').replace(/\s+/g, ' ').trim();
function buildTextsJs() {
  const st = {}, S = texts.settings;
  if (S.deadline) st.deadline = S.deadline;
  if (S.phone) { st.phone = S.phone.replace(/\D/g, ''); st.phoneText = S.phone; }
  for (const k of PUBLIC_SETTINGS) if (S[k]) st[k] = S[k];
  const json = JSON.stringify({ ru: texts.ru, en: texts.en, settings: st }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  textsJs = '/* Beengo Study: тексты из админки */\nwindow.BEENGO_TEXTS=' + json + ';\n';
  textsTag = '"' + crypto.createHash('sha1').update(textsJs).digest('hex').slice(0, 20) + '"';
}
async function saveTexts() {
  if (texts.history.length > 500) texts.history = texts.history.slice(-500);
  const tmp = TEXTS_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(texts, null, 1));
  await fsp.rename(tmp, TEXTS_FILE);
  buildTextsJs();
}
function siteView() {
  return { ru: texts.ru, en: texts.en, settings: texts.settings, defaults: SITE_DEFAULTS, names: SETTING_NAMES, history: texts.history.slice(-200).reverse() };
}
function logChange(e) { texts.history.push(Object.assign({ id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString() }, e)); }
// проверка значений настроек: null — значение не подходит
function cleanSetting(name, v) {
  v = normT(v);
  if (v === '') return '';
  if (name === 'deadline') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const d = new Date(v + 'T00:00:00Z');
    return !isNaN(d) && d.toISOString().slice(0, 10) === v ? v : null;
  }
  if (name === 'metrika') return /^\d{5,12}$/.test(v) ? v : null;
  if (name === 'ga') { v = v.toUpperCase(); return /^G-[A-Z0-9]{4,15}$/.test(v) ? v : null; }
  if (name === 'companyEmail') return /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i.test(v) ? v : null;
  if (/^company/.test(name)) return v.length <= 300 && !/[<>]/.test(v) ? v : null;
  if (name === 'phone') {
    v = v.replace(/[^\d+()\-\s]/g, '').replace(/\s+/g, ' ').trim();
    const d = v.replace(/\D/g, '');
    if (d.length < 7 || d.length > 15) return null;
    return v.startsWith('+') ? v : '+' + v;
  }
  if (/^https:\/\/[^\s"'<>\\]{3,300}$/.test(v)) { try { new URL(v); return v; } catch { return null; } }
  return null;
}
const SETTING_ERR = { deadline: 'Укажите дату в формате ГГГГ-ММ-ДД', phone: 'Номер телефона: от 7 до 15 цифр, например +86 130 7304 4160', instagramRu: 'Нужна ссылка, начинающаяся с https://', instagramEn: 'Нужна ссылка, начинающаяся с https://', telegram: 'Нужна ссылка, начинающаяся с https://',
  companyName: 'Не длиннее 300 символов, без знаков < >', companyReg: 'Не длиннее 300 символов, без знаков < >', companyAddress: 'Не длиннее 300 символов, без знаков < >', companyEmail: 'Проверьте адрес почты, например privacy@beengo.study',
  metrika: 'Номер счётчика Метрики — только цифры, например 98765432', ga: 'Идентификатор Google Analytics вида G-XXXXXXXXXX' };
// одна правка текста; value пустой или равный исходному — вернуть исходный текст
function setText(lang, key, value) {
  const from = Object.prototype.hasOwnProperty.call(texts[lang], key) ? texts[lang][key] : null;
  const v = normT(value), to = !v || v === key ? null : v;
  if (from === to) return false;
  if (to === null) delete texts[lang][key];
  else texts[lang][key] = to;
  logChange({ kind: 'text', lang, key, from, to });
  return true;
}
async function initTexts() {
  if (fs.existsSync(TEXTS_FILE)) {
    try { texts = Object.assign({ ru: {}, en: {}, settings: {}, history: [] }, JSON.parse(await fsp.readFile(TEXTS_FILE, 'utf8'))); }
    catch (e) { console.error('Не удалось прочитать ' + TEXTS_FILE + ': ' + e.message); }
  }
  buildTextsJs();
}

// ---------- заявки с сайта → CRM
// Заявка сразу пересылается в CRM. Если CRM не ответила (или адрес ещё не указан), заявка ждёт
// в очереди crm-queue.json и отправляется повторно каждые 5 минут, пока CRM её не примет.
// После доставки на сервере сайта заявка не хранится.
const LEAD_FORMS = { lead: 'Заявка (блок «Оставьте заявку»)', quiz: 'Разбор шансов (окно с тестом)', checklist: 'Чек-лист' };
const QUIZ = {
  lvl: ['education', { 9: '9 класс', 11: '11 класс', college: 'Колледж / техникум', bach: 'Бакалавриат' }],
  money: ['budget', { grant: 'Только грант', low: 'До $3 000', mid: '$3 000 – $6 000', high: 'Больше $6 000' }],
  lang: ['languages', { none: 'Пока никакой', en: 'Английский', zh: 'Китайский', both: 'Английский и китайский' }],
};
let crmQueue = [], crmLast = { ok: null, at: '', error: '' }, crmBusy = false;
async function saveQueue() {
  const tmp = CRM_QUEUE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(crmQueue, null, 1));
  await fsp.rename(tmp, CRM_QUEUE);
}
async function initCrm() {
  if (fs.existsSync(CRM_QUEUE)) {
    try { crmQueue = JSON.parse(await fsp.readFile(CRM_QUEUE, 'utf8')); }
    catch (e) { console.error('Не удалось прочитать ' + CRM_QUEUE + ': ' + e.message); }
  }
  await initLeads();
  if (!CRM_URL) console.log('CRM_URL не указан: заявки будут ждать в очереди, пока его не добавят.');
  setInterval(flushCrm, CRM_RETRY_MS).unref();
  flushCrm();
}
// защита от спама: не больше 20 заявок с одного адреса за 10 минут (у офиса и мобильных операторов адрес часто общий) и 300 в час со всех
const leadHits = new Map(); let leadHour = { t: 0, n: 0 };
function leadLimited(ip) {
  const now = Date.now();
  if (now - leadHour.t > 3600e3) leadHour = { t: now, n: 0 };
  if (++leadHour.n > 300) return true;
  const list = (leadHits.get(ip) || []).filter(t => now - t < 600e3); list.push(now); leadHits.set(ip, list);
  if (leadHits.size > 5000) for (const [k, v] of leadHits) if (!v.some(t => now - t < 600e3)) leadHits.delete(k);
  return list.length > 20;
}
const cleanUtm = u => { const o = {}; if (u && typeof u === 'object') for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) if (u[k]) o[k] = normT(u[k]).slice(0, 200); return o; };
// проверка заявки и сборка того, что уйдёт в CRM; возвращает текст ошибки или объект заявки
function cleanLead(b, req) {
  const form = LEAD_FORMS[b.form] ? b.form : null;
  if (!form) return 'Неизвестная форма';
  const name = normT(b.name).slice(0, 100);
  let phone = normT(b.phone).replace(/[^\d+()\-\s]/g, '').slice(0, 30);
  const digits = phone.replace(/\D/g, '');
  const telegram = normT(b.telegram).replace(/^@+/, '');
  if (phone && (digits.length < 7 || digits.length > 15)) return 'Проверьте номер телефона';
  if (!digits) phone = '';
  if (telegram && !/^[A-Za-z0-9_]{5,32}$/.test(telegram)) return 'Проверьте ник в Телеграме';
  if (!phone && !telegram) return 'Укажите телефон или ник в Телеграме';
  const quiz = {};
  if (b.quiz && typeof b.quiz === 'object') for (const k in QUIZ) if (QUIZ[k][1][b.quiz[k]]) quiz[QUIZ[k][0]] = QUIZ[k][1][b.quiz[k]];
  return {
    id: 'bs-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex'),
    created_at: new Date().toISOString(),
    source: SITE_URL.replace(/^https?:\/\//, ''),
    form, form_title: LEAD_FORMS[form],
    name, phone, phone_digits: digits, telegram,
    checklist_channel: form === 'checklist' ? (b.channel === 'tg' ? 'telegram' : 'whatsapp') : null,
    program: normT(b.program).slice(0, 80),
    message: String(b.message || '').trim().slice(0, 2000),
    quiz,
    site_lang: b.lang === 'en' ? 'en' : 'ru',
    page: normT(b.page).slice(0, 300),
    referrer: normT(b.referrer).slice(0, 300),
    utm: cleanUtm(b.utm),
  };
}
// одна попытка доставить заявку в CRM
async function postCrm(l) {
  let r;
  try {
    r = await fetch(CRM_URL, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'User-Agent': 'Beengo-Site/1.0' }, CRM_TOKEN ? { Authorization: 'Bearer ' + CRM_TOKEN } : {}),
      body: JSON.stringify((({ attempts, ...x }) => x)(l)), signal: AbortSignal.timeout(15000),
    });
  } catch (e) { throw new Error(e && e.name === 'TimeoutError' ? 'CRM не ответила за 15 секунд' : 'Сервер сайта не может связаться с CRM (' + CRM_URL.replace(/^(https?:\/\/[^/]+).*$/, '$1') + ')'); }
  if (!r.ok) { const t = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160); throw new Error(`CRM ответила ошибкой ${r.status}${t ? ': ' + t : ''}`); }
}
// отправить всё, что ждёт в очереди (по порядку; при первой ошибке — ждём следующей попытки)
async function flushCrm() {
  if (crmBusy || !crmQueue.length || !CRM_URL) return;
  crmBusy = true;
  try {
    while (crmQueue.length) {
      const l = crmQueue[0];
      try { await postCrm(l); }
      catch (e) {
        l.attempts = (l.attempts || 0) + 1;
        crmLast = { ok: false, at: new Date().toISOString(), error: e.message };
        markCrm(l.id, false, e.message);
        console.error(`Заявка ${l.id} не доставлена в CRM (попытка ${l.attempts}): ${e.message}`);
        break;
      }
      crmQueue.shift(); crmLast = { ok: true, at: new Date().toISOString(), error: '' };
      markCrm(l.id, true);
    }
  } finally { await saveQueue().catch(e => console.error(e)); await saveLeads().catch(e => console.error(e)); crmBusy = false; }
}
function crmStatus() { return { on: !!CRM_URL, waiting: crmQueue.length, last: crmLast }; }

// ---------- заявки в админке: та же заявка, что уходит в CRM, плюс статус, заметка и отметка о доставке в CRM
let leads = { items: [] };
async function saveLeads() {
  if (leads.items.length > 5000) leads.items = leads.items.slice(-5000);
  const tmp = LEADS_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(leads, null, 1));
  await fsp.rename(tmp, LEADS_FILE);
}
const leadRecord = l => { const { attempts, ...x } = l; return Object.assign(x, { status: 'new', note: '', crm: { sent: false } }); };
async function initLeads() {
  if (fs.existsSync(LEADS_FILE)) {
    try { leads = Object.assign({ items: [] }, JSON.parse(await fsp.readFile(LEADS_FILE, 'utf8'))); }
    catch (e) { console.error('Не удалось прочитать ' + LEADS_FILE + ': ' + e.message); }
  } else if (crmQueue.length) {
    // заявки, которые пришли, пока раздела не было, — показываем их тоже
    leads.items = crmQueue.map(leadRecord); await saveLeads();
  }
}
// отметить у заявки в админке, дошла ли она до CRM
function markCrm(id, ok, error) {
  const r = leads.items.find(x => x.id === id); if (!r) return;
  r.crm = ok ? { sent: true, at: new Date().toISOString() } : { sent: false, at: new Date().toISOString(), error };
}
function leadsView() {
  const counts = { all: leads.items.length, new: 0, work: 0, done: 0 };
  leads.items.forEach(l => { counts[l.status] = (counts[l.status] || 0) + 1; });
  return { items: leads.items.slice().reverse(), counts, crm: crmStatus() };
}
function csvOf(items) {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const st = { new: 'Новый', work: 'В работе', done: 'Обработан' };
  const head = ['Дата', 'Статус', 'Форма', 'Имя', 'Телефон', 'Телеграм', 'Чек-лист прислать в', 'Программа', 'Образование', 'Бюджет', 'Языки', 'Сообщение', 'Версия сайта', 'utm_source', 'utm_medium', 'utm_campaign', 'В CRM', 'Заметка'];
  const rows = items.map(l => [new Date(l.created_at).toLocaleString('ru-RU', { timeZone: 'Asia/Almaty' }), st[l.status] || l.status, l.form_title, l.name, l.phone, l.telegram ? '@' + l.telegram : '',
    l.checklist_channel === 'telegram' ? 'Телеграм' : l.checklist_channel === 'whatsapp' ? 'WhatsApp' : '', l.program,
    (l.quiz || {}).education, (l.quiz || {}).budget, (l.quiz || {}).languages, l.message, (l.site_lang || '').toUpperCase(),
    (l.utm || {}).utm_source, (l.utm || {}).utm_medium, (l.utm || {}).utm_campaign, l.crm && l.crm.sent ? 'да' : 'нет', l.note]);
  return '\ufeff' + [head].concat(rows).map(r => r.map(q).join(';')).join('\r\n');
}

// ---------- резервные копии: раз в сутки копия статей, текстов и очереди заявок для CRM, храним 30 дней
async function backup() {
  try {
    const day = new Date().toISOString().slice(0, 10), dir = path.join(BACKUP_DIR, day);
    await fsp.mkdir(dir, { recursive: true });
    for (const f of [STORE, TEXTS_FILE, CRM_QUEUE, LEADS_FILE]) if (fs.existsSync(f)) await fsp.copyFile(f, path.join(dir, path.basename(f)));
    const old = (await fsp.readdir(BACKUP_DIR)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(0, -30);
    for (const d of old) await fsp.rm(path.join(BACKUP_DIR, d), { recursive: true, force: true });
  } catch (e) { console.error('Резервная копия не сделана: ' + e.message); }
}

async function initStore() {
  await fsp.mkdir(UPLOAD_DIR, { recursive: true });
  if (fs.existsSync(STORE)) store = JSON.parse(await fsp.readFile(STORE, 'utf8'));
  else { store = { articles: seedFromSite() }; await saveStore(); console.log(`Перенесено статей с сайта: ${store.articles.length}`); }
  await writePublic();
  await initTexts();
  await initCrm();
  backup(); setInterval(backup, 24 * 3600e3).unref();
}

// ---------- HTTP-помощники
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
async function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Слишком большой запрос'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Неверный формат'), { code: 400 })); } });
    req.on('error', reject);
  });
}
async function serveFile(res, root, rel, cache) {
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep) && file !== root) return send(res, 404, 'Not found');
  try {
    const st = await fsp.stat(file); if (!st.isFile()) throw 0;
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': cache || 'no-cache', 'Content-Length': st.size });
    fs.createReadStream(file).pipe(res);
  } catch { send(res, 404, 'Not found'); }
}

// ---------- статьи: проверка и сохранение
function cleanLang(l) {
  l = l || {};
  return { title: plain(l.title, 160), lead: plain(l.lead, 400), html: sanitize(l.html).slice(0, 200000) };
}
function applyInput(art, inp) {
  if (inp.cat && CATS.includes(inp.cat)) art.cat = inp.cat;
  art.ru = cleanLang(inp.ru); art.en = cleanLang(inp.en);
  art.featured = !!inp.featured;
  if (typeof inp.cover === 'string') art.cover = /^\/uploads\/[a-z0-9._-]+$/i.test(inp.cover) ? inp.cover : '';
  art.read = readMinutes(art);
  art.updated = new Date().toISOString();
}
function uniqueId(base) {
  let id = base, k = 2;
  while (store.articles.some(a => a.id === id)) id = base + '-' + k++;
  return id;
}

// ---------- ChatGPT
// Понятные сообщения вместо технических ошибок OpenAI
function openaiError(status, j, model) {
  const e = (j && j.error) || {}, code = e.code || '', type = e.type || '', msg = e.message || '';
  if (status === 401) return 'Ключ OpenAI неверный или отозван. Проверьте OPENAI_API_KEY в настройках сервера.';
  if (code === 'insufficient_quota' || type === 'insufficient_quota') return 'На аккаунте OpenAI закончились деньги или не подключена оплата (platform.openai.com → Billing).';
  if (status === 429) return 'OpenAI просит подождать: слишком много запросов. Повторите через минуту.';
  if (code === 'unsupported_country_region_territory' || /country|region|territory/i.test(msg)) return 'OpenAI не работает из страны, где находится сервер. Нужен сервер в другой стране или прокси.';
  if (status === 404 || code === 'model_not_found') { const img = model === OPENAI_IMAGE_MODEL && model !== OPENAI_MODEL; return `Модель «${model}» недоступна для этого ключа. Укажите другую в ${img ? 'OPENAI_IMAGE_MODEL (например, ' + (model === 'dall-e-3' ? 'gpt-image-1' : 'dall-e-3') + ')' : 'OPENAI_MODEL (например, ' + (model === 'gpt-4o-mini' ? 'gpt-4.1-mini' : 'gpt-4o-mini') + ')'}.`; }
  if (code === 'content_policy_violation' || /safety|policy/i.test(msg)) return 'OpenAI отклонил запрос по правилам безопасности. Переформулируйте тему.';
  if (status === 403 && /verif/i.test(msg)) return 'Для этой модели OpenAI требует подтвердить организацию (platform.openai.com → Settings → Organization). Или выберите другую модель.';
  return 'OpenAI: ' + (msg || ('ошибка ' + status));
}
async function openai(pathname, body, opts = {}) {
  let r;
  try {
    r = await fetch(OPENAI_BASE + '/' + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + OPENAI_KEY, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(opts.timeout || 180000),
    });
  } catch (e) {
    const t = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw Object.assign(new Error(t ? 'OpenAI не ответил вовремя. Попробуйте ещё раз или попросите текст покороче.' : 'Сервер не может связаться с OpenAI (api.openai.com). Проверьте интернет на сервере.'), { code: 502 });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(openaiError(r.status, j, opts.model || (body && body.model) || OPENAI_MODEL)), { code: 502 });
  return j;
}
// ---------- Gemini
// Понятные сообщения вместо технических ошибок Google
function geminiError(status, j, model) {
  const e = (Array.isArray(j) ? j[0] && j[0].error : j && j.error) || {};
  const msg = String(e.message || ''), st = String(e.status || ''), all = msg + ' ' + JSON.stringify(e.details || '');
  if (/API_KEY_INVALID|API key not valid|API key expired|API_KEY_EXPIRED/i.test(all)) return 'Ключ Gemini неверный или просрочен. Проверьте GEMINI_API_KEY в настройках сервера.';
  if (/location is not supported|not available in your country|unsupported.*(region|country)/i.test(msg)) return 'Gemini не работает из страны, где находится сервер. Нужен сервер в другой стране.';
  if (status === 429 || st === 'RESOURCE_EXHAUSTED') {
    if (/limit: 0\b|limit:0\b/i.test(msg)) return `Модель «${model}» недоступна на бесплатном тарифе Gemini. Подключите оплату в Google AI Studio (aistudio.google.com → Billing) или используйте другую модель.`;
    return 'Gemini просит подождать: закончился лимит запросов (на бесплатном тарифе — в минуту или в сутки). Повторите позже.';
  }
  if (status === 404 || st === 'NOT_FOUND') return `Модель «${model}» недоступна для этого ключа Gemini. Укажите другую в GEMINI_${/image/.test(model) ? 'IMAGE_' : ''}MODEL или оставьте поле пустым — админка выберет сама.`;
  if (status === 403 || st === 'PERMISSION_DENIED') return 'У ключа Gemini нет доступа. Создайте ключ в Google AI Studio (aistudio.google.com → Get API key).';
  if (status >= 500) return 'Gemini временно не отвечает (ошибка ' + status + '). Повторите через минуту.';
  return 'Gemini: ' + (msg || ('ошибка ' + status));
}
async function gemini(pathname, body, opts = {}) {
  let r;
  try {
    r = await fetch(GEMINI_BASE + '/' + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(opts.timeout || 180000),
    });
  } catch (e) {
    const t = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw Object.assign(new Error(t ? 'Gemini не ответил вовремя. Попробуйте ещё раз или попросите текст покороче.' : 'Сервер не может связаться с Gemini (generativelanguage.googleapis.com). Проверьте интернет на сервере.'), { code: 502 });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(geminiError(r.status, j, opts.model || '')), { code: 502, raw: JSON.stringify(j).slice(0, 500) });
  return j;
}
// модели: если не указаны в настройках, берём лучшую доступную для ключа (список кэшируем на 6 часов)
let gemList = null; const gemPicked = {};
async function geminiModels() {
  if (gemList && Date.now() - gemList.t < 6 * 3600e3) return gemList.list;
  const list = []; let token = '';
  for (let i = 0; i < 5; i++) {
    const j = await gemini('models?pageSize=1000' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), null, { timeout: 20000 });
    for (const m of j.models || []) if ((m.supportedGenerationMethods || []).includes('generateContent')) list.push(String(m.name).replace(/^models\//, ''));
    token = j.nextPageToken; if (!token) break;
  }
  gemList = { t: Date.now(), list }; return list;
}
function pickGemini(list, kind) {
  const ver = n => { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const odd = /tts|audio|live|embed|vision|aqa|learnlm|robotics|computer|thinking|exp(-|$)|gemma/;
  const order = (a, b) => (/preview/.test(a) - /preview/.test(b)) || (/pro/.test(a) - /pro/.test(b)) || ver(b) - ver(a) || a.length - b.length;
  if (kind === 'image') return list.filter(n => /^gemini-/.test(n) && /image/.test(n) && !odd.test(n)).sort(order)[0] || '';
  const flash = list.filter(n => /^gemini-[\d.]+-flash/.test(n) && !/image|lite/.test(n) && !odd.test(n)).sort(order);
  if (flash.length && !/preview/.test(flash[0])) return flash[0];
  if (list.includes('gemini-flash-latest')) return 'gemini-flash-latest';
  return flash[0] || list.filter(n => /^gemini-/.test(n) && !/image/.test(n) && !odd.test(n)).sort(order)[0] || '';
}
async function geminiModel(kind) {
  const set = kind === 'image' ? GEMINI_IMAGE_SET : GEMINI_MODEL_SET;
  if (set) return set;
  if (gemPicked[kind]) return gemPicked[kind];
  const m = pickGemini(await geminiModels(), kind);
  if (!m) throw Object.assign(new Error(kind === 'image' ? 'Для этого ключа Gemini нет моделей, которые рисуют картинки.' : 'Для этого ключа Gemini не нашлось подходящей модели.'), { code: 502 });
  return (gemPicked[kind] = m);
}

// ---------- ИИ-помощник: один вход для Gemini и ChatGPT
// messages: [{ role: 'system' | 'user' | 'assistant', content }]
async function aiText(messages, opts = {}) {
  if (AI === 'gemini') {
    const model = await geminiModel('text');
    const sys = messages.filter(x => x.role === 'system').map(x => x.content).join('\n\n');
    // Gemini ждёт диалог, который начинается с пользователя; соседние реплики одной стороны склеиваем
    const contents = [];
    for (const x of messages.filter(x => x.role !== 'system')) {
      const role = x.role === 'assistant' ? 'model' : 'user';
      if (!contents.length && role === 'model') continue;
      const last = contents[contents.length - 1];
      if (last && last.role === role) last.parts[0].text += '\n\n' + x.content;
      else contents.push({ role, parts: [{ text: String(x.content) }] });
    }
    const body = { contents };
    if (sys) body.systemInstruction = { parts: [{ text: sys }] };
    if (opts.json) body.generationConfig = { responseMimeType: 'application/json' };
    const j = await gemini(`models/${encodeURIComponent(model)}:generateContent`, body, { model, timeout: opts.timeout });
    const c = j.candidates && j.candidates[0];
    const text = ((c && c.content && c.content.parts) || []).filter(x => x.text && !x.thought).map(x => x.text).join('').trim();
    if (text) return text;
    if ((j.promptFeedback && j.promptFeedback.blockReason) || (c && /SAFETY|PROHIBITED|BLOCKLIST/.test(c.finishReason || ''))) throw Object.assign(new Error('Gemini отклонил запрос по правилам безопасности. Переформулируйте.'), { code: 502 });
    if (c && c.finishReason === 'MAX_TOKENS') throw Object.assign(new Error('Ответ Gemini оборвался: получился слишком длинным. Попросите текст покороче.'), { code: 502 });
    throw Object.assign(new Error('Gemini вернул пустой ответ. Попробуйте ещё раз.'), { code: 502 });
  }
  const req = { model: OPENAI_MODEL, messages };
  if (opts.json) req.response_format = { type: 'json_object' };
  const j = await openai('chat/completions', req, { timeout: opts.timeout });
  return ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
}
// картинка по описанию; возвращает data:-адрес
async function aiImage(prompt) {
  if (AI === 'gemini') {
    const model = await geminiModel('image');
    const body = { contents: [{ role: 'user', parts: [{ text: prompt + ' Горизонтальный формат 16:9.' }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '16:9' } } };
    let j;
    try { j = await gemini(`models/${encodeURIComponent(model)}:generateContent`, body, { model }); }
    catch (e) {
      // старые модели не знают про imageConfig — пробуем без него
      if (!/imageConfig|image_config|aspect/i.test((e.raw || '') + e.message)) throw e;
      delete body.generationConfig.imageConfig;
      j = await gemini(`models/${encodeURIComponent(model)}:generateContent`, body, { model });
    }
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const img = parts.map(x => x.inlineData || x.inline_data).find(d => d && d.data);
    if (!img) throw Object.assign(new Error('Gemini не нарисовал картинку. Попробуйте переформулировать тему.'), { code: 502 });
    return 'data:' + (img.mimeType || img.mime_type || 'image/png') + ';base64,' + img.data;
  }
  const body = { model: OPENAI_IMAGE_MODEL, prompt, n: 1, size: /dall-e-2/.test(OPENAI_IMAGE_MODEL) ? '1024x1024' : (/dall-e-3/.test(OPENAI_IMAGE_MODEL) ? '1792x1024' : '1536x1024') };
  if (/dall-e/.test(OPENAI_IMAGE_MODEL)) body.response_format = 'b64_json';
  const j = await openai('images/generations', body);
  const b64 = j.data && j.data[0] && j.data[0].b64_json;
  if (!b64) throw Object.assign(new Error('ИИ не вернул картинку'), { code: 502 });
  return 'data:image/png;base64,' + b64;
}

const SYSTEM = `Ты — редактор блога Beengo Study, компании, которая помогает абитуриентам из СНГ поступить в университеты Китая.
Пиши понятно, дружелюбно и по делу, без воды и без выдуманных фактов: если точные цифры или правила зависят от вуза или года, так и скажи.
Когда просят текст статьи, отвечай готовым HTML только с тегами <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong>, <em>, <a>, без <html>, <body>, без markdown и без пояснений до и после.`;

// ---------- Telegram
function tgError(j, status) {
  const d = (j && j.description) || '';
  if (status === 401 || /unauthorized/i.test(d)) return 'Telegram: неверный токен бота (TELEGRAM_BOT_TOKEN).';
  if (/chat not found/i.test(d)) return 'Telegram: канал не найден. Проверьте TELEGRAM_CHAT_ID (например, @имя_канала) и что бот добавлен в канал.';
  if (/kicked|not a member|bot was blocked/i.test(d)) return 'Telegram: бота нет в этом чате (его удалили или заблокировали). Добавьте бота снова.';
  if (/not enough rights|have no rights|need administrator/i.test(d)) return 'Telegram: у бота нет права писать в этот чат. Сделайте его администратором с правом публиковать сообщения.';
  if (/wrong file identifier|failed to get http url content|wrong type of the web page/i.test(d)) return 'Telegram не смог скачать обложку с сайта. Проверьте, что сайт открывается по SITE_URL.';
  return 'Telegram: ' + (d || ('ошибка ' + status));
}
async function tg(method, body) {
  let r;
  try {
    r = await fetch(`${TG_BASE}/bot${TG_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(30000) });
  } catch { throw Object.assign(new Error('Сервер не может связаться с Telegram (api.telegram.org).'), { code: 502 }); }
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(tgError(j, r.status)), { code: 502 });
  return j.result;
}
async function postTelegram(a) {
  const url = SITE_URL + '/article.html#' + a.id;
  const t = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const text = `<b>${t(a.ru.title)}</b>\n\n${t(a.ru.lead)}\n\n<a href="${t(url)}">Читать статью</a>`;
  let res;
  if (a.cover) {
    try { res = await tg('sendPhoto', { chat_id: TG_CHAT, photo: SITE_URL + a.cover, caption: text.slice(0, 1024), parse_mode: 'HTML' }); }
    catch (e) { if (!/обложку/.test(e.message)) throw e; res = null; }   // не скачалась обложка — отправим без неё
  }
  if (!res) res = await tg('sendMessage', { chat_id: TG_CHAT, text, parse_mode: 'HTML' });
  return res && res.message_id;
}

// ---------- проверка подключений (кнопка в админке и команда --check)
async function checkConnections(full) {
  const out = { ai: { on: !!AI, name: AI_NAME, model: OPENAI_MODEL, imageModel: OPENAI_IMAGE_MODEL }, telegram: { on: !!(TG_TOKEN && TG_CHAT), chat: TG_CHAT } };
  if (AI === 'gemini') {
    const a = out.ai; a.model = GEMINI_MODEL_SET || 'выбирается автоматически'; a.imageModel = GEMINI_IMAGE_SET || 'выбирается автоматически';
    try {
      a.model = await geminiModel('text');
      await gemini('models/' + encodeURIComponent(a.model), null, { timeout: 20000, model: a.model });   // каждый раз спрашиваем Google: ключ мог стать недействительным
      if (full) a.sample = (await aiText([{ role: 'user', content: 'Ответь одним словом: работает' }], { timeout: 60000 })).slice(0, 60);
      a.ok = true;
    } catch (e) { a.ok = false; a.error = e.message; }
    try {
      a.imageModel = await geminiModel('image');
      await gemini('models/' + encodeURIComponent(a.imageModel), null, { timeout: 20000, model: a.imageModel });   // каждый раз спрашиваем Google: ключ мог стать недействительным
      if (full && process.argv.includes('--image')) { await aiImage('Тестовая картинка: синее небо и облака.'); a.imageTried = true; }
      a.imageOk = true;
    } catch (e) { a.imageOk = false; a.imageError = e.message; }
  }
  if (AI === 'openai') {
    try {
      await openai('models/' + encodeURIComponent(OPENAI_MODEL), null, { timeout: 20000, model: OPENAI_MODEL });
      if (full) {
        const j = await openai('chat/completions', { model: OPENAI_MODEL, messages: [{ role: 'user', content: 'Ответь одним словом: работает' }] }, { timeout: 60000 });
        out.ai.sample = ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim().slice(0, 60);
      }
      out.ai.ok = true;
    } catch (e) { out.ai.ok = false; out.ai.error = e.message; }
    try { await openai('models/' + encodeURIComponent(OPENAI_IMAGE_MODEL), null, { timeout: 20000, model: OPENAI_IMAGE_MODEL }); out.ai.imageOk = true; }
    catch (e) { out.ai.imageOk = false; out.ai.imageError = e.message; }
  }
  if (TG_TOKEN && TG_CHAT) {
    try {
      const me = await tg('getMe'); out.telegram.bot = '@' + me.username;
      const chat = await tg('getChat', { chat_id: TG_CHAT }); out.telegram.title = chat.title || chat.username || String(chat.id);
      const m = await tg('getChatMember', { chat_id: TG_CHAT, user_id: me.id });
      if (!(m.status === 'creator' || (m.status === 'administrator' && m.can_post_messages !== false))) throw new Error('Telegram: бот не администратор канала «' + out.telegram.title + '» или не может публиковать сообщения.');
      out.telegram.ok = true;
    } catch (e) { out.telegram.ok = false; out.telegram.error = e.message; }
  }
  return out;
}

// ---------- маршруты API
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  if (p === '/api/lead' && m === 'POST') {
    // заявка с сайта: принимаем только со своего сайта
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
    const from = req.headers.origin || req.headers.referer || '';
    let okOrigin = false; try { okOrigin = new URL(from).host.toLowerCase() === host; } catch {}
    if (!okOrigin) return send(res, 403, { error: 'Запрос отклонён' });
    if (leadLimited(ipOf(req))) return send(res, 429, { error: 'Слишком много заявок. Попробуйте через 10 минут.' });
    const b = await readBody(req, 8000);
    // ловушки для ботов: скрытое поле и слишком быстрая отправка — делаем вид, что всё хорошо
    if (b.website || (typeof b.t === 'number' && b.t < 1500)) return send(res, 200, { ok: true });
    const l = cleanLead(b, req);
    if (typeof l === 'string') return send(res, 400, { error: l });
    // сначала надёжно сохраняем в очередь, потом отвечаем посетителю и отправляем в CRM
    leads.items.push(leadRecord(l)); await saveLeads();
    crmQueue.push(l); await saveQueue();
    send(res, 200, { ok: true });
    flushCrm();
    return;
  }
  if (p === '/api/login' && m === 'POST') {
    const ip = ipOf(req);
    if (tooMany(ip)) return send(res, 429, { error: 'Слишком много попыток. Подождите 10 минут.' });
    const b = await readBody(req, 10000);
    if (!checkPassword(b.user, b.pass)) { attempts.get(ip).n++; return send(res, 401, { error: 'Неверный логин или пароль' }); }
    attempts.delete(ip);
    const t = newSession();
    return send(res, 200, { ok: true }, { 'Set-Cookie': `bsid=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${COOKIE_SECURE ? '; Secure' : ''}` });
  }
  if (p === '/api/logout' && m === 'POST') {
    const t = cookieOf(req, 'bsid'); if (t) sessions.delete(t);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `bsid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${COOKIE_SECURE ? '; Secure' : ''}` });
  }
  if (!authed(req)) return send(res, 401, { error: 'Нужно войти' });
  // защита от подделки запросов с чужих сайтов
  if (m !== 'GET' && req.headers['x-beengo'] !== '1') return send(res, 403, { error: 'Запрос отклонён' });

  // ---------- заявки с сайта (раздел «Лиды» в админке)
  if (p === '/api/leads' && m === 'GET') return send(res, 200, leadsView());
  if (p === '/api/leads.csv' && m === 'GET') {
    const st = url.searchParams.get('status');
    const items = leads.items.filter(l => !st || st === 'all' || l.status === st).slice().reverse();
    return send(res, 200, csvOf(items), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="beengo-lidy-${new Date().toISOString().slice(0, 10)}.csv"` });
  }
  const lm = p.match(/^\/api\/leads\/([a-z0-9-]+)$/);
  if (lm) {
    const l = leads.items.find(x => x.id === lm[1]);
    if (!l) return send(res, 404, { error: 'Заявка не найдена' });
    if (m === 'POST') {
      const b = await readBody(req, 4000);
      if (['new', 'work', 'done'].includes(b.status)) l.status = b.status;
      if (typeof b.note === 'string') l.note = b.note.trim().slice(0, 1000);
      await saveLeads(); return send(res, 200, leadsView());
    }
    if (m === 'DELETE') {
      // удалённая заявка (например, спам) не уходит и в CRM, если ещё не ушла
      leads.items = leads.items.filter(x => x !== l);
      const before = crmQueue.length; crmQueue = crmQueue.filter(x => x.id !== l.id);
      await saveLeads(); if (crmQueue.length !== before) await saveQueue();
      return send(res, 200, leadsView());
    }
  }
  if (p === '/api/me') return send(res, 200, { user: ADMIN_USER, ai: !!AI, aiImage: !!AI, aiName: AI_NAME, telegram: !!(TG_TOKEN && TG_CHAT), cats: CATS, crm: crmStatus(), newLeads: leads.items.filter(l => l.status === 'new').length });
  if (p === '/api/status' && m === 'GET') return send(res, 200, await checkConnections(false));
  if (p === '/api/articles' && m === 'GET') {
    return send(res, 200, { articles: store.articles.map(a => ({ id: a.id, cat: a.cat, status: a.status, featured: a.featured, date: a.date, updated: a.updated, cover: a.cover, title: a.ru.title, en: !!(a.en && a.en.title) })).sort((x, y) => (y.updated || '').localeCompare(x.updated || '')) });
  }
  const mm = p.match(/^\/api\/articles\/([a-z0-9-]+)(\/(publish|unpublish|telegram))?$/);
  if (p === '/api/articles' && m === 'POST') {
    const b = await readBody(req, 3e6);
    const art = { id: '', cat: CATS.includes(b.cat) ? b.cat : 'admission', status: 'draft', featured: false, cover: '', date: '', created: new Date().toISOString() };
    applyInput(art, b);
    art.id = uniqueId(slugify(art.ru.title || art.en.title));
    store.articles.push(art); await saveStore();
    return send(res, 200, { article: art });
  }
  if (mm) {
    const art = store.articles.find(a => a.id === mm[1]);
    if (!art) return send(res, 404, { error: 'Статья не найдена' });
    if (!mm[2] && m === 'GET') return send(res, 200, { article: art });
    if (!mm[2] && m === 'PUT') { applyInput(art, await readBody(req, 3e6)); await saveStore(); return send(res, 200, { article: art }); }
    if (!mm[2] && m === 'DELETE') { store.articles = store.articles.filter(a => a !== art); await saveStore(); return send(res, 200, { ok: true }); }
    if (mm[3] === 'publish' && m === 'POST') {
      if (!art.ru.title || !art.ru.lead || plain(art.ru.html).length < 40) return send(res, 400, { error: 'Для публикации нужны заголовок, описание и текст статьи (на русском).' });
      if (art.status !== 'published') { art.status = 'published'; art.date = new Date().toISOString(); }
      await saveStore(); return send(res, 200, { article: art });
    }
    if (mm[3] === 'unpublish' && m === 'POST') { art.status = 'draft'; await saveStore(); return send(res, 200, { article: art }); }
    if (mm[3] === 'telegram' && m === 'POST') {
      if (!TG_TOKEN || !TG_CHAT) return send(res, 400, { error: 'Telegram не подключён' });
      if (art.status !== 'published') return send(res, 400, { error: 'Сначала опубликуйте статью' });
      const id = await postTelegram(art);
      art.telegram = { sentAt: new Date().toISOString(), messageId: id }; await saveStore();
      return send(res, 200, { ok: true, telegram: art.telegram });
    }
  }
  // ---------- редактор сайта
  if (p === '/api/site' && m === 'GET') return send(res, 200, siteView());
  if (p === '/api/site/text' && m === 'POST') {
    const b = await readBody(req, 1e5);
    const items = Array.isArray(b.items) ? b.items : [b];
    if (!items.length || items.length > 10) return send(res, 400, { error: 'Нечего сохранять' });
    for (const it of items) {
      if (it.lang !== 'ru' && it.lang !== 'en') return send(res, 400, { error: 'Неизвестный язык' });
      const key = normT(it.key);
      if (!key || key.length > 3000 || key === '__proto__') return send(res, 400, { error: 'Неверный текст' });
      if (normT(it.value).length > 3000) return send(res, 400, { error: 'Текст слишком длинный (больше 3000 символов)' });
      if (!Object.prototype.hasOwnProperty.call(texts[it.lang], key) && normT(it.value) && Object.keys(texts[it.lang]).length >= 3000) return send(res, 400, { error: 'Слишком много правок' });
    }
    let changed = 0;
    for (const it of items) if (setText(it.lang, normT(it.key), it.value)) changed++;
    if (changed) await saveTexts();
    return send(res, 200, Object.assign({ changed }, siteView()));
  }
  if (p === '/api/site/settings' && m === 'POST') {
    const b = await readBody(req, 1e4);
    if (!(b.name in SETTING_NAMES)) return send(res, 400, { error: 'Неизвестная настройка' });
    let v = cleanSetting(b.name, b.value);
    if (v === null) return send(res, 400, { error: SETTING_ERR[b.name] });
    if (v === SITE_DEFAULTS[b.name]) v = '';      // как на сайте изначально — не храним
    const from = texts.settings[b.name] || '';
    if (from !== v) {
      if (v) texts.settings[b.name] = v; else delete texts.settings[b.name];
      logChange({ kind: 'setting', name: b.name, from, to: v });
      await saveTexts();
    }
    return send(res, 200, siteView());
  }
  if (p === '/api/site/revert' && m === 'POST') {
    const b = await readBody(req, 1e4);
    const h = texts.history.find(x => x.id === b.id);
    if (!h) return send(res, 404, { error: 'Правка не найдена' });
    if (h.kind === 'text') {
      const now = Object.prototype.hasOwnProperty.call(texts[h.lang], h.key) ? texts[h.lang][h.key] : null;
      if (now !== h.to) return send(res, 409, { error: 'Этот текст уже меняли после этой правки. Отмените сначала более новую правку.' });
      setText(h.lang, h.key, h.from === null ? '' : h.from);
    } else if (h.kind === 'setting') {
      const now = texts.settings[h.name] || '';
      if (now !== h.to) return send(res, 409, { error: 'Эту настройку уже меняли после этой правки. Отмените сначала более новую правку.' });
      if (h.from) texts.settings[h.name] = h.from; else delete texts.settings[h.name];
      logChange({ kind: 'setting', name: h.name, from: h.to, to: h.from });
    }
    texts.history[texts.history.length - 1].undo = h.id;
    await saveTexts();
    return send(res, 200, siteView());
  }
  if (p === '/api/upload' && m === 'POST') {
    const b = await readBody(req, 12e6);
    const mt = String(b.data || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!mt) return send(res, 400, { error: 'Нужна картинка PNG, JPG или WebP' });
    const buf = Buffer.from(mt[2], 'base64');
    if (buf.length > 8e6) return send(res, 413, { error: 'Картинка больше 8 МБ' });
    const ext = mt[1] === 'jpeg' ? 'jpg' : mt[1];
    const name = Date.now().toString(36) + '-' + crypto.randomBytes(5).toString('hex') + '.' + ext;
    await fsp.writeFile(path.join(UPLOAD_DIR, name), buf);
    return send(res, 200, { url: '/uploads/' + name });
  }
  if (p === '/api/ai/chat' && m === 'POST') {
    if (!AI) return send(res, 400, { error: NO_AI });
    const b = await readBody(req, 4e5);
    const ctx = b.article ? `Текущая статья (язык: ${b.lang === 'en' ? 'английский' : 'русский'}).\nЗаголовок: ${plain(b.article.title, 200)}\nОписание: ${plain(b.article.lead, 400)}\nТекст (HTML):\n${String(b.article.html || '').slice(0, 30000)}` : '';
    const msgs = [{ role: 'system', content: SYSTEM + (ctx ? '\n\n' + ctx : '') }]
      .concat((b.messages || []).slice(-12).map(x => ({ role: x.role === 'assistant' ? 'assistant' : 'user', content: String(x.content || '').slice(0, 20000) })));
    return send(res, 200, { reply: await aiText(msgs, { json: !!b.json }) });
  }
  if (p === '/api/ai/image' && m === 'POST') {
    if (!AI) return send(res, 400, { error: 'Генерация обложек не подключена: добавьте ключ Gemini или OpenAI в настройки сервера.' });
    const b = await readBody(req, 2e4);
    const prompt = `Обложка для статьи в блоге о поступлении в университеты Китая. Тема: «${plain(b.prompt, 300)}». Светлая, современная иллюстрация в мягких тонах, без текста и букв на картинке, без логотипов.`;
    return send(res, 200, { image: await aiImage(prompt) });
  }
  return send(res, 404, { error: 'Не найдено' });
}

// ---------- сервер
const ADMIN_DIR = path.join(__dirname, 'public');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/data/articles.json') return serveFile(res, PUBLIC_DIR, 'articles.json', 'no-cache');
    if (url.pathname === '/data/site-texts.js') {
      const h = { 'Content-Type': 'application/javascript; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', ETag: textsTag };
      if (req.headers['if-none-match'] === textsTag) { res.writeHead(304, h); return res.end(); }
      res.writeHead(200, h); return res.end(textsJs);
    }
    if (url.pathname.startsWith('/uploads/')) return serveFile(res, UPLOAD_DIR, decodeURIComponent(url.pathname.slice(9)), 'public, max-age=31536000, immutable');
    if (url.pathname === '/admin') { res.writeHead(301, { Location: '/admin/' }); return res.end(); }
    if (url.pathname.startsWith('/admin/')) {
      const rel = decodeURIComponent(url.pathname.slice(7)) || 'index.html';
      return serveFile(res, ADMIN_DIR, rel, 'no-cache');
    }
    // для проверки на своём компьютере: отдаём и сам сайт (на сервере сайт отдаёт Caddy)
    if (env.SERVE_SITE === '1') {
      const rel = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      if (!/^(admin|\.git)/.test(rel)) return serveFile(res, SITE_DIR, rel, 'no-cache');
    }
    send(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    send(res, e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message || 'Ошибка сервера' });
  }
});
if (process.argv.includes('--check')) {
  // node admin/server.js --check — проверка ИИ, Telegram и CRM из консоли сервера (--image — ещё и нарисовать пробную картинку)
  checkConnections(true).then(r => {
    const L = (ok, t) => console.log((ok ? '  ✓ ' : '  ✗ ') + t);
    console.log(r.ai.name + ' (текст), модель ' + r.ai.model + ':');
    if (!r.ai.on) L(false, 'не подключён: пустые GEMINI_API_KEY и OPENAI_API_KEY'); else if (r.ai.ok) L(true, 'работает, ответ: «' + r.ai.sample + '»'); else L(false, r.ai.error);
    console.log(r.ai.name + ' (обложки), модель ' + r.ai.imageModel + ':');
    if (!r.ai.on) L(false, 'не подключён'); else if (r.ai.imageOk) L(true, r.ai.imageTried ? 'пробная картинка нарисована' : r.ai.name === 'Gemini' ? 'модель доступна (нарисовать пробную картинку: добавьте --image)' : 'модель доступна'); else L(false, r.ai.imageError);
    console.log('Telegram:');
    if (!r.telegram.on) L(false, 'не подключён: пустой TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID'); else if (r.telegram.ok) L(true, `бот ${r.telegram.bot} может публиковать в «${r.telegram.title}»`); else L(false, r.telegram.error);
    console.log('CRM (заявки с сайта):');
    let q = []; try { q = JSON.parse(fs.readFileSync(CRM_QUEUE, 'utf8')); } catch {}
    if (!CRM_URL) L(false, 'не подключена: пустой CRM_URL' + (q.length ? ` — в очереди ждут ${q.length} заявок` : ''));
    else { L(true, 'адрес: ' + CRM_URL + (CRM_TOKEN ? ' (с ключом)' : ' (без ключа)')); L(!q.length, q.length ? `не доставлено ${q.length} заявок, последняя попытка: ${q[0].attempts || 0} раз(а)` : 'очередь пуста — все заявки доставлены'); }
    console.log('  Проверочная заявка в CRM: node admin/server.js --crm-test');
    process.exit(0);
  });
} else if (process.argv.includes('--crm-test')) {
  // node admin/server.js --crm-test — отправить в CRM одну проверочную заявку
  if (!CRM_URL) { console.log('Укажите CRM_URL в /etc/beengo-admin.env'); process.exit(1); }
  const l = cleanLead({ form: 'lead', name: 'ПРОВЕРКА связи сайта с CRM', phone: '+86 130 7304 4160', message: 'Это проверочная заявка, её можно удалить.' });
  l.test = true;
  postCrm(l).then(() => { console.log('  ✓ CRM приняла проверочную заявку ' + l.id); process.exit(0); }, e => { console.log('  ✗ ' + e.message); process.exit(1); });
} else {
  initStore().then(() => server.listen(PORT, HOST, () => console.log(`Админка Beengo: http://${HOST}:${PORT}/admin/  (данные: ${DATA_DIR})`)));
}
