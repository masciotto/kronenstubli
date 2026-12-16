/* ============================================================
   app.js – Logica dell'applicazione KRONENSTÜBLI
   - Routing hash (#/, #/dish/:id, #/ing/:dish/:ing, #/order, …)
   - Ruoli: guest / staff / admin (login chef)
   - Semaforo ingredienti, controlli giornalieri, note chat
   - Persistenza in localStorage, export CSV, backup JSON
   ============================================================ */

'use strict';

const STORE_KEY = 'kronenstubli_v1';

/* ============================================================
   1. STATO E PERSISTENZA
   ============================================================ */

const APP = {
  lang: 'it',
  role: 'staff',          // 'guest' | 'staff' | 'admin'
  editMode: false,        // banner "modalità modifica" (solo admin)
  settings: null,
  menus: [],
  dishes: [],
  generalNotes: [],
  dailyNotes: [],
  checks: { date: null, items: {} },
  route: { name: 'home', params: {} },
  search: '',
  orderOnlyProblems: true,
};
window.APP = APP;

function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }

/** Carica lo stato da localStorage (o dai dati seed la prima volta). */
function loadState() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { saved = null; }

  if (saved && saved.settings) {
    APP.settings = saved.settings;
    APP.menus = saved.menus || clone(SEED.menus);
    APP.dishes = saved.dishes || clone(SEED.dishes);
    APP.generalNotes = saved.generalNotes || [];
    APP.dailyNotes = saved.dailyNotes || [];
    APP.checks = saved.checks || { date: null, items: {} };
    APP.lang = saved.lang || saved.settings.lang || 'it';

    // Migrazione seed: aggiorna i piatti/menu ai nuovi dati seed
    // (mantiene le note, i piatti creati dall'admin e le impostazioni)
    const sv = saved.seedVersion || 1;
    if (sv < SEED.version) {
      const seedDishes = clone(SEED.dishes);
      const seedIds = new Set(seedDishes.map((d) => d.id));
      const customDishes = APP.dishes.filter((d) => !seedIds.has(d.id));
      APP.dishes = seedDishes.map((sd) => {
        const old = APP.dishes.find((d) => d.id === sd.id);
        if (old && old.notes && old.notes.length) sd.notes = old.notes;
        return sd;
      }).concat(customDishes);

      const seedMenuIds = new Set(SEED.menus.map((m) => m.id));
      APP.menus = clone(SEED.menus).concat(APP.menus.filter((m) => !seedMenuIds.has(m.id)));

      APP.seedVersion = SEED.version;
      save();
    } else {
      APP.seedVersion = SEED.version;
    }
  } else {
    APP.settings = clone(SEED.settings);
    APP.menus = clone(SEED.menus);
    APP.dishes = clone(SEED.dishes);
    APP.generalNotes = clone(SEED.generalNotes);
    APP.dailyNotes = [];
    APP.checks = { date: null, items: {} };
    APP.lang = APP.settings.lang || 'it';
    APP.seedVersion = SEED.version;
  }

  // I controlli giornalieri si azzerano ogni giorno
  if (APP.checks.date !== todayISO()) APP.checks = { date: todayISO(), items: {} };

  // Con PIN attivo si parte come ospite (sola visualizzazione), altrimenti staff
  APP.role = (APP.settings.requireStaffPin && APP.settings.staffPin) ? 'guest' : 'staff';
}

/** Salva lo stato corrente (gestisce l'eventuale spazio esaurito). */
function save() {
  APP.settings.lang = APP.lang;
  const payload = JSON.stringify({
    settings: APP.settings, menus: APP.menus, dishes: APP.dishes,
    generalNotes: APP.generalNotes, dailyNotes: APP.dailyNotes,
    checks: APP.checks, lang: APP.lang, seedVersion: APP.seedVersion || SEED.version,
  });
  try {
    localStorage.setItem(STORE_KEY, payload);
  } catch (e) {
    toast(t('common.savedToast') + ' — spazio esaurito!', true);
  }
}

/* ============================================================
   2. UTILITY
   ============================================================ */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Testo multilingue: oggetto {it,de,en} o stringa semplice. */
function txt(v) { return typeof v === 'string' ? v : tl(v, APP.lang); }

function uid(p) { return (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function fmtDate(iso) {
  if (!iso) return t('ing.noExpiry');
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Semaforo automatico della quantità:
 *   Verde  ≥ 10  ·  Arancione 5–9  ·  Rosso < 5
 * (uno stato scaduto forza sempre il rosso)
 */
function trafficOf(qty) {
  const q = Number(qty);
  if (!isFinite(q) || q >= 10) return 'ok';
  if (q >= 5) return 'warn';
  return 'crit';
}

function isExpired(iso) { return !!iso && iso < todayISO(); }

/** Chiave i18n per uno stato del semaforo (ok→verde, warn→arancione, crit→rosso). */
const STATUS_KEY = { ok: 'status.green', warn: 'status.orange', crit: 'status.red' };

/** Etichetta tradotta dello stato (con evidenza "scaduto"). */
function statusText(st, expired) {
  return expired ? t('status.expired') : t(STATUS_KEY[st] || 'status.green');
}

function ingStatus(ing) { return isExpired(ing.expiry) ? 'crit' : trafficOf(ing.qty); }

function statusRank(s) { return s === 'crit' ? 2 : s === 'warn' ? 1 : 0; }

/** Stato complessivo di un piatto (peggiore tra gli ingredienti). */
function dishStatus(dish) {
  let worst = 'ok';
  (dish.ingredients || []).forEach((i) => {
    if (statusRank(ingStatus(i)) > statusRank(worst)) worst = ingStatus(i);
  });
  return worst;
}

/** Conteggi per semaforo. */
function statusCounts(dish) {
  const c = { ok: 0, warn: 0, crit: 0 };
  (dish.ingredients || []).forEach((i) => c[ingStatus(i)]++);
  return c;
}

function allCounts() {
  const c = { ok: 0, warn: 0, crit: 0, dishes: APP.dishes.length };
  APP.dishes.forEach((d) => {
    const s = statusCounts(d);
    c.ok += s.ok; c.warn += s.warn; c.crit += s.crit;
  });
  return c;
}

function toast(msg, isError) {
  const zone = document.getElementById('toast-zone');
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  zone.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/* ---------- Modal ---------- */
let modalOnClose = null;

function openModal(title, bodyHTML, actionsHTML, onClose) {
  const root = document.getElementById('modal-root');
  modalOnClose = onClose || null;
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="modal-head">
          <h2>${esc(title)}</h2>
          <button class="icon-btn" type="button" data-close>✕</button>
        </div>
        <div class="modal-body">${bodyHTML}</div>
        ${actionsHTML ? `<div class="modal-body modal-actions">${actionsHTML}</div>` : ''}
      </div>
    </div>`;
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  root.querySelector('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  return root;
}

function closeModal() {
  document.getElementById('modal-root').innerHTML = '';
  if (modalOnClose) { const f = modalOnClose; modalOnClose = null; f(); }
}

function confirmModal(message, onYes) {
  openModal(t('common.confirm'), `<p class="text">${esc(message)}</p>`,
    `<button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
     <button class="btn btn-danger" id="confirm-yes">${t('common.yes')}</button>`);
  document.getElementById('confirm-yes').addEventListener('click', () => { closeModal(); onYes(); });
}

/* ============================================================
   3. CHROME (header, subbar, banner, tabbar)
   ============================================================ */

function renderChrome() {
  document.documentElement.lang = APP.lang;
  document.getElementById('logo-tagline').textContent = t('app.tagline');

  // Bottone indietro
  const back = document.getElementById('btn-back');
  back.hidden = APP.route.name === 'home';
  back.onclick = () => { location.hash = '#/'; };

  // Bottone login / logout
  const loginBtn = document.getElementById('btn-login');
  if (APP.role === 'admin') {
    loginBtn.textContent = '⎋';
    loginBtn.title = t('nav.logout');
    loginBtn.onclick = () => {
      APP.role = APP.settings.requireStaffPin && APP.settings.staffPin ? 'guest' : 'staff';
      APP.editMode = false;
      render(); toast(t('nav.logout'));
    };
  } else {
    loginBtn.textContent = '🔑';
    loginBtn.title = t('nav.login');
    loginBtn.onclick = openLogin;
  }

  // Subbar: ruolo + modalità modifica + lingua
  const roleLabel = APP.role === 'admin' ? t('role.admin') : APP.role === 'staff' ? t('role.staff') : t('role.guest');
  const roleIcon = APP.role === 'admin' ? '👨‍🍳' : APP.role === 'staff' ? '🍽️' : '👀';
  let sub = `
    <div class="subbar-inner">
      <div class="row" style="gap:.4rem">
        <span class="role-pill ${APP.role === 'admin' ? 'admin' : ''}">${roleIcon} ${esc(roleLabel)}</span>
        ${APP.role === 'guest' ? `<button class="btn btn-sm btn-outline" id="btn-staff">${t('role.staff')}</button>` : ''}
        ${APP.role === 'admin' ? `
          <button class="btn btn-sm ${APP.editMode ? 'btn-gold' : 'btn-outline'}" id="btn-editmode">
            ✎ ${t('edit.toggle')} · ${APP.editMode ? t('edit.on') : t('edit.off')}
          </button>` : ''}
      </div>
      <div class="lang-switch" role="group" aria-label="${t('settings.language')}">
        ${['it', 'de', 'en'].map((l) => `<button type="button" data-lang="${l}" class="${APP.lang === l ? 'active' : ''}">${l.toUpperCase()}</button>`).join('')}
      </div>
    </div>`;
  document.getElementById('subbar').innerHTML = sub;

  document.querySelectorAll('#subbar [data-lang]').forEach((b) => {
    b.addEventListener('click', () => { APP.lang = b.dataset.lang; save(); render(); });
  });
  const em = document.getElementById('btn-editmode');
  if (em) em.addEventListener('click', () => { APP.editMode = !APP.editMode; render(); });
  const st = document.getElementById('btn-staff');
  if (st) st.addEventListener('click', openStaffPin);

  // Banner modalità modifica
  const banner = document.getElementById('edit-banner');
  banner.innerHTML = (APP.role === 'admin' && APP.editMode)
    ? `<div class="edit-banner">✎ ${t('edit.banner')}
         <button class="btn" id="banner-add-dish">＋ ${t('dish.add')}</button>
         <a class="btn" href="#/admin" style="text-decoration:none">📷 ${t('admin.photos')}</a>
       </div>` : '';
  const addDish = document.getElementById('banner-add-dish');
  if (addDish) addDish.addEventListener('click', () => openDishEditor(null));

  // Tab bar
  const tabs = [
    { href: '#/', ico: '📖', label: t('nav.home') },
    { href: '#/order', ico: '🛒', label: t('nav.order') },
    { href: '#/notes', ico: '📝', label: t('nav.notes') },
    { href: '#/settings', ico: '⚙️', label: t('nav.settings') },
  ];
  const TAB_OF = {
    home: '#/', dish: '#/', ing: '#/',
    order: '#/order', notes: '#/notes',
    settings: '#/settings', admin: '#/settings',
  };
  const active = TAB_OF[APP.route.name] || '#/';
  document.getElementById('tabbar').innerHTML = tabs.map((tb) =>
    `<a href="${tb.href}" class="${tb.href === active ? 'active' : ''}">
       <span class="ico">${tb.ico}</span><span>${esc(tb.label)}</span></a>`).join('');
}

/* ============================================================
   4. ROUTING
   ============================================================ */

function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const parts = h.split('/').filter(Boolean);
  if (!parts.length) return { name: 'home', params: {} };
  if (parts[0] === 'dish') return { name: 'dish', params: { id: parts[1] } };
  if (parts[0] === 'ing') return { name: 'ing', params: { dish: parts[1], ing: parts[2] } };
  if (['order', 'notes', 'settings', 'admin'].includes(parts[0])) return { name: parts[0], params: {} };
  return { name: 'home', params: {} };
}

function render() {
  APP.route = parseRoute();
  renderChrome();
  const main = document.getElementById('app-main');
  switch (APP.route.name) {
    case 'dish': main.innerHTML = viewDish(APP.route.params.id); afterDish(); break;
    case 'ing': main.innerHTML = viewIngredient(APP.route.params.dish, APP.route.params.ing); afterIngredient(); break;
    case 'order': main.innerHTML = viewOrder(); afterOrder(); break;
    case 'notes': main.innerHTML = viewNotes(); afterNotes(); break;
    case 'settings': main.innerHTML = viewSettings(); afterSettings(); break;
    case 'admin': main.innerHTML = viewAdmin(); afterAdmin(); break;
    default: main.innerHTML = viewHome(); afterHome();
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', render);

/* ============================================================
   5. VISTA – HOME / DASHBOARD
   ============================================================ */

function dishCard(dish) {
  const st = dishStatus(dish);
  const c = statusCounts(dish);
  const problems = c.warn + c.crit;
  const badge = problems
    ? `<span class="status-badge ${st}" title="${esc(statusText(st, false))}">${problems}</span>`
    : `<span class="status-badge ok" title="${esc(t('status.okAll'))}">✓</span>`;
  const alerts = [];
  if (c.crit) alerts.push(`<span class="mini-alert crit">${c.crit} ${statusText('crit', false)}</span>`);
  if (c.warn) alerts.push(`<span class="mini-alert warn">${c.warn} ${statusText('warn', false)}</span>`);
  if (!problems) alerts.push(`<span class="mini-alert ok">${statusText('ok', false)}</span>`);

  const canEdit = APP.role === 'admin' && APP.editMode;
  return `
    <article class="dish-card">
      <button class="photo" data-open-dish="${dish.id}" aria-label="${esc(txt(dish.name))}">
        ${dish.photo ? `<img src="${esc(dish.photo)}" alt="${esc(txt(dish.name))}" loading="lazy"
             onerror="this.style.display='none'">` : ''}
        ${badge}
      </button>
      <div class="body">
        <h3><a href="#/dish/${dish.id}" style="text-decoration:none;color:inherit">${esc(txt(dish.name))}</a></h3>
        <div class="subtitle">${esc(txt(dish.subtitle))}</div>
        ${dish.price ? `<div class="dish-price">${esc(txt(dish.price))}</div>` : ''}
        <div class="mini-alerts">${alerts.join('')}</div>
        ${canEdit ? `<div class="row mt"><button class="btn btn-sm btn-outline" data-edit-dish="${dish.id}">✎ ${t('common.edit')}</button></div>` : ''}
      </div>
    </article>`;
}

function viewHome() {
  const counts = allCounts();
  const q = APP.search.trim().toLowerCase();
  const match = (d) => !q || txt(d.name).toLowerCase().includes(q) || txt(d.subtitle).toLowerCase().includes(q);

  const sections = APP.menus.map((m) => {
    const dishes = APP.dishes.filter((d) => d.menu === m.id && match(d))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!dishes.length && q) return '';
    return `
      <section class="menu-section">
        <div class="menu-title">
          <div>
            <h2>${esc(txt(m.name))}</h2>
            <span class="count">${dishes.length} ${t('home.dishes')}</span>
          </div>
          ${m.price != null ? `<span class="price">${m.price} CHF</span>` : ''}
        </div>
        <div class="dish-grid">${dishes.map(dishCard).join('') || `<p class="muted">${t('home.empty')}</p>`}</div>
      </section>`;
  }).join('');

  return `
    <div class="page-head">
      <h1>${t('nav.dashboard')}</h1>
      <p class="lead">${t('home.alerts')} · ${t('status.legend')}</p>
    </div>
    <div class="alert-strip">
      <span class="alert-chip ok"><span class="dot"></span>${counts.ok} ${t('status.green')}</span>
      <span class="alert-chip warn"><span class="dot"></span>${counts.warn} ${t('status.orange')}</span>
      <span class="alert-chip crit"><span class="dot"></span>${counts.crit} ${t('status.red')}</span>
    </div>
    <div class="row mb no-print">
      <input class="grow" id="search-input" type="search" placeholder="${t('common.search')}"
             value="${esc(APP.search)}" style="min-height:48px;border:1.5px solid var(--line);border-radius:12px;padding:.6rem .9rem;background:#fff">
      ${APP.role === 'admin' && APP.editMode ? `<button class="btn btn-primary" id="btn-add-dish">＋ ${t('dish.add')}</button>` : ''}
    </div>
    ${sections}
    <p class="lead center mt">${esc(t('app.title'))} · ${esc(t('app.subtitle'))}</p>`;
}

function afterHome() {
  document.querySelectorAll('[data-open-dish]').forEach((b) =>
    b.addEventListener('click', () => { location.hash = '#/dish/' + b.dataset.openDish; }));
  document.querySelectorAll('[data-edit-dish]').forEach((b) =>
    b.addEventListener('click', () => openDishEditor(b.dataset.editDish)));
  const add = document.getElementById('btn-add-dish');
  if (add) add.addEventListener('click', () => openDishEditor(null));
  const search = document.getElementById('search-input');
  if (search) search.addEventListener('input', () => {
    APP.search = search.value;
    const pos = search.selectionStart;
    render();
    const s2 = document.getElementById('search-input');
    if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); }
  });
}

/* ============================================================
   6. VISTA – DETTAGLIO PIATTO
   ============================================================ */

function ingRow(dish, ing) {
  const st = ingStatus(ing);
  const checked = !!APP.checks.items['ing:' + dish.id + ':' + ing.id];
  const late = isExpired(ing.expiry);
  const statusLabel = statusText(st, late);
  const canEdit = APP.role === 'admin' && APP.editMode;
  const thumb = ing.photo
    ? `<span class="ing-thumb"><img src="${esc(ing.photo)}" alt=""></span>`
    : (canEdit ? `<span class="ing-thumb empty">📷</span>` : '');
  return `
    <li class="ing-row ${st} ${checked ? 'checked' : ''}">
      <button class="ing-check" data-toggle-ing="${ing.id}" aria-label="${t('ing.checked')}"
              aria-pressed="${checked}">
        <span class="box">✓</span>
      </button>
      <button class="ing-main" data-open-ing="${ing.id}">
        <span class="ing-name">${thumb}${esc(txt(ing.name))}</span>
        <span class="ing-meta">
          <span class="ing-qty">${ing.qty}</span>
          <span class="ing-unit">${esc(ing.unit)}</span>
          <span class="traffic ${st}">${statusLabel}</span>
          <span class="ing-expiry ${late ? 'late' : ''}">⏳ ${fmtDate(ing.expiry)}</span>
        </span>
      </button>
      <span class="ing-side">
        <button class="btn btn-sm btn-ghost" data-qty="${ing.id}" title="${t('ing.qty')}">✏️</button>
        ${APP.role === 'admin' && APP.editMode ? `<button class="btn btn-sm btn-ghost" data-del-ing="${ing.id}" title="${t('ing.remove')}">🗑️</button>` : ''}
      </span>
    </li>`;
}

function notesBlock(kind, notes) {
  const list = (notes || []).map((n) => {
    const mine = n.author === (APP.role === 'admin' ? APP.settings.adminUser : 'Staff');
    return `
      <div class="note ${mine ? 'mine' : ''}">
        <div class="meta"><span>${esc(n.author || '—')}</span><span>${fmtDateTime(n.ts)}</span></div>
        <div class="text">${esc(txt(n.text))}</div>
      </div>`;
  }).join('');
  return `
    <div class="notes-list" id="notes-list">${list || `<p class="muted small">${t('notes.empty')}</p>`}</div>
    <form class="note-form" id="note-form" data-kind="${kind}">
      <textarea id="note-input" placeholder="${t('dish.notesPlaceholder')}" required></textarea>
      <button class="btn btn-primary" type="submit">${t('dish.send')} ➤</button>
    </form>`;
}

function viewDish(id) {
  const dish = APP.dishes.find((d) => d.id === id);
  if (!dish) return `<p>${t('home.empty')}</p>`;
  const c = statusCounts(dish);
  const st = dishStatus(dish);
  const menu = APP.menus.find((m) => m.id === dish.menu);
  const canEdit = APP.role === 'admin' && APP.editMode;
  const canStaff = APP.role === 'staff' || APP.role === 'admin';

  const checks = (dish.checks || []).map((chk) => {
    const done = !!APP.checks.items['chk:' + dish.id + ':' + chk.id];
    return `<li><button class="check-item ${done ? 'done' : ''}" data-toggle-chk="${chk.id}"
      ${canStaff ? '' : 'disabled'}>
      <span class="box">✓</span><span>${esc(txt(chk.label))}</span></button></li>`;
  }).join('');

  return `
    <div class="dish-hero ${dish.photo ? '' : 'no-photo'}">
      ${dish.photo ? `<img src="${esc(dish.photo)}" alt="${esc(txt(dish.name))}"
           onerror="this.parentElement.classList.add('no-photo')">` : ''}
      <div class="hero-caption">
        <div class="subtitle">${esc(menu ? txt(menu.name) : '')}</div>
        <h1>${esc(txt(dish.name))}</h1>
        <div class="subtitle">${esc(txt(dish.subtitle))}</div>
        ${dish.price ? `<div class="dish-price">${esc(txt(dish.price))}</div>` : ''}
      </div>
    </div>

    <div class="row between mt">
      <a class="back-link" href="#/">‹ ${t('nav.back')}</a>
      <div class="row" style="gap:.4rem">
        <span class="traffic ${st}">${statusText(st, false)} · ${c.ok}✓ ${c.warn}! ${c.crit}✕</span>
        ${canEdit ? `<button class="btn btn-sm btn-outline" id="btn-edit-dish">✎ ${t('dish.edit')}</button>` : ''}
      </div>
    </div>

    <section class="section-card">
      <h2>🥗 ${t('dish.ingredients')} <span class="badge-soft">${dish.ingredients.length}</span></h2>
      <ul class="ing-list">${dish.ingredients.map((i) => ingRow(dish, i)).join('')}</ul>
      <div class="legend">
        <span><i style="background:var(--ok)"></i> ≥ 10</span>
        <span><i style="background:var(--warn)"></i> 5–9</span>
        <span><i style="background:var(--crit)"></i> &lt; 5 / scaduto</span>
      </div>
      ${canEdit ? `<button class="btn btn-outline btn-block mt" id="btn-add-ing">＋ ${t('ing.add')}</button>` : ''}
    </section>

    <section class="section-card">
      <h2>👨‍🍳 ${t('dish.recipe')}</h2>
      <p class="text">${esc(txt(dish.description))}</p>
    </section>

    <section class="section-card">
      <h2>🍽️ ${t('dish.plating')}</h2>
      <p class="text">${esc(txt(dish.plating))}</p>
    </section>

    <section class="section-card">
      <h2>✅ ${t('dish.dailyChecks')} <span class="badge-soft">${t('common.today')}</span></h2>
      <ul class="check-list">${checks || `<li class="muted small">${t('home.empty')}</li>`}</ul>
    </section>

    <section class="section-card">
      <h2>💬 ${t('dish.notes')}</h2>
      ${notesBlock('dish:' + dish.id, dish.notes)}
    </section>`;
}

function afterDish() {
  const dish = APP.dishes.find((d) => d.id === APP.route.params.id);
  if (!dish) return;

  document.querySelectorAll('[data-open-ing]').forEach((b) =>
    b.addEventListener('click', () => { location.hash = '#/ing/' + dish.id + '/' + b.dataset.openIng; }));

  document.querySelectorAll('[data-toggle-ing]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = 'ing:' + dish.id + ':' + b.dataset.toggleIng;
      APP.checks.items[key] = !APP.checks.items[key];
      save(); render();
    }));

  document.querySelectorAll('[data-toggle-chk]').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.disabled) return;
      const key = 'chk:' + dish.id + ':' + b.dataset.toggleChk;
      APP.checks.items[key] = !APP.checks.items[key];
      save(); render();
    }));

  document.querySelectorAll('[data-qty]').forEach((b) =>
    b.addEventListener('click', () => openQtyEditor(dish, b.dataset.qty)));

  document.querySelectorAll('[data-del-ing]').forEach((b) =>
    b.addEventListener('click', () => {
      confirmModal(t('ing.removeConfirm'), () => {
        dish.ingredients = dish.ingredients.filter((i) => i.id !== b.dataset.delIng);
        save(); render(); toast(t('common.savedToast'));
      });
    }));

  const ed = document.getElementById('btn-edit-dish');
  if (ed) ed.addEventListener('click', () => openDishEditor(dish.id));
  const ai = document.getElementById('btn-add-ing');
  if (ai) ai.addEventListener('click', () => openIngredientEditor(dish, null));

  bindNoteForm(dish);
}

function bindNoteForm(dish) {
  const form = document.getElementById('note-form');
  if (!form) return;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('note-input');
    const text = input.value.trim();
    if (!text) return;
    if (APP.role === 'guest') { toast(t('auth.pinTitle'), true); return; }
    const author = APP.role === 'admin' ? (APP.settings.adminUser || 'Chef') : 'Staff';
    const note = { id: uid('n'), author, ts: Date.now(), text };
    if (form.dataset.kind === 'general') APP.generalNotes.push(note);
    else if (form.dataset.kind === 'daily') APP.dailyNotes.push(note);
    else {
      dish.notes = dish.notes || [];
      dish.notes.push(note);
    }
    save(); render();
    toast(t('common.savedToast'));
  });
}

/* ============================================================
   7. VISTA – DETTAGLIO INGREDIENTE
   ============================================================ */

function viewIngredient(dishId, ingId) {
  const dish = APP.dishes.find((d) => d.id === dishId);
  const ing = dish && dish.ingredients.find((i) => i.id === ingId);
  if (!ing) return `<p>${t('home.empty')}</p>`;
  const st = ingStatus(ing);
  const late = isExpired(ing.expiry);
  const canEdit = APP.role === 'admin' && APP.editMode;
  const canStaff = APP.role === 'staff' || APP.role === 'admin';

  return `
    <a class="back-link" href="#/dish/${dish.id}">‹ ${esc(txt(dish.name))}</a>
    <div class="page-head mt">
      <h1>${esc(txt(ing.name))}</h1>
      <div class="row">
        <span class="ing-qty" style="font-size:1.2rem">${ing.qty} ${esc(ing.unit)}</span>
        <span class="traffic ${st}">${statusText(st, late)}</span>
        <span class="ing-expiry ${late ? 'late' : ''}">⏳ ${t('ing.expiry')}: ${fmtDate(ing.expiry)}</span>
      </div>
      <p class="lead">${t('dish.prepFor')}: ${esc(txt(dish.name))}</p>
    </div>

    <section class="section-card">
      <h2>📷 ${t('ing.photo')}</h2>
      <div class="ing-photo-box">
        ${ing.photo
          ? `<img class="ing-photo" src="${esc(ing.photo)}" alt="${esc(txt(ing.name))}"
               onerror="this.style.display='none'">`
          : `<span class="ing-photo empty">📷</span>`}
        <div class="ing-photo-side">
          ${ing.photo ? '' : `<p class="muted small">${t('ing.photoHint')}</p>`}
          <div class="row">
            ${canEdit ? `
              <label class="btn btn-outline btn-sm" style="cursor:pointer">
                📷 ${t('ing.uploadPhoto')}
                <input type="file" id="ing-photo-input" accept="image/*" hidden>
              </label>` : ''}
            ${canEdit && ing.photo ? `<button class="btn btn-ghost btn-sm" id="ing-photo-del">${t('common.remove')}</button>` : ''}
            ${!ing.photo && !canEdit ? `<span class="muted small">${t('dish.noPhoto')}</span>` : ''}
          </div>
        </div>
      </div>
    </section>

    ${canStaff ? `<button class="btn btn-primary btn-block mb" id="btn-edit-qty">✏️ ${t('ing.qty')}</button>` : ''}

    <div class="ing-detail-grid">
      <div class="process-block">
        <h3>🔪 ${t('ing.prep')}</h3>
        <p>${esc(txt(ing.prep))}</p>
      </div>
      <div class="process-block">
        <h3>🔥 ${t('ing.cook')}</h3>
        <p>${esc(txt(ing.cook))}</p>
      </div>
      <div class="process-block">
        <h3>🍽️ ${t('ing.plating')}</h3>
        <p>${esc(txt(ing.plating))}</p>
      </div>
    </div>

    ${canEdit ? `
      <div class="row mt">
        <button class="btn btn-outline grow" id="btn-edit-ing">✎ ${t('common.edit')}</button>
        <button class="btn btn-danger" id="btn-del-ing">🗑️ ${t('ing.remove')}</button>
      </div>` : ''}`;
}

function afterIngredient() {
  const dish = APP.dishes.find((d) => d.id === APP.route.params.dish);
  if (!dish) return;
  const ing = dish.ingredients.find((i) => i.id === APP.route.params.ing);
  if (!ing) return;

  const eq = document.getElementById('btn-edit-qty');
  if (eq) eq.addEventListener('click', () => openQtyEditor(dish, ing.id));
  const ee = document.getElementById('btn-edit-ing');
  if (ee) ee.addEventListener('click', () => openIngredientEditor(dish, ing.id));

  // Foto ingrediente (solo admin in modalità modifica)
  const photoInput = document.getElementById('ing-photo-input');
  if (photoInput) photoInput.addEventListener('change', async () => {
    if (!photoInput.files[0]) return;
    try {
      ing.photo = await compressImage(photoInput.files[0], 600);
      save(); render(); toast(t('common.savedToast'));
    } catch (e) { toast('Error', true); }
  });
  const photoDel = document.getElementById('ing-photo-del');
  if (photoDel) photoDel.addEventListener('click', () =>
    confirmModal(t('ing.removeConfirm'), () => {
      ing.photo = '';
      save(); render(); toast(t('common.savedToast'));
    }));

  const de = document.getElementById('btn-del-ing');
  if (de) de.addEventListener('click', () => confirmModal(t('ing.removeConfirm'), () => {
    dish.ingredients = dish.ingredients.filter((i) => i.id !== ing.id);
    save(); location.hash = '#/dish/' + dish.id; toast(t('common.savedToast'));
  }));
}

/* ============================================================
   8. EDITORE VELOCE QUANTITÀ (staff + admin)
   ============================================================ */

function openQtyEditor(dish, ingId) {
  const ing = dish.ingredients.find((i) => i.id === ingId);
  if (!ing) return;
  if (APP.role === 'guest') { toast(t('auth.pinTitle'), true); return; }
  openModal(t('ing.qty') + ' · ' + txt(ing.name), `
    <div class="form-grid">
      <div class="field">
        <label>${t('ing.qty')}</label>
        <input type="number" step="any" min="0" id="q-qty" value="${ing.qty}">
      </div>
      <div class="field">
        <label>${t('ing.unit')}</label>
        <input type="text" id="q-unit" value="${esc(ing.unit)}" list="unit-list">
        <datalist id="unit-list">
          <option>g</option><option>kg</option><option>ml</option><option>l</option>
          <option>pz</option><option>batt</option><option>mazzetto</option>
        </datalist>
      </div>
      <div class="field">
        <label>${t('ing.expiry')}</label>
        <input type="date" id="q-exp" value="${esc(ing.expiry || '')}">
      </div>
    </div>`,
    `<button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
     <button class="btn btn-primary" id="q-save">${t('common.save')}</button>`);
  document.getElementById('q-save').addEventListener('click', () => {
    ing.qty = Number(document.getElementById('q-qty').value) || 0;
    ing.unit = document.getElementById('q-unit').value.trim() || ing.unit;
    ing.expiry = document.getElementById('q-exp').value || null;
    save(); closeModal(); render(); toast(t('common.savedToast'));
  });
}

/* ============================================================
   9. EDITORE PIATTO (solo admin, modalità modifica)
   ============================================================ */

function langSections(prefix, values) {
  return ['it', 'de', 'en'].map((l) => `
    <fieldset style="border:1px solid var(--line);border-radius:10px;padding:.6rem;margin:0">
      <legend class="badge-soft">${l.toUpperCase()}</legend>
      <div class="form-grid">
        <div class="field"><label>${t('field.name')}</label>
          <input data-lang="${l}" data-key="${prefix}Name" value="${esc(values.name[l] || '')}"></div>
        <div class="field"><label>${t('field.subtitle')}</label>
          <input data-lang="${l}" data-key="${prefix}Subtitle" value="${esc(values.subtitle[l] || '')}"></div>
        <div class="field"><label>${t('field.description')}</label>
          <textarea data-lang="${l}" data-key="${prefix}Description">${esc(values.description[l] || '')}</textarea></div>
        <div class="field"><label>${t('field.plating')}</label>
          <textarea data-lang="${l}" data-key="${prefix}Plating">${esc(values.plating[l] || '')}</textarea></div>
      </div>
    </fieldset>`).join('');
}

function openDishEditor(dishId) {
  if (APP.role !== 'admin' || !APP.editMode) return;
  const isNew = !dishId;
  const dish = isNew
    ? { id: uid('d'), menu: APP.menus[0].id, order: APP.dishes.length + 1, photo: '',
        name: { it: '', de: '', en: '' }, subtitle: { it: '', de: '', en: '' },
        description: { it: '', de: '', en: '' }, plating: { it: '', de: '', en: '' },
        ingredients: [], checks: [], notes: [] }
    : APP.dishes.find((d) => d.id === dishId);
  if (!dish) return;

  const body = `
    <div class="form-grid two">
      <div class="field">
        <label>${t('field.menu')}</label>
        <select id="d-menu">${APP.menus.map((m) =>
          `<option value="${m.id}" ${dish.menu === m.id ? 'selected' : ''}>${esc(txt(m.name))}</option>`).join('')}</select>
      </div>
      <div class="field">
        <label>${t('field.order')}</label>
        <input type="number" id="d-order" min="1" value="${dish.order || 1}">
      </div>
    </div>
    ${langSections('d', dish)}
    <div class="field">
      <label>${t('dish.photo')}</label>
      <div class="row">
        ${dish.photo ? `<img src="${esc(dish.photo)}" alt="" style="width:72px;height:72px;object-fit:cover;border-radius:10px"
             onerror="this.style.display='none'">` : '<span class="muted small">—</span>'}
        <label class="btn btn-outline btn-sm" style="cursor:pointer">
          📷 ${t('dish.uploadPhoto')}
          <input type="file" id="d-photo" accept="image/*" hidden>
        </label>
        ${dish.photo && !isNew ? `<button class="btn btn-ghost btn-sm" id="d-photo-reset">${t('common.remove')}</button>` : ''}
      </div>
      <span class="hint" id="d-photo-name"></span>
    </div>`;

  const actions = `
    ${!isNew ? `<button class="btn btn-danger" id="d-delete">🗑️ ${t('dish.delete')}</button>` : ''}
    <span class="grow"></span>
    <button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
    <button class="btn btn-primary" id="d-save">${t('common.save')}</button>`;

  openModal(isNew ? t('dish.add') : t('dish.edit'), body, actions);

  let newPhoto = dish.photo;
  const fileInput = document.getElementById('d-photo');
  fileInput.addEventListener('change', async () => {
    if (!fileInput.files[0]) return;
    try {
      newPhoto = await compressImage(fileInput.files[0]);
      document.getElementById('d-photo-name').textContent = fileInput.files[0].name;
      toast(t('common.savedToast'));
    } catch (e) { toast('Error', true); }
  });
  const resetPhoto = document.getElementById('d-photo-reset');
  if (resetPhoto) resetPhoto.addEventListener('click', () => { newPhoto = ''; toast(t('common.remove')); });

  document.getElementById('d-save').addEventListener('click', () => {
    const get = (key) => {
      const el = document.querySelector(`[data-key="${key}"]`);
      return el ? el.value.trim() : '';
    };
    const readLang = (prefix, field) => {
      const o = {};
      ['it', 'de', 'en'].forEach((l) => {
        const el = document.querySelector(`[data-key="${prefix}${field}"][data-lang="${l}"]`);
        o[l] = el ? el.value.trim() : '';
      });
      return o;
    };
    dish.menu = document.getElementById('d-menu').value;
    dish.order = Number(document.getElementById('d-order').value) || 1;
    dish.name = readLang('d', 'Name');
    dish.subtitle = readLang('d', 'Subtitle');
    dish.description = readLang('d', 'Description');
    dish.plating = readLang('d', 'Plating');
    dish.photo = newPhoto;

    if (isNew) {
      if (!dish.name.it && !dish.name.de && !dish.name.en) { toast(t('field.name') + ' ?', true); return; }
      dish.checks = [
        { id: dish.id + '-chk1', label: L('Mise en place completa', 'Mise en place vollständig', 'Mise en place complete') },
        { id: dish.id + '-chk2', label: L('Ingredienti verificati', 'Zutaten geprüft', 'Ingredients checked') },
      ];
      APP.dishes.push(dish);
    }
    save(); closeModal(); render(); toast(t('common.savedToast'));
  });

  const del = document.getElementById('d-delete');
  if (del) del.addEventListener('click', () => confirmModal(t('dish.deleteConfirm'), () => {
    APP.dishes = APP.dishes.filter((d) => d.id !== dish.id);
    save(); location.hash = '#/'; render(); toast(t('common.savedToast'));
  }));
}

/* ============================================================
   10. EDITORE INGREDIENTE (solo admin)
   ============================================================ */

function openIngredientEditor(dish, ingId) {
  if (APP.role !== 'admin' || !APP.editMode) return;
  const isNew = !ingId;
  const ing = isNew
    ? { id: uid('i'), name: { it: '', de: '', en: '' }, prep: { it: '', de: '', en: '' },
        cook: { it: '', de: '', en: '' }, plating: { it: '', de: '', en: '' },
        qty: 10, unit: 'g', expiry: null }
    : dish.ingredients.find((i) => i.id === ingId);
  if (!ing) return;

  const triple = (label, key, val, area) => `
    <fieldset style="border:1px solid var(--line);border-radius:10px;padding:.6rem;margin:0">
      <legend class="badge-soft">${esc(label)}</legend>
      <div class="form-grid">
        ${['it', 'de', 'en'].map((l) => area
          ? `<div class="field"><label>${l.toUpperCase()}</label><textarea data-key="${key}" data-lang="${l}">${esc(val[l] || '')}</textarea></div>`
          : `<div class="field"><label>${l.toUpperCase()}</label><input data-key="${key}" data-lang="${l}" value="${esc(val[l] || '')}"></div>`
        ).join('')}
      </div>
    </fieldset>`;

  const body = `
    <div class="form-grid two">
      <div class="field"><label>${t('ing.qty')}</label>
        <input type="number" step="any" min="0" id="i-qty" value="${ing.qty}"></div>
      <div class="field"><label>${t('ing.unit')}</label>
        <input type="text" id="i-unit" value="${esc(ing.unit)}"></div>
      <div class="field"><label>${t('ing.expiry')}</label>
        <input type="date" id="i-exp" value="${esc(ing.expiry || '')}"></div>
    </div>
    ${triple(t('ing.name'), 'Name', ing.name, false)}
    ${triple(t('ing.prep'), 'Prep', ing.prep, true)}
    ${triple(t('ing.cook'), 'Cook', ing.cook, true)}
    ${triple(t('ing.plating'), 'Plating', ing.plating, true)}`;

  openModal(isNew ? t('ing.add') : txt(ing.name), body,
    `${!isNew ? `<button class="btn btn-danger" id="i-delete">🗑️ ${t('ing.remove')}</button>` : ''}
     <span class="grow"></span>
     <button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
     <button class="btn btn-primary" id="i-save">${t('common.save')}</button>`);

  document.getElementById('i-save').addEventListener('click', () => {
    const read = (key) => {
      const o = {};
      ['it', 'de', 'en'].forEach((l) => {
        const el = document.querySelector(`[data-key="${key}"][data-lang="${l}"]`);
        o[l] = el ? el.value.trim() : '';
      });
      return o;
    };
    ing.name = read('Name'); ing.prep = read('Prep'); ing.cook = read('Cook'); ing.plating = read('Plating');
    ing.qty = Number(document.getElementById('i-qty').value) || 0;
    ing.unit = document.getElementById('i-unit').value.trim() || 'g';
    ing.expiry = document.getElementById('i-exp').value || null;
    if (isNew) dish.ingredients.push(ing);
    save(); closeModal(); render(); toast(t('common.savedToast'));
  });

  const del = document.getElementById('i-delete');
  if (del) del.addEventListener('click', () => confirmModal(t('ing.removeConfirm'), () => {
    dish.ingredients = dish.ingredients.filter((i) => i.id !== ing.id);
    save(); location.hash = '#/dish/' + dish.id; toast(t('common.savedToast'));
  }));
}

/** Comprime l'immagine caricata dall'amministratore (max 900px, WebP). */
function compressImage(file, maxDim) {
  const max = maxDim || 900;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        let url = canvas.toDataURL('image/webp', 0.8);
        if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', 0.82);
        resolve(url);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ============================================================
   11. VISTA – LISTA ACQUISTI / EXPORT
   ============================================================ */

function orderRows() {
  const rows = [];
  APP.dishes.forEach((d) => {
    (d.ingredients || []).forEach((i) => {
      const st = ingStatus(i);
      if (APP.orderOnlyProblems && st === 'ok') return;
      rows.push({ dish: txt(d.name), ing: txt(i.name), qty: i.qty, unit: i.unit, expiry: i.expiry, st });
    });
  });
  return rows;
}

function viewOrder() {
  const rows = orderRows();
  const statusLabel = (st) => statusText(st, false);
  return `
    <div class="page-head">
      <h1>🛒 ${t('order.title')}</h1>
      <p class="lead">${t('order.generated')}: ${fmtDate(todayISO())}</p>
    </div>
    <div class="row mb no-print">
      <label class="row" style="gap:.5rem;font-weight:600;min-height:48px;cursor:pointer">
        <input type="checkbox" id="order-filter" ${APP.orderOnlyProblems ? 'checked' : ''} style="width:22px;height:22px">
        ${t('order.onlyCritical')}
      </label>
      <span class="grow"></span>
      <button class="btn btn-primary" id="btn-csv">⬇ ${t('order.exportCsv')}</button>
      <button class="btn btn-outline" id="btn-print">🖨 ${t('order.print')}</button>
    </div>
    <div class="table-wrap">
      <table class="data">
        <thead><tr>
          <th>${t('order.dish')}</th><th>${t('order.ingredient')}</th>
          <th>${t('order.quantity')}</th><th>${t('order.unit')}</th>
          <th>${t('order.expiry')}</th><th>${t('order.status')}</th>
        </tr></thead>
        <tbody>
          ${rows.length ? rows.map((r) => `
            <tr class="${r.st}">
              <td>${esc(r.dish)}</td>
              <td><strong>${esc(r.ing)}</strong></td>
              <td>${r.qty}</td><td>${esc(r.unit)}</td>
              <td>${fmtDate(r.expiry)}</td>
              <td><span class="traffic ${r.st}">${esc(statusLabel(r.st))}</span></td>
            </tr>`).join('')
          : `<tr><td colspan="6" class="muted center">${t('order.empty')}</td></tr>`}
        </tbody>
      </table>
    </div>`;
}

function afterOrder() {
  const f = document.getElementById('order-filter');
  f.addEventListener('change', () => { APP.orderOnlyProblems = f.checked; render(); });
  document.getElementById('btn-print').addEventListener('click', () => window.print());
  document.getElementById('btn-csv').addEventListener('click', exportCSV);
}

function exportCSV() {
  const rows = orderRows();
  const head = [t('order.dish'), t('order.ingredient'), t('order.quantity'), t('order.unit'), t('order.expiry'), t('order.status')];
  const csv = [head, ...rows.map((r) => [r.dish, r.ing, r.qty, r.unit, r.expiry || '', r.st])]
    .map((line) => line.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `kronenstubli-ordini-${todayISO()}.csv`);
  toast(t('order.exportCsv'));
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ============================================================
   11b. VISTA – SEZIONE ADMIN (gestione foto piatti)
   ============================================================ */

/** Quanti piatti del menu hanno una foto. */
function menuPhotoCount(menuId) {
  return APP.dishes.filter((d) => d.menu === menuId && d.photo).length;
}

function adminPhotoCard(dish) {
  return `
    <article class="admin-card">
      <div class="admin-thumb">
        ${dish.photo
          ? `<img src="${esc(dish.photo)}" alt="${esc(txt(dish.name))}"
               onerror="this.style.display='none'">`
          : `<span class="placeholder">🍽️</span>`}
      </div>
      <div class="admin-body">
        <h3>${esc(txt(dish.name))}</h3>
        <div class="row" style="gap:.35rem">
          <label class="btn btn-outline btn-sm" style="cursor:pointer">
            📷 ${t('dish.replacePhoto')}
            <input type="file" accept="image/*" data-photo-for="${dish.id}" hidden>
          </label>
          ${dish.photo ? `<button class="btn btn-ghost btn-sm" data-photo-del="${dish.id}"
               title="${t('common.remove')}">🗑️</button>` : ''}
          <a class="btn btn-ghost btn-sm" href="#/dish/${dish.id}" title="${t('admin.open')}">›</a>
        </div>
      </div>
    </article>`;
}

function viewAdmin() {
  if (APP.role !== 'admin') {
    return `
      <div class="page-head">
        <h1>🔒 ${t('admin.restricted')}</h1>
        <p class="lead">${t('login.hint')}</p>
      </div>
      <button class="btn btn-primary" id="admin-login">🔑 ${t('admin.enter')}</button>`;
  }

  const sections = APP.menus.map((m) => {
    const dishes = APP.dishes.filter((d) => d.menu === m.id)
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!dishes.length) return '';
    return `
      <section class="section-card">
        <h2>📷 ${esc(txt(m.name))} <span class="badge-soft">${menuPhotoCount(m.id)}/${dishes.length}</span></h2>
        <div class="admin-grid">${dishes.map(adminPhotoCard).join('')}</div>
      </section>`;
  }).join('');

  return `
    <div class="page-head">
      <h1>👨‍🍳 ${t('admin.title')}</h1>
      <p class="lead">${t('admin.lead')}</p>
    </div>
    ${sections}
    <div class="row mt">
      <a class="back-link" href="#/settings">‹ ${t('nav.settings')}</a>
    </div>`;
}

function afterAdmin() {
  const login = document.getElementById('admin-login');
  if (login) login.addEventListener('click', openLogin);
  if (APP.role !== 'admin') return;

  document.querySelectorAll('[data-photo-for]').forEach((input) =>
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      const dish = APP.dishes.find((d) => d.id === input.dataset.photoFor);
      if (!dish) return;
      try {
        dish.photo = await compressImage(file);
        save(); render(); toast(t('common.savedToast'));
      } catch (e) { toast('Error', true); }
    }));

  document.querySelectorAll('[data-photo-del]').forEach((b) =>
    b.addEventListener('click', () => confirmModal(t('admin.photoDeleteConfirm'), () => {
      const dish = APP.dishes.find((d) => d.id === b.dataset.photoDel);
      if (!dish) return;
      dish.photo = '';
      save(); render(); toast(t('common.savedToast'));
    })));
}

/* ============================================================
   12. VISTA – NOTE (generali e del giorno)
   ============================================================ */

function notesList(notes) {
  if (!notes.length) return `<p class="muted small">${t('notes.empty')}</p>`;
  return notes.slice().sort((a, b) => a.ts - b.ts).map((n) => {
    const mine = n.author === (APP.role === 'admin' ? APP.settings.adminUser : 'Staff');
    return `<div class="note ${mine ? 'mine' : ''}">
      <div class="meta"><span>${esc(n.author || '—')}</span><span>${fmtDateTime(n.ts)}</span></div>
      <div class="text">${esc(txt(n.text))}</div>
    </div>`;
  }).join('');
}

function viewNotes() {
  return `
    <div class="page-head">
      <h1>📝 ${t('notes.title')}</h1>
      <p class="lead">${t('role.staffHint')}</p>
    </div>
    <section class="section-card">
      <h2>📌 ${t('notes.general')}</h2>
      <div class="notes-list" id="gen-notes">${notesList(APP.generalNotes)}</div>
      <form class="note-form" id="note-form" data-kind="general">
        <textarea id="note-input" placeholder="${t('notes.placeholder')}" required></textarea>
        <button class="btn btn-primary" type="submit">${t('dish.send')} ➤</button>
      </form>
    </section>
    <section class="section-card">
      <h2>📅 ${t('notes.daily')}</h2>
      <div class="notes-list" id="day-notes">${notesList(APP.dailyNotes)}</div>
      <form class="note-form" id="daily-form">
        <textarea id="daily-input" placeholder="${t('notes.placeholderDaily')}" required></textarea>
        <button class="btn btn-gold" type="submit">${t('dish.send')} ➤</button>
      </form>
    </section>`;
}

function afterNotes() {
  const form = document.getElementById('note-form');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = document.getElementById('note-input').value.trim();
    if (!v) return;
    if (APP.role === 'guest') { toast(t('auth.pinTitle'), true); return; }
    APP.generalNotes.push({ id: uid('n'), author: APP.role === 'admin' ? APP.settings.adminUser : 'Staff', ts: Date.now(), text: v });
    save(); render(); toast(t('common.savedToast'));
  });
  const daily = document.getElementById('daily-form');
  daily.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = document.getElementById('daily-input').value.trim();
    if (!v) return;
    if (APP.role === 'guest') { toast(t('auth.pinTitle'), true); return; }
    APP.dailyNotes.push({ id: uid('n'), author: APP.role === 'admin' ? APP.settings.adminUser : 'Staff', ts: Date.now(), text: v });
    save(); render(); toast(t('common.savedToast'));
  });
}

/* ============================================================
   13. VISTA – IMPOSTAZIONI
   ============================================================ */

function viewSettings() {
  const isAdmin = APP.role === 'admin';
  return `
    <div class="page-head">
      <h1>⚙️ ${t('settings.title')}</h1>
      <p class="lead">${t('settings.about')}</p>
    </div>

    <section class="section-card">
      <h2>🌐 ${t('settings.language')}</h2>
      <div class="row">
        ${['it', 'de', 'en'].map((l) => `
          <button class="btn ${APP.lang === l ? 'btn-primary' : 'btn-outline'}" data-set-lang="${l}">
            ${LANG_NAMES[l]}
          </button>`).join('')}
      </div>
    </section>

    ${isAdmin ? `
    <section class="section-card">
      <h2>👨‍🍳 ${t('settings.admin')}</h2>
      <p class="lead">${t('admin.lead')}</p>
      <a class="btn btn-primary" href="#/admin">📷 ${t('admin.title')}</a>
    </section>` : ''}

    ${isAdmin ? `
    <section class="section-card">
      <h2>🔑 ${t('settings.account')}</h2>
      <div class="form-grid">
        <div class="field"><label>${t('settings.currentPassword')}</label>
          <input type="password" id="pw-current" autocomplete="current-password"></div>
        <div class="field"><label>${t('settings.newPassword')}</label>
          <input type="password" id="pw-new" autocomplete="new-password"></div>
        <div class="field"><label>${t('settings.confirmPassword')}</label>
          <input type="password" id="pw-confirm" autocomplete="new-password"></div>
        <button class="btn btn-primary" id="btn-pw">${t('settings.changePassword')}</button>
      </div>
    </section>

    <section class="section-card">
      <h2>🛡️ ${t('settings.staffAccess')}</h2>
      <div class="form-grid">
        <label class="row" style="gap:.6rem;font-weight:600;min-height:48px;cursor:pointer">
          <input type="checkbox" id="pin-enable" ${APP.settings.requireStaffPin ? 'checked' : ''} style="width:22px;height:22px">
          ${t('settings.enablePin')}
        </label>
        <div class="field">
          <label>${t('settings.staffPin')}</label>
          <input type="text" id="pin-value" inputmode="numeric" value="${esc(APP.settings.staffPin || '')}" placeholder="1234">
          <span class="hint">${t('settings.staffPinHint')}</span>
        </div>
        <button class="btn btn-outline" id="btn-pin-save">${t('common.save')}</button>
      </div>
    </section>` : ''}

    <section class="section-card">
      <h2>💾 ${t('settings.data')}</h2>
      <div class="row">
        <button class="btn btn-outline" id="btn-backup">⬇ ${t('settings.exportBackup')}</button>
        <label class="btn btn-outline" style="cursor:pointer">⬆ ${t('settings.importBackup')}
          <input type="file" id="file-backup" accept="application/json" hidden></label>
        <button class="btn btn-danger" id="btn-reset">♻ ${t('settings.reset')}</button>
      </div>
    </section>

    ${isAdmin ? `
    <section class="section-card">
      <button class="btn btn-ghost btn-block" id="btn-logout">${t('nav.logout')}</button>
    </section>` : ''}`;
}

function afterSettings() {
  document.querySelectorAll('[data-set-lang]').forEach((b) =>
    b.addEventListener('click', () => { APP.lang = b.dataset.setLang; save(); render(); }));

  const pw = document.getElementById('btn-pw');
  if (pw) pw.addEventListener('click', () => {
    const cur = document.getElementById('pw-current').value;
    const n1 = document.getElementById('pw-new').value;
    const n2 = document.getElementById('pw-confirm').value;
    if (cur !== APP.settings.adminPass) { toast(t('settings.passwordWrong'), true); return; }
    if (!n1 || n1 !== n2) { toast(t('settings.passwordMismatch'), true); return; }
    APP.settings.adminPass = n1;
    save(); toast(t('settings.passwordChanged'));
  });

  const pinSave = document.getElementById('btn-pin-save');
  if (pinSave) pinSave.addEventListener('click', () => {
    APP.settings.requireStaffPin = document.getElementById('pin-enable').checked;
    APP.settings.staffPin = document.getElementById('pin-value').value.trim();
    save(); toast(t('settings.pinSaved'));
  });

  document.getElementById('btn-backup').addEventListener('click', () => {
    const data = JSON.stringify({
      settings: APP.settings, menus: APP.menus, dishes: APP.dishes,
      generalNotes: APP.generalNotes, dailyNotes: APP.dailyNotes, lang: APP.lang,
    }, null, 2);
    downloadBlob(new Blob([data], { type: 'application/json' }), `kronenstubli-backup-${todayISO()}.json`);
  });

  document.getElementById('file-backup').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const data = JSON.parse(r.result);
        if (!data.settings || !data.dishes) throw new Error('bad');
        APP.settings = data.settings; APP.menus = data.menus || APP.menus;
        APP.dishes = data.dishes; APP.generalNotes = data.generalNotes || [];
        APP.dailyNotes = data.dailyNotes || [];
        save(); render(); toast(t('settings.saved'));
      } catch (err) { toast('JSON error', true); }
    };
    r.readAsText(file);
  });

  document.getElementById('btn-reset').addEventListener('click', () =>
    confirmModal(t('settings.resetConfirm'), () => {
      localStorage.removeItem(STORE_KEY);
      loadState(); render(); toast(t('settings.saved'));
    }));

  const lo = document.getElementById('btn-logout');
  if (lo) lo.addEventListener('click', () => {
    APP.role = APP.settings.requireStaffPin ? 'guest' : 'staff';
    APP.editMode = false; render(); toast(t('nav.logout'));
  });
}

/* ============================================================
   14. AUTENTICAZIONE (admin e PIN staff)
   ============================================================ */

function openLogin() {
  openModal(t('login.title'), `
    <p class="muted small">${t('login.hint')}</p>
    <div class="form-grid">
      <div class="field"><label>${t('login.username')}</label>
        <input id="login-user" autocomplete="username" value=""></div>
      <div class="field"><label>${t('login.password')}</label>
        <input id="login-pass" type="password" autocomplete="current-password"></div>
    </div>`,
    `<button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
     <button class="btn btn-primary" id="login-go">${t('login.submit')}</button>`);
  const go = () => {
    const u = document.getElementById('login-user').value.trim();
    const p = document.getElementById('login-pass').value;
    if (u === APP.settings.adminUser && p === APP.settings.adminPass) {
      closeModal(); APP.role = 'admin'; APP.editMode = true; render();
      toast(t('login.success'));
    } else {
      toast(t('login.error'), true);
      document.getElementById('login-pass').value = '';
      document.getElementById('login-pass').focus();
    }
  };
  document.getElementById('login-go').addEventListener('click', go);
  document.getElementById('login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

function openStaffPin() {
  openModal(t('auth.pinTitle'), `
    <div class="form-grid">
      <div class="field"><label>${t('auth.pinLabel')}</label>
        <input id="staff-pin" type="password" inputmode="numeric" autocomplete="off"></div>
    </div>`,
    `<button class="btn btn-ghost" data-close>${t('common.cancel')}</button>
     <button class="btn btn-primary" id="pin-go">${t('auth.pinSubmit')}</button>`);
  const go = () => {
    if (document.getElementById('staff-pin').value === APP.settings.staffPin) {
      closeModal(); APP.role = 'staff'; render(); toast(t('role.staff'));
    } else toast(t('auth.pinError'), true);
  };
  document.getElementById('pin-go').addEventListener('click', go);
  document.getElementById('staff-pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

/* ============================================================
   15. INIZIALIZZAZIONE
   ============================================================ */

function init() {
  loadState();
  render();
  // Se è richiesto il PIN staff, lo chiede all'avvio
  if (APP.settings.requireStaffPin && APP.settings.staffPin && APP.role === 'guest') {
    setTimeout(openStaffPin, 350);
  }
}

init();
