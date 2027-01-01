import { signIn, sendOrder } from './send-order.js';
import { firebaseConfig, MENU_PATH, ORDERS_PATH, SDK, isConfigured } from './firebase-config.js';
import { createNotifier } from './push.js';
import { cartBar, customBar } from './cartbar.js?v=3';
import { orderTracker } from './tracker.js?v=4';
import { TABLES, PERSONS, isSeat, seatText, takenBy, freeSeats, autoSeat, canCombine, maxAlone, capacity } from './seats.js?v=2';
import { menuCard } from './menu-card-loader.js?v=1';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const rs = n => '₹' + Number(n).toLocaleString('en-IN');
const say = t => $('msg').textContent = t || '';
// Custom items carry no price: the counter enters it before billing.
let extra = [];
let menu = {}, cart = {}, loaded = false, online = false, api = null, database = null, notify = () => {};

const available = id => menu[id] && menu[id].inStock !== false && !menu[id].catOff;
// "Chicken" appears in several categories, so repeated names carry their category.
const label = m => Object.values(menu).filter(x => x.n === m.n).length > 1 ? `${m.n} (${m.c})` : m.n;
const order = m => m.o ?? Infinity;
const chosen = () => [...Object.entries(cart).map(([id, q]) => ({ id, n: label(menu[id]), p: Number(menu[id].p), q })), ...extra.map(x => ({ ...x, p: 0 }))];
const isCustom = id => id.startsWith('custom-');
const priceText = i => i.p > 0 ? rs(i.p * i.q) : 'Price at counter';
const addCustom = (n, q) => { extra.push({ id: 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), n, q }); say(); draw() };
const total = () => chosen().reduce((t, i) => t + i.p * i.q, 0);

// Dishes are often stored as "Chicken" under "Non-Veg Fried Rice", so "Chicken Fried Rice" is searched too.
const matches=(name,category,query)=>{
 const q=query.trim().toLowerCase();
 return !q||[name,name+' '+String(category||'').replace(/^(non[- ]?)?veg\s+/i,'')].some(t=>{t=t.toLowerCase();return t.includes(q)||(t.match(/[a-z0-9]+/g)||[]).map(w=>w[0]).join('').startsWith(q)});
};
const fold=(c,n,open,extra='',selected=0,data='')=>`<button type="button" class="cathead" data-head="${esc(c)}" ${data} aria-expanded="${!!open}"><i class="arr" aria-hidden="true">${open?'▼':'▶'}</i><span>${esc(c)}${extra}</span>${selected?`<em>${selected} selected</em>`:''}<small>${n} dish${n===1?'':'es'}</small></button>`;
let opened = new Set(), wasSearching = false;
const drawer = cartBar({ host: $('shop') });
// Adding keeps the menu still while the cart above it grows.
customBar({ after: document.querySelector('.find'), onAdd: (n, q) => { const top = $('menu').getBoundingClientRect().top; addCustom(n, q); scrollBy({ top: $('menu').getBoundingClientRect().top - top, behavior: 'instant' }) } });
const track = orderTracker($('summary'));
let orderId = '';
drawer.footer.append($('send'));
// The cooking note lives in the order sheet, with the items.
const noteBox = Object.assign(document.createElement('input'), { id: 'note', maxLength: 200, placeholder: 'e.g., No sugar in juice, less spicy, no onion', ariaLabel: 'Cooking Note / Instructions (optional)' });
const chips = Object.assign(document.createElement('div'), { id: 'chips' });
const PREFS = ['Less Spicy', 'Extra Spicy', 'No Onion/Garlic'];
const notes = () => noteBox.value.split(',').map(s => s.trim()).filter(Boolean);
const drawChips = () => { const have = notes(); chips.innerHTML = PREFS.map(p => `<button type="button" data-pref="${p}" class="${have.includes(p) ? 'on' : ''}" aria-pressed="${have.includes(p)}">${p}</button>`).join('') };
chips.onclick = e => {
  const p = e.target.closest('[data-pref]')?.dataset.pref;
  if (!p) return;
  const have = notes(), drop = p === 'Less Spicy' ? 'Extra Spicy' : p === 'Extra Spicy' ? 'Less Spicy' : '';
  const next = (have.includes(p) ? have.filter(x => x !== p) : [...have.filter(x => x !== drop), p]).join(', ');
  if (next.length <= noteBox.maxLength) noteBox.value = next;
  drawChips();
};
noteBox.oninput = drawChips;
drawChips();
const prep = Object.assign(document.createElement('div'), { id: 'prep', hidden: true });
let prepOn = false, prepMins = '', prepOld = '';
// Shows exactly what public_config holds; with no number set, nothing is shown.
const drawPrep = () => {
  const mins = prepMins || prepOld;
  prep.hidden = !prepOn || !mins; prep.textContent = `⏱ Estimated Preparation Time: ${mins} mins`;
  if ($('live').dataset.stage) paintBanner($('live').dataset.stage);
};
drawer.sum.before(prep, chips, noteBox);
function drawCart() {
  const count = chosen().reduce((t, i) => t + i.q, 0);
  document.querySelectorAll('#rows button').forEach(b => count ? b.dataset.count = `${count} selected` : delete b.dataset.count);
  // The drawer names the category on every line, as in "Veg (Veg Noodles)".
  drawer.update(chosen().map(({ id, n, p, q }) => ({ name: isCustom(id) ? n : `${menu[id].n} (${menu[id].c})`, price: p, qty: q, minus: `data-id="${esc(id)}" data-d="-1"`, plus: `data-id="${esc(id)}" data-d="1"` })));
}

// A tap on the Menu Card adds one of that dish.
const card = menuCard({
  viewCart: () => drawer.open(),
  totals: () => { const list = chosen(); return { count: list.reduce((t, i) => t + i.q, 0), sum: total(), unpriced: list.some(i => !(i.p > 0)) } },
  menu: () => loaded ? menu : null, available: id => available(id), label: m => label(m),
  qty: id => cart[id] || 0,
  sub: id => { if (cart[id] > 1) cart[id]--; else delete cart[id]; say(); draw() },
  add: id => {
    if ($('shop').hidden || !available(id) || (cart[id] || 0) >= 50) return false;
    cart[id] = (cart[id] || 0) + 1; say(); draw(); return true;
  }
});
// The menu card makes its own button; it sits with the other menu buttons here.
$('mcOpen').textContent = '📖 Browse Menu Card';
$('rows').prepend($('mcOpen'));

// Signature dishes first; other available dishes fill any gap when one is out of stock.
const SIGNATURE = ['chicken biriyani', 'al faham quarter', 'chicken fried rice', 'chilli chicken', 'shawarma', 'shake'];
const plain = m => `${m.n} ${m.c}`.toLowerCase().replace(/chilly/g, 'chilli').replace(/biryani/g, 'biriyani');
function drawPicks() {
  const live = Object.entries(menu).filter(([id, m]) => available(id) && Number(m.p) > 0 && plain(m).indexOf('extra charge') < 0).sort(([, a], [, b]) => order(a) - order(b));
  const picks = new Map();
  for (const s of SIGNATURE) {
    const hit = live.find(([id, m]) => !picks.has(id) && s.split(' ').every(w => plain(m).includes(w)));
    if (hit) picks.set(...hit);
  }
  for (const [id, m] of live) if (picks.size < 6) picks.set(id, m);
  const left = $('strip').scrollLeft;
  $('strip').innerHTML = [...picks].map(([id, m]) => `<div class="pick"><span>${esc(m.n)}<small>${esc(m.c)} · ${rs(m.p)}</small></span><button type="button" data-id="${esc(id)}" data-d="1" class="${cart[id] ? 'on' : ''}" aria-label="Add one ${esc(label(m))}">${cart[id] ? `✓ ${cart[id]} · ` : ''}+ Add</button></div>`).join('');
  $('strip').scrollLeft = left;
  $('picks').hidden = !picks.size || !$('done').hidden;
}

// Live banner for the order this tab has placed.
let placed = '', bannerStop = null, bannerFor = '';
const STAGE = { received: 'Order received', preparing: 'Kitchen is preparing your food', ready: 'Your food is ready', delivered: 'Served. Enjoy your meal!', cancelled: 'Order cancelled. Please ask our staff.' };
const paintBanner = stage => {
  const mins = prepMins || prepOld, wait = prepOn && mins && (stage === 'received' || stage === 'preparing') ? ` · about ${mins} mins` : '';
  $('live').dataset.stage = stage;
  $('live').textContent = `${placed}: ${STAGE[stage] || STAGE.received}${wait}`;
};
function watchBanner() {
  if (!orderId || !database || bannerFor === orderId) return;
  bannerStop?.();
  bannerFor = orderId;
  bannerStop = api.onValue(api.ref(database, 'order_status/' + orderId), s => { const v = s.val(); paintBanner((v?.status ?? v) || 'received') }, () => { bannerFor = '' });
}

// iOS Safari shows :active only when a touch listener exists.
document.addEventListener('touchstart', () => {}, { passive: true });
function draw() {
  if (!loaded) return;
  card.refresh();
  drawPicks();
  const searching = !!$('find').value.trim();
  const catQty = c => Object.entries(cart).reduce((t, [id, q]) => t + (menu[id]?.c === c ? q : 0), 0);
  // Categories follow the printed menu, including dishes added later.
  const categories = [...new Set(Object.values(menu).sort((a, b) => order(a) - order(b)).map(m => m.c))];
  // Clearing a search folds the list again, leaving categories with selected dishes open.
  if (wasSearching && !searching) opened = new Set(categories.filter(catQty).slice(0, 1));
  wasSearching = searching;
  const dishes = Object.entries(menu)
    .filter(([, m]) => !m.catOff && matches(m.n, m.c, $('find').value))
    .sort(([, a], [, b]) => order(a) - order(b));
  const left = $('jump').scrollLeft;
  $('jump').innerHTML = categories.filter(c => Object.values(menu).some(m => m.c === c && !m.catOff)).map(c => `<button type="button" data-jump="${esc(c)}" class="${!searching && opened.has(c) ? 'on' : ''}">${esc(c)}</button>`).join('');
  $('jump').scrollLeft = left;
  const row = ([id, m]) => {
    const q = cart[id] || 0, out = !available(id);
    const controls = out ? '<small>Out of stock</small>'
      : `<span class="qty"><button type="button" data-id="${esc(id)}" data-d="-1" aria-label="Remove one ${esc(label(m))}" ${q ? '' : 'disabled'}>−</button><b>${q}</b><button type="button" data-id="${esc(id)}" data-d="1" aria-label="Add one ${esc(label(m))}">+</button></span>`;
    return `<div class="dish${out ? ' out' : ''}${q ? ' sel' : ''}"><span>${esc(m.n)}<small>${rs(m.p)}</small></span>${controls}</div>`;
  };
  $('menu').innerHTML = categories.map(c => {
    const rows = dishes.filter(([, m]) => m.c === c), open = searching || opened.has(c);
    return rows.length ? `<div class="cat">${fold(c, rows.length, open, '', catQty(c))}</div>` + (open ? rows.map(row).join('') : '') : '';
  }).join('') || `<small>${Object.keys(menu).length ? 'No matching dish.' : 'The menu is not available yet.'}</small>`;
  for(const c of $('menu').querySelectorAll(':scope>.cat')){const g=document.createElement('div');g.className='catcard';c.before(g);g.append(c);while(g.nextElementSibling&&!g.nextElementSibling.matches('.cat'))g.append(g.nextElementSibling)}
  drawCart();
}

document.addEventListener('click', e => {
  const b = e.target.closest('button[data-d]');
  if (!b) return;
  const id = b.dataset.id, x = extra.find(i => i.id === id);
  const q = Math.min(50, Math.max(0, (x ? x.q : cart[id] || 0) + Number(b.dataset.d)));
  if (x) { if (q) x.q = q; else extra = extra.filter(i => i !== x) }
  else if (q && available(id)) cart[id] = q; else delete cart[id];
  // Keeps the menu still under the finger when the cart above it grows or shrinks.
  const keep = !!b.closest('#menu, #cartSheet'), before = $('menu').getBoundingClientRect().top;
  say(); draw();
  if (keep) scrollBy({ top: $('menu').getBoundingClientRect().top - before, behavior: 'instant' });
});

document.addEventListener('click', e => {
  const h = e.target.closest('[data-head]');
  if (e.target.closest('[data-clear]')) { $('find').value = ''; draw() }
  if (!h || wasSearching) return;
  const name = h.dataset.head, top = h.getBoundingClientRect().top;
  opened = new Set(opened.has(name) ? [] : [name]);
  draw();
  const now = [...$('menu').querySelectorAll('[data-head]')].find(x => x.dataset.head === name);
  if (now) scrollBy({ top: now.getBoundingClientRect().top - top, behavior: 'instant' });
});
$('find').addEventListener('input', draw);
$('jump').addEventListener('click', e => {
  const name = e.target.closest('[data-jump]')?.dataset.jump;
  if (name === undefined) return;
  $('find').value = ''; $('find').blur(); document.body.classList.remove('searching');
  wasSearching = false; opened = new Set([name]); draw();
  const head = [...$('menu').querySelectorAll('[data-head]')].find(x => x.dataset.head === name);
  if (head) scrollBy({ top: head.getBoundingClientRect().top - $('jump').parentElement.offsetHeight - 4, behavior: 'smooth' });
});
// The list only shows and hides. It shares the same cart as the Menu Card.
$('listToggle').onclick = () => {
  const show = $('listPanel').hidden;
  $('listPanel').hidden = !show;
  $('listToggle').setAttribute('aria-expanded', show);
  if (!show) { $('find').blur(); document.body.classList.remove('searching') }
};
// The counter switches the look live: public_config/customerTheme = "premium" or "classic".
const applyTheme = value => {
  const theme = value === 'classic' ? 'classic' : 'premium';
  document.documentElement.classList.toggle('classic', theme === 'classic');
  document.querySelector('meta[name=theme-color]').content = theme === 'classic' ? '#14603a' : '#FAF6EE';
  try { localStorage.setItem('customerTheme', theme) } catch {}
};
let table = Number(new URLSearchParams(location.search).get('table')), persons = '1';
const saved = k => { try { return sessionStorage.getItem(k) || '' } catch { return '' } };
$('persons').innerHTML = PERSONS.map(n => `<option>${n}</option>`).join('');

// The counter app keeps each table's unpaid bills in table_status until they are paid.
let status = {}, known = false, picked = null, current = null, joins = [];
function billsAt(n) {
  const t = status['table_' + n];
  const list = t?.bills ? Object.values(t.bills) : t?.occupied ? [{ seat: '', persons: t.persons }] : [];
  // Counter apps not yet updated mark single seats as table_3_Seat_A.
  for (const x of 'ABCD') { const s = status[`table_${n}_Seat_${x}`]; if (s?.occupied) list.push({ seat: x, persons: s.persons }) }
  return list.map(b => ({ seat: isSeat(b.seat) ? b.seat : '', persons: String(b.persons || '1') }));
}
// The choice is 'n:SEATS' for a new party, or 'a:SEATS' to add to a bill already open.
function seating() {
  const bills = billsAt(table), joinedTo = Number(status['table_' + table]?.joinedTo) || 0;
  const taken = joinedTo ? 'WHOLE' : takenBy(bills);
  const auto = autoSeat(persons, taken, table);
  const fresh = auto === null ? [] : [...new Set([auto, ...(taken.length ? [] : ['']), ...freeSeats(taken, table)])];
  const values = [...fresh.map(s => 'n:' + s), ...bills.map(b => 'a:' + b.seat)];
  const choice = values.includes(picked) ? picked : values[0];
  const seat = choice.slice(2), additional = choice[0] === 'a';
  return { bills, joinedTo, taken, fresh, choice, seat, additional, guests: additional ? bills.find(b => b.seat === seat).persons : persons };
}
function render() {
  if (!TABLES.includes(table)) return;
  const c = current = seating(), full = c.taken === 'WHOLE' || !freeSeats(c.taken, table).length;
  const option = (v, text) => `<option value="${v}">${text}</option>`;
  $('seat').innerHTML = c.fresh.map(s => option('n:' + s, seatText(s))).join('') + c.bills.map(b => option('a:' + b.seat, 'Add to ' + seatText(b.seat))).join('');
  $('seat').value = c.choice;
  // The seat is worked out from the number of persons and the free seats.
  $('seat').disabled = true;
  const banner = c.joinedTo ? `Joined with Table ${c.joinedTo} — Ordering Additional Items` : full && c.bills.length ? 'Table Occupied — Ordering Additional Items' : c.bills.length ? 'Some seats are taken. Already seated? Add to your bill:' : '';
  $('occupied').textContent = banner; $('occupied').hidden = !banner;
  $('quick').innerHTML = c.bills.filter(b => !(c.additional && b.seat === c.seat)).map(b => `<button type="button" data-add="${b.seat}">+ Add items to ${seatText(b.seat)}</button>`).join('') + (c.additional && c.fresh.length ? '<button type="button" data-new>Order as a new party</button>' : '');
  const free = freeSeats(c.taken, table).length;
  const canJoin = canCombine(table) && !c.additional && !c.taken.length && c.seat === '';
  const others = TABLES.filter(n => canCombine(n) && n !== table);
  const empty = others.filter(n => !billsAt(n).length && !status['table_' + n]?.occupied);
  joins = canJoin ? joins.filter(n => empty.includes(n)) : [];
  // Without a combined table the party is limited to what this table holds (4 or 6).
  const most = joins.length ? PERSONS.length : maxAlone(table);
  if (Number(persons) > most) {
    persons = String(most);
    say(`Number of Persons changed to ${most}, the most for Table ${table} on its own.`);
    return render();
  }
  const allowed = PERSONS.slice(0, most);
  $('persons').innerHTML = allowed.map(n => `<option>${n}</option>`).join('');
  if (c.additional && !allowed.includes(c.guests)) $('persons').add(new Option(c.guests));
  $('persons').value = c.additional ? c.guests : persons;
  $('persons').disabled = c.additional;
  const over = !c.additional && !c.taken.length && Number(persons) > capacity(table, joins);
  const short = !c.additional && c.bills.length && Number(persons) > Math.max(free, maxAlone(table) - c.bills.reduce((t, x) => t + Number(x.persons || 0), 0));
  $('seatNote').textContent = over ? (canCombine(table) ? `Select more tables for ${persons} persons, or please ask our staff.` : `This table seats up to ${maxAlone(table)}.`)
    : short ? `Only ${free} seat${free === 1 ? '' : 's'} free here. Please check with our staff.`
    : !c.additional && Number(persons) > (table >= 7 ? 2 : 4) && !joins.length ? 'Extra chairs will be added for your party.' : '';
  $('seatNote').hidden = !$('seatNote').textContent;
  c.over = over;

  $('joinBox').hidden = !canJoin;
  $('joins').innerHTML = canJoin ? others.map(n => { const on = joins.includes(n), busy = !empty.includes(n); return `<button type="button" data-join="${n}" class="${on ? 'on' : ''}" aria-pressed="${on}" ${busy ? 'disabled' : ''}>Table ${n}${busy ? ' (occupied)' : ''}</button>` }).join('') : '';
  $('pills').innerHTML = [...$('persons').options].map(o => { const on = o.value === $('persons').value; return `<button type="button" data-person="${o.value}" class="${on ? 'on' : ''}" aria-pressed="${on}" ${$('persons').disabled ? 'disabled' : ''}>${o.value}</button>` }).join('');
  $('send').textContent = c.additional ? 'Send Additional Order' : 'Place Order';
}
$('persons').onchange = () => { persons = $('persons').value; picked = null; render() };
$('seat').onchange = () => { picked = $('seat').value; render() };

// The confirmation is kept for this tab, so a refresh cannot send the order again.
const doneKey = () => 'confirmedTableOrder' + table;
// The counter's invoice number once it has arrived, a short reference until then.
const saved_inv = id => { try { const no = localStorage.getItem('inv:' + id); if (no) return no } catch {} return 'Ref ' + String(id).slice(-5).toUpperCase() };
const showDone = saved => {
  const h = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), row = (a, b, c = '') => `<div class="row2 ${c}"><span>${h(a)}</span><span>${h(b)}</span></div>`;
  let o; try { o = JSON.parse(saved) } catch {}
  if (o?.items) $('summary').innerHTML = row('Invoice No.', saved_inv(o.id)) + row('Table', o.table) + row('Seat', o.seat) + row('Persons', o.persons) + (o.additional ? row('Order', 'Additional') : '') + '<div class="tear"></div><div data-live data-note="' + h(o.note || '') + '">' + o.items.map(i => row(`${i.q} × ${i.n}`, priceText(i))).join('') + (o.note ? row('Note', o.note) : '') + row(o.items.some(i => !(i.p > 0)) ? 'Total (+ custom items)' : 'Grand Total', rs(o.amount), 'grand') + '</div>';
  else $('summary').textContent = saved;
  orderId = o?.id || ''; track(orderId, api, database);
  placed = o?.table ? `Table ${o.table} · ${o.seat}` : 'Your table';
  $('picks').hidden = true; $('live').hidden = false; paintBanner('received'); watchBanner();
  drawer.close(); $('choose').hidden = true; $('shop').hidden = true; $('done').hidden = false; scrollTo(0, 0);
};
const choice = (list, attr, on) => list.map(v => `<button type="button" data-${attr}="${v}" class="${v === on ? 'on' : ''}" aria-pressed="${v === on}">${attr === 'table' ? 'Table ' : ''}${v}</button>`).join('');
function header() {
  const valid = TABLES.includes(table);
  $('choose').hidden = valid; $('shop').hidden = !valid;
  $('tables').innerHTML = choice(TABLES, 'table');
  $('badge').textContent = 'Table ' + table;
  // The picks show on the table chooser and, once seated, above the menu buttons.
  valid ? $('rows').before($('picks')) : $('choose').after($('picks'));
  $('persons').value = persons;
  if (TABLES.includes(table) && saved(doneKey())) return showDone(saved(doneKey()));
  render();
}
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.table) { table = Number(b.dataset.table); picked = null; joins = []; history.replaceState(null, '', '?table=' + table); header() }
  if (b.dataset.add !== undefined && b.closest('#quick')) { picked = 'a:' + b.dataset.add; render() }
  if (b.dataset.person) { persons = b.dataset.person; picked = null; render() }
  if (b.dataset.new !== undefined) { picked = null; render() }
  if (b.dataset.join) { const n = Number(b.dataset.join); joins = joins.includes(n) ? joins.filter(x => x !== n) : [...joins, n]; render() }
});

$('send').onclick = async () => {
  const items = chosen(), amount = total();
  if (!items.length) return say('Add at least one dish.');
  if (!online) return say('You are offline. Check your internet and try again.');
  if (!known) return say('Still checking the table. Please try again in a moment.');
  render();
  if (current.over) return say($('seatNote').textContent);
  const { seat, guests, additional, joinedTo, taken } = current, target = joinedTo || table, joined = [...joins].sort((a, b) => a - b);
  const code = $('code').value.trim();
  if (!/^\d{4}$/.test(code)) return say('Please enter the 4-digit table code. Our staff will give it to you.');
  $('send').disabled = true; say('Sending your order…');
  try {
    const order = { code, orderType: 'dine-in', tableNumber: target, persons: guests, items, total: amount, timestamp: api.serverTimestamp(), ...(seat ? { seat } : {}), ...(joined.length ? { joinedTables: joined } : {}) };
    const note = $('note').value.trim().slice(0, 200);
    if (note) order.note = note;
    let id = '';
    // The counter phone is told only after the order is saved; this never delays the customer.
    const send = data => {
      return sendOrder(api, database, ORDERS_PATH, () => data).then(({ key }) => { id = key; notify({ orderId: key, ...data }) });
    };
    await send(order).catch(e => {
      // Database rules published before seat groups and joined tables reject them.
      // A seat group may only be dropped at an empty table, so nobody lands on another party's bill.
      if (!/permission/i.test(e.message) || (seat.length > 1 && (additional || taken.length))) throw e;
      const old = { ...order, persons: Number(guests) > 10 ? '4+' : guests };
      delete old.joinedTables;
      if (seat.length > 1) delete old.seat;
      return send(old);
    });
    const receipt = JSON.stringify({ id, table: [target, ...joined].join(' + '), seat: seatText(seat), persons: guests, additional, items, amount, note });
    cart = {}; extra = []; noteBox.value = ''; drawChips(); opened.clear(); wasSearching = false; $('find').value = ''; say(); draw();
    try { sessionStorage.setItem(doneKey(), receipt) } catch {}
    showDone(receipt);
  } catch { say('Order not accepted. Check the table code, or wait a minute and try again. Our staff can help.') }
  $('send').disabled = false;
};
$('close').onclick = () => {
  window.close();
  // Still here a moment later means the browser blocked closing the tab.
  setTimeout(() => { $('closeMsg').hidden = false; $('close').hidden = true }, 300);
};

header();
const closed = text => { $('menu').innerHTML = `<small>${text}</small>`; $('send').disabled = true; say(text) };
// Last seen menu, drawn at once; the live listener below replaces it.
try {
  const saved = JSON.parse(localStorage.getItem('publicMenu'));
  if (saved) { menu = saved; loaded = true; draw() }
} catch {}

if (!isConfigured()) closed('Online ordering is not open yet.');
else try {
  const [app, db] = await Promise.all(['app', 'database'].map(n => import(`${SDK}firebase-${n}.js`)));
  api = db;
  const firebaseApp = app.initializeApp(firebaseConfig);
  signIn(firebaseApp);
  database = db.getDatabase(firebaseApp);
  notify = createNotifier(db, database);
  track(orderId, api, database);
  watchBanner();
  db.onValue(db.ref(database, 'public_config/customerTheme'), s => applyTheme(s.val()), () => applyTheme('premium'));
  db.onValue(db.ref(database, 'public_config/prepTimerEnabled'), s => { prepOn = s.val() === true || s.val() === 'true'; drawPrep() }, () => {});
  db.onValue(db.ref(database, 'public_config/prepMins'), s => { prepMins = String(s.val() ?? ''); drawPrep() }, () => {});
  // Older key, used only when prepMins is not set.
  db.onValue(db.ref(database, 'public_config/prepTimeMinutes'), s => { prepOld = String(s.val() ?? ''); drawPrep() }, () => {});
  const seen = value => { status = value || {}; known = true; render() };
  db.onValue(db.ref(database, 'table_status'), s => seen(s.val()), () => seen(null));
  db.onValue(db.ref(database, '.info/connected'), s => online = s.val() === true);
  db.onValue(db.ref(database, MENU_PATH), s => {
    menu = s.val() || {}; loaded = true;
    try { localStorage.setItem('publicMenu', JSON.stringify(menu)) } catch {}
    const gone = Object.keys(cart).filter(id => !available(id));
    gone.forEach(id => delete cart[id]);
    if (gone.length) say('A dish in your order just went out of stock and was removed.');
    draw();
  }, () => closed('The menu could not be loaded.'));
} catch { closed('Could not connect. Check your internet and reload the page.') }
