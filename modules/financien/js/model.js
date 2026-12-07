'use strict';

// ============================================================
//  Financiën – rekenhart
//  Per maand per categorie een bedrag: werkelijk (uit banktrans-
//  acties of handmatig ingevoerd, bijv. uit je oude Excel) of
//  gepland. Daaruit volgen de maand- en jaartotalen en de
//  prognose van je vermogen.
//
//  Bedragen hebben hetzelfde teken als transacties: uitgaven en
//  overboekingen naar sparen/beleggen negatief, inkomsten positief.
//
//  Extra gegevens (naast accounts, categories, rules, transactions):
//    manual:    { 'JJJJ-MM': { categorieId: bedrag } }    werkelijk, handmatig
//    plans:     { 'JJJJ': { categorieId: [12 bedragen] } } planning per jaar
//    payslips:  { 'JJJJ-MM': { gross, allowances, holidayPay, tax, pension, carBenefit, net } }
//    snapshots: { rekeningId: { 'JJJJ-MM': stand einde maand } }
//    goals:     [{ id, name, amount }]
//    settings:  { salaryCategoryId }
//
//  Een maand met banktransacties telt alleen die transacties; de
//  handmatige bedragen van die maand worden dan genegeerd. Zo telt
//  niets dubbel als je later dezelfde maand uit de bank importeert.
// ============================================================

const UNCAT_OUT = '__uit';     // uitgaven zonder categorie
const UNCAT_IN = '__in';       // inkomsten zonder categorie
const MONTHS_SHORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const PROJECTION_YEARS = 4;    // zo ver vooruit rekent de prognose minstens (na dit jaar)

let modelCache = null;

// Na elke wijziging opnieuw rekenen (wordt aangeroepen door renderAll)
function invalidateModel() { modelCache = null; }

function currentMonth() { return today().slice(0, 7); }
function monthKey(year, month) { return `${year}-${String(month).padStart(2, '0')}`; }
function nextMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? monthKey(y + 1, 1) : monthKey(y, mo + 1);
}
function monthIndex(m) { return Number(m.slice(5, 7)) - 1; }

function cache() {
  if (modelCache) return modelCache;
  const txByMonth = new Map();
  const txByAccount = new Map();
  for (const t of data.transactions) {
    const m = monthOf(t.date);
    let row = txByMonth.get(m);
    if (!row) txByMonth.set(m, row = new Map());
    const key = getCategory(t.categoryId) ? t.categoryId : (t.amount < 0 ? UNCAT_OUT : UNCAT_IN);
    row.set(key, (row.get(key) || 0) + t.amount);
    let acc = txByAccount.get(t.accountId);
    if (!acc) txByAccount.set(t.accountId, acc = new Map());
    acc.set(m, (acc.get(m) || 0) + t.amount);
  }
  modelCache = { txByMonth, txByAccount, summaries: new Map(), projection: null };
  return modelCache;
}

// ---------- Werkelijk en gepland ----------

// 'bank', 'handmatig' of null (geen werkelijke gegevens)
function monthSource(m) {
  if (cache().txByMonth.has(m)) return 'bank';
  const manual = data.manual[m];
  return manual && Object.keys(manual).length ? 'handmatig' : null;
}

// Werkelijke bedragen per categorie in een maand (Map), of null
function actualByCategory(m) {
  const source = monthSource(m);
  if (source === 'bank') return cache().txByMonth.get(m);
  if (source === 'handmatig') {
    return new Map(Object.entries(data.manual[m]).filter(([id]) => getCategory(id)));
  }
  return null;
}

// De planning van een categorie voor een jaar: van dat jaar, anders van het laatste jaar ervoor
function planFor(year, categoryId) {
  const own = data.plans[year]?.[categoryId];
  if (own) return own;
  const earlier = Object.keys(data.plans).filter(y => y < String(year) && data.plans[y][categoryId]).sort();
  if (earlier.length) return data.plans[earlier.at(-1)][categoryId];
  // Oude manier: een vast budget per maand
  const c = getCategory(categoryId);
  if (c?.kind === 'uit' && c.budget > 0) return Array(12).fill(-c.budget);
  return null;
}

function planAmount(m, categoryId) {
  return planFor(m.slice(0, 4), categoryId)?.[monthIndex(m)] || 0;
}

// Is dit een maand met werkelijke gegevens? Anders: planning (vanaf deze maand) of niets (verleden)
function isActual(m) { return monthSource(m) !== null; }
function isPlanned(m) { return !isActual(m) && m >= currentMonth(); }

// Het bedrag dat telt voor een categorie in een maand
function amountFor(m, categoryId) {
  const actual = actualByCategory(m);
  if (actual) return actual.get(categoryId) || 0;
  return isPlanned(m) ? planAmount(m, categoryId) : 0;
}

// Alle bedragen van een maand (werkelijk, of gepland voor de toekomst)
function amountsFor(m) {
  const actual = actualByCategory(m);
  if (actual) return actual;
  const map = new Map();
  if (!isPlanned(m)) return map;
  for (const c of data.categories) {
    const v = planAmount(m, c.id);
    if (v) map.set(c.id, v);
  }
  return map;
}

// Totalen van een maand. Alle bedragen positief, behalve 'over'.
//   income    inkomsten
//   fixed     vaste lasten, variable: extra uitgaven, expense: samen
//   invest    naar sparen en beleggen (overboekingen)
//   over      wat er over blijft: income - expense - invest
function monthSummary(m) {
  const summaries = cache().summaries;
  if (!summaries.has(m)) summaries.set(m, summarize(m, amountsFor(m)));
  return summaries.get(m);
}

// Zoals monthSummary, maar alleen volgens de planning (voor "Planning bewerken")
function planSummary(m) {
  const map = new Map();
  for (const c of data.categories) {
    const v = planAmount(m, c.id);
    if (v) map.set(c.id, v);
  }
  return summarize(m, map);
}

function summarize(m, amounts) {
  const s = { month: m, income: 0, fixed: 0, variable: 0, expense: 0, invest: 0, over: 0,
              actual: isActual(m), planned: isPlanned(m), source: monthSource(m) };
  for (const [id, amount] of amounts) {
    const c = getCategory(id);
    const kind = c?.kind ?? (id === UNCAT_IN ? 'in' : 'uit');
    if (kind === 'in') s.income += amount;
    else if (kind === 'overboeking') s.invest -= amount;
    else if (c?.fixed) s.fixed -= amount;
    else s.variable -= amount;
  }
  s.expense = s.fixed + s.variable;
  s.over = s.income - s.expense - s.invest;
  return s;
}

function yearSummary(year) {
  const total = { year: Number(year), income: 0, fixed: 0, variable: 0, expense: 0, invest: 0, over: 0, actualMonths: 0, plannedMonths: 0 };
  for (let mo = 1; mo <= 12; mo++) {
    const s = monthSummary(monthKey(year, mo));
    for (const k of ['income', 'fixed', 'variable', 'expense', 'invest', 'over']) total[k] += s[k];
    if (s.actual) total.actualMonths++;
    if (s.planned) total.plannedMonths++;
  }
  return total;
}

// ---------- Welke maanden en jaren zijn er ----------

function firstDataMonth() {
  const months = [
    ...data.transactions.map(t => monthOf(t.date)),
    ...Object.keys(data.manual),
    ...Object.values(data.snapshots).flatMap(s => Object.keys(s)),
  ];
  return months.length ? months.sort()[0] : currentMonth();
}

// Van het eerste jaar met gegevens tot en met het laatste geplande jaar (minstens 4 jaar vooruit)
function yearRange() {
  const first = Number(firstDataMonth().slice(0, 4));
  const planYears = Object.keys(data.plans).map(Number);
  const last = Math.max(Number(currentMonth().slice(0, 4)) + PROJECTION_YEARS, ...planYears);
  const years = [];
  for (let y = first; y <= last; y++) years.push(y);
  return years;
}

// ---------- Vermogen en prognose ----------
// Per rekening per maand een stand:
//   1. een ingevoerde stand (snapshot), anders
//   2. het saldo uit banktransacties, zolang die er zijn, anders
//   3. gerekend: vorige stand × verwacht rendement + wat erbij komt
//      (overboekingen naar deze rekening, en voor de rekening die het
//      overschot krijgt ook wat er die maand over blijft)

function monthlyRate(account) {
  const yearly = Number(account.annualReturn) || 0;
  return Math.pow(1 + yearly / 100, 1 / 12) - 1;
}

function surplusAccount() {
  return data.accounts.find(a => a.receivesSurplus)
    || data.accounts.find(a => a.type === 'spaar')
    || data.accounts[0];
}

function projection() {
  const c = cache();
  if (c.projection) return c.projection;
  const years = yearRange();
  const start = firstDataMonth();
  const end = monthKey(years.at(-1), 12);
  const surplusTo = surplusAccount()?.id;
  const values = Object.fromEntries(data.accounts.map(a => [a.id, a.startBalance || 0]));
  const lastTxMonth = new Map();
  for (const [accountId, months] of c.txByAccount) lastTxMonth.set(accountId, [...months.keys()].sort().at(-1));
  const runningTx = Object.fromEntries(data.accounts.map(a => [a.id, a.startBalance || 0]));
  const months = [];

  for (let m = start; m <= end; m = nextMonth(m)) {
    // Wat er deze maand bij elke rekening bijkomt volgens de categorieën
    const inflow = {};
    for (const [id, amount] of amountsFor(m)) {
      const cat = getCategory(id);
      if (cat?.kind === 'overboeking' && cat.accountId) inflow[cat.accountId] = (inflow[cat.accountId] || 0) - amount;
    }
    if (surplusTo) inflow[surplusTo] = (inflow[surplusTo] || 0) + monthSummary(m).over;

    const perAccount = {};
    for (const a of data.accounts) {
      const snap = data.snapshots[a.id]?.[m];
      const txMonths = c.txByAccount.get(a.id);
      if (txMonths?.has(m)) runningTx[a.id] += txMonths.get(m);
      if (snap != null) values[a.id] = snap;
      else if (txMonths && m <= lastTxMonth.get(a.id)) values[a.id] = runningTx[a.id];
      else values[a.id] = values[a.id] * (1 + monthlyRate(a)) + (inflow[a.id] || 0);
      perAccount[a.id] = values[a.id];
    }
    months.push({ month: m, total: sum(Object.values(perAccount), v => v), perAccount, projected: m > currentMonth() });
  }
  c.projection = { months, byMonth: new Map(months.map(p => [p.month, p])) };
  return c.projection;
}

function wealthAt(m) {
  const p = projection().byMonth.get(m);
  return p ? p.total : 0;
}

// Eerste maand waarin het vermogen het doel haalt (of null)
function goalReachedMonth(goal) {
  return projection().months.find(p => p.total >= goal.amount)?.month ?? null;
}
