'use strict';

// ============================================================
//  Financiën – tabbladen Jaar en Loonstroken
//  Jaar: per categorie per maand, zoals een jaarblad in Excel.
//  Voorbije maanden tonen wat er werkelijk was, komende maanden
//  de planning (schuin en lichter). Met "Planning bewerken" vul
//  je de planning in.
// ============================================================

let yearViewYear = null;
let yearPlanMode = false;
let yearShowEmpty = false;
let cellCtx = null;            // { month, categoryId } van het geopende vakje
let payslipYear = null;
let payslipMonth = null;

const PAYSLIP_FIELDS = [
  ['gross', 'Bruto loon'], ['allowances', 'Vergoedingen'], ['holidayPay', 'Vakantiegeld'],
  ['tax', 'Loonheffing'], ['pension', 'Pensioen'], ['carBenefit', 'Bijtelling auto'], ['net', 'Netto'],
];

function plain(n) {
  // Bedrag zonder teken en zonder €, zoals in een spreadsheet; leeg bij 0
  return Math.abs(n) < 0.005 ? '' : euro.format(Math.abs(n)).replace(/^€\s?/, '');
}

// Categorieën in de volgorde van het jaarblad
function groupedCategories(kind) {
  const list = data.categories.filter(c => c.kind === kind);
  const groups = new Map();
  for (const c of list.sort((a, b) => (a.group || '').localeCompare(b.group || '') || a.name.localeCompare(b.name))) {
    const g = c.group || (kind === 'uit' ? 'Overig' : '');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  // Groepen in de volgorde waarin ze zijn ingesteld (data.settings.groupOrder), de rest daarna
  const order = data.settings.groupOrder || [];
  return [...groups].sort((a, b) => {
    const ia = order.indexOf(a[0]);
    const ib = order.indexOf(b[0]);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a[0].localeCompare(b[0]);
  });
}

// ---------- Jaar ----------

function renderYear() {
  const years = yearRange();
  if (!years.includes(yearViewYear)) yearViewYear = Number(currentMonth().slice(0, 4));
  $('#year-select').innerHTML = years.map(y => `<option value="${y}" ${y === yearViewYear ? 'selected' : ''}>${y}</option>`).join('');
  $('#year-mode').textContent = yearPlanMode ? '✓ Klaar met plannen' : 'Planning bewerken';
  $('#year-mode').classList.toggle('primary', yearPlanMode);
  $('#year-copy-plan').hidden = !yearPlanMode;
  $('#year-show-empty').checked = yearShowEmpty;

  const months = Array.from({ length: 12 }, (_, i) => monthKey(yearViewYear, i + 1));
  const summaries = months.map(yearPlanMode ? planSummary : monthSummary);
  const head = `<tr><th class="cat-col">${yearPlanMode ? 'Planning ' + yearViewYear : 'Categorie'}</th>${months.map((m, i) => {
    const s = summaries[i];
    const badge = yearPlanMode ? '' : s.source === 'bank' ? 'bank' : s.source === 'handmatig' ? 'excel' : s.planned ? 'plan' : '';
    return `<th class="num">${MONTHS_SHORT[i]}${badge ? `<small class="src src-${badge}">${badge}</small>` : ''}</th>`;
  }).join('')}<th class="num">Totaal</th></tr>`;

  const rows = [];
  const section = title => rows.push(`<tr class="section"><th colspan="14">${esc(title)}</th></tr>`);
  const groupRow = title => rows.push(`<tr class="group"><td colspan="14">${esc(title)}</td></tr>`);
  const catRow = (c, sign) => {
    const values = months.map(m => (yearPlanMode ? planAmount(m, c.id) : amountFor(m, c.id)) * sign);
    const total = sum(values, v => v);
    if (!yearPlanMode && !yearShowEmpty && values.every(v => Math.abs(v) < 0.005)) return;
    rows.push(`<tr><td class="cat-col">${esc(c.name)}${c.kind === 'uit' && !c.fixed ? ' <span class="muted" title="Extra (variabel)">*</span>' : ''}</td>${
      months.map((m, i) => yearPlanMode
        ? `<td class="num"><input class="plan-input" data-plan-cat="${c.id}" data-plan-month="${i}" inputmode="decimal" value="${values[i] ? String(Math.round(values[i] * 100) / 100).replace('.', ',') : ''}" aria-label="${esc(c.name)} ${MONTHS_SHORT[i]}"></td>`
        : `<td class="num cell ${summaries[i].planned ? 'planned' : ''}" data-cell-cat="${c.id}" data-cell-month="${m}" tabindex="0">${plain(values[i])}</td>`).join('')
    }<td class="num total">${plain(total)}</td></tr>`);
  };
  const uncatRow = (key, label, sign) => {
    if (yearPlanMode) return;
    const values = months.map(m => (actualByCategory(m)?.get(key) || 0) * sign);
    if (values.every(v => Math.abs(v) < 0.005)) return;
    rows.push(`<tr class="uncat"><td class="cat-col">${label}</td>${values.map((v, i) =>
      `<td class="num cell" data-cell-cat="${key}" data-cell-month="${months[i]}" tabindex="0">${plain(v)}</td>`).join('')}<td class="num total">${plain(sum(values, v => v))}</td></tr>`);
  };
  const totalRow = (label, values, cls = '') => rows.push(`<tr class="totals ${cls}"><td class="cat-col">${label}</td>${
    values.map(v => `<td class="num">${esc(plain(v))}</td>`).join('')}<td class="num">${esc(plain(sum(values, v => v)))}</td></tr>`);
  const signedRow = (label, values, cls = '') => rows.push(`<tr class="totals ${cls}"><td class="cat-col">${label}</td>${
    values.map(v => `<td class="num">${signed(v)}</td>`).join('')}<td class="num">${signed(sum(values, v => v))}</td></tr>`);

  section('Inkomsten');
  for (const [, cats] of groupedCategories('in')) cats.forEach(c => catRow(c, 1));
  uncatRow(UNCAT_IN, 'Zonder categorie', 1);
  totalRow('Totaal inkomsten', summaries.map(s => s.income));

  section('Uitgaven');
  for (const [group, cats] of groupedCategories('uit')) {
    const before = rows.length;
    groupRow(group);
    const afterHeader = rows.length;
    cats.forEach(c => catRow(c, -1));
    if (rows.length === afterHeader) rows.length = before;   // lege groep niet tonen
  }
  uncatRow(UNCAT_OUT, 'Zonder categorie', -1);
  totalRow('Vaste lasten', summaries.map(s => s.fixed));
  totalRow('Extra uitgaven', summaries.map(s => s.variable));
  totalRow('Totaal uitgaven', summaries.map(s => s.expense), 'strong');

  const transfers = data.categories.filter(c => c.kind === 'overboeking');
  if (transfers.length) {
    section('Sparen en beleggen');
    transfers.sort((a, b) => a.name.localeCompare(b.name)).forEach(c => catRow(c, -1));
    totalRow('Totaal gespaard en belegd', summaries.map(s => s.invest));
  }

  if (!yearPlanMode) {
    section('Resultaat');
    signedRow('Over houden', summaries.map(s => s.over), 'strong');
    rows.push(`<tr class="totals"><td class="cat-col">Vermogen (einde maand)</td>${months.map(m =>
      `<td class="num ${m > currentMonth() ? 'planned' : ''}">${esc(plain(wealthAt(m)))}</td>`).join('')}<td class="num"></td></tr>`);
  }

  $('#year-view').innerHTML = `
    <div class="table-wrap year-wrap"><table class="table year-table ${yearPlanMode ? 'plan-mode' : ''}">
      <thead>${head}</thead><tbody>${rows.join('')}</tbody>
    </table></div>
    <p class="muted small">${yearPlanMode
      ? 'Vul per maand het verwachte bedrag in (uitgaven als positief getal). Een bedrag in de eerste kolom van een regel kun je met “→” naar alle maanden kopiëren. Een jaar zonder eigen planning neemt die van het jaar ervoor over.'
      : 'Schuin en lichter = planning. Bovenaan elke maand staat waar de bedragen vandaan komen: <strong>bank</strong> (geïmporteerde transacties), <strong>excel</strong> (handmatig of uit je oude Excel) of <strong>plan</strong>. Klik op een bedrag om het te bekijken of aan te passen. * = extra (variabele) uitgave.'}</p>`;
  if (yearPlanMode) addFillButtons();
}

// Een klein knopje per regel: het eerste bedrag naar alle maanden kopiëren
function addFillButtons() {
  $$('#year-view tbody tr').forEach(tr => {
    const first = tr.querySelector('.plan-input');
    if (!first) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fill-btn';
    btn.textContent = '→';
    btn.title = 'Bedrag van januari naar alle maanden kopiëren';
    btn.dataset.fillCat = first.dataset.planCat;
    tr.querySelector('.cat-col').appendChild(btn);
  });
}

function setPlan(year, categoryId, monthIdx, amount) {
  const plans = data.plans[year] ||= {};
  // Begin met wat er nu geldt (eventueel overgenomen van een eerder jaar)
  const current = plans[categoryId] || (planFor(year, categoryId) || Array(12).fill(0)).slice();
  current[monthIdx] = amount;
  plans[categoryId] = current;
}

function onPlanInput(e) {
  const input = e.target.closest('.plan-input');
  if (!input) return;
  const c = getCategory(input.dataset.planCat);
  const value = BankImport.parseAmount(input.value) || 0;
  const sign = c.kind === 'in' ? 1 : -1;
  setPlan(String(yearViewYear), c.id, Number(input.dataset.planMonth), Math.round(value * sign * 100) / 100);
  invalidateModel();
  dirty = true;
  flushSave();
  // Totalen bijwerken. Pas daarna, zodat de cursor al in het volgende vakje staat (Tab);
  // na het opnieuw tekenen zetten we hem daar terug.
  setTimeout(() => {
    const a = document.activeElement;
    const keep = a?.dataset?.planCat ? `[data-plan-cat="${a.dataset.planCat}"][data-plan-month="${a.dataset.planMonth}"]` : null;
    renderYear();
    const again = keep && $(`#year-view ${keep}`);
    if (again) { again.focus(); again.select(); }
  }, 0);
}

function onFillPlan(categoryId) {
  const c = getCategory(categoryId);
  const year = String(yearViewYear);
  const first = planAmount(monthKey(year, 1), categoryId);
  data.plans[year] ||= {};
  data.plans[year][c.id] = Array(12).fill(first);
  commit();
}

function copyPlanFromPreviousYear() {
  const year = String(yearViewYear);
  const source = Object.keys(data.plans).filter(y => y < year).sort().at(-1);
  if (!source) return alert('Er is geen eerder jaar met een planning.');
  if (data.plans[year] && !confirm(`De planning van ${year} vervangen door die van ${source}?`)) return;
  data.plans[year] = JSON.parse(JSON.stringify(data.plans[source]));
  commit();
}

// ---------- Eén vakje: bekijken en aanpassen ----------

function openCell(categoryId, month) {
  cellCtx = { categoryId, month };
  const c = getCategory(categoryId);
  const name = c?.name ?? 'Zonder categorie';
  const sign = (c?.kind ?? (categoryId === UNCAT_IN ? 'in' : 'uit')) === 'in' ? 1 : -1;
  const source = monthSource(month);
  const txs = data.transactions.filter(t => monthOf(t.date) === month &&
    (getCategory(t.categoryId) ? t.categoryId === categoryId : (categoryId === (t.amount < 0 ? UNCAT_OUT : UNCAT_IN))));
  const manual = data.manual[month]?.[categoryId];

  $('#cell-title').textContent = `${name} – ${monthLabel(month)}`;
  $('#cell-body').innerHTML = `
    ${source === 'bank'
      ? `<p class="small">Deze maand komt uit je <strong>bankafschrift</strong>${txs.length ? ':' : '; voor deze categorie zijn er geen transacties.'}</p>
         ${txs.length ? `<ul class="mini">${txs.sort((a, b) => a.date.localeCompare(b.date)).map(t => `
           <li class="clickable" data-tx="${t.id}"><span class="grow">${esc(t.counterparty || t.description || '–')}<small>${esc(shortDate(t.date))}</small></span><strong>${signed(t.amount)}</strong></li>`).join('')}</ul>` : ''}`
      : `<p class="small">${source === 'handmatig' ? 'Deze maand is <strong>handmatig</strong> ingevuld (bijv. uit je oude Excel).' : 'Voor deze maand zijn er nog geen werkelijke bedragen.'}
           Importeer je later een bankafschrift van deze maand, dan tellen alleen de banktransacties.</p>`}
    ${c ? `
      <div class="form-grid">
        ${source !== 'bank' ? `<label>Werkelijk bedrag (€)<input id="cell-actual" inputmode="decimal" value="${manual != null ? String(Math.abs(manual)).replace('.', ',') : ''}" placeholder="leeg = niets"></label>` : ''}
        <label>Planning (€)<input id="cell-plan" inputmode="decimal" value="${planAmount(month, categoryId) ? String(Math.abs(planAmount(month, categoryId))).replace('.', ',') : ''}" placeholder="leeg = niets"></label>
      </div>` : ''}`;
  $('#cell-sign-hint').textContent = sign > 0 ? 'Inkomsten als positief getal.' : 'Uitgaven als positief getal; een terugbetaling als negatief getal.';
  $('#cell-save').hidden = !c;
  $('#dlg-cell').showModal();
}

function saveCell() {
  const { categoryId, month } = cellCtx;
  const c = getCategory(categoryId);
  const sign = c.kind === 'in' ? 1 : -1;
  const actualInput = $('#cell-actual');
  if (actualInput) {
    const v = BankImport.parseAmount(actualInput.value);
    data.manual[month] ||= {};
    if (v == null) delete data.manual[month][categoryId];
    else data.manual[month][categoryId] = Math.round(v * sign * 100) / 100;
    if (!Object.keys(data.manual[month]).length) delete data.manual[month];
  }
  const plan = BankImport.parseAmount($('#cell-plan').value) || 0;
  setPlan(month.slice(0, 4), categoryId, monthIndex(month), Math.round(plan * sign * 100) / 100);
  $('#dlg-cell').close();
  commit();
}

// ---------- Loonstroken ----------

function salaryCategory() {
  return getCategory(data.settings.salaryCategoryId) || data.categories.find(c => c.kind === 'in' && /salaris|loon/i.test(c.name));
}

function renderPayslips() {
  const years = yearRange();
  if (!years.includes(payslipYear)) payslipYear = Number(currentMonth().slice(0, 4));
  $('#payslip-year').innerHTML = years.map(y => `<option value="${y}" ${y === payslipYear ? 'selected' : ''}>${y}</option>`).join('');
  const salary = salaryCategory();
  $('#payslip-salary-cat').innerHTML = data.categories.filter(c => c.kind === 'in')
    .map(c => `<option value="${c.id}" ${c.id === salary?.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');

  const months = Array.from({ length: 12 }, (_, i) => monthKey(payslipYear, i + 1));
  const totals = Object.fromEntries(PAYSLIP_FIELDS.map(([k]) => [k, 0]));
  let received = 0;
  const rows = months.map((m, i) => {
    const p = data.payslips[m];
    const got = salary && isActual(m) ? amountFor(m, salary.id) : null;
    if (got != null) received += got;
    if (p) PAYSLIP_FIELDS.forEach(([k]) => { totals[k] += Number(p[k]) || 0; });
    const check = p && got != null
      ? Math.abs((p.net || 0) - got) < 1 ? '<span class="ok" title="Netto komt overeen met wat er binnenkwam">✓</span>'
        : `<span class="over-label" title="Verschil met wat er binnenkwam">≠ ${esc(money(got - (p.net || 0)))}</span>`
      : '';
    return `<tr class="clickable" data-payslip="${m}">
      <td>${MONTHS_SHORT[i]}</td>
      ${PAYSLIP_FIELDS.map(([k]) => `<td class="num">${p ? esc(plain(p[k] || 0)) : ''}</td>`).join('')}
      <td class="num">${got != null ? esc(plain(got)) : ''}</td><td>${check}</td>
    </tr>`;
  }).join('');
  $('#payslip-view').innerHTML = `
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Maand</th>${PAYSLIP_FIELDS.map(([, label]) => `<th class="num">${label}</th>`).join('')}<th class="num">Ontvangen</th><th></th></tr></thead>
      <tbody>${rows}
        <tr class="totals"><td>Totaal</td>${PAYSLIP_FIELDS.map(([k]) => `<td class="num">${esc(plain(totals[k]))}</td>`).join('')}<td class="num">${esc(plain(received))}</td><td></td></tr>
      </tbody>
    </table></div>
    <p class="muted small">Klik op een maand om de loonstrook in te vullen. “Ontvangen” is wat er volgens je transacties (of je oude Excel)
      binnenkwam in de categorie hierboven; ✓ betekent dat het netto van je loonstrook overeenkomt.</p>`;
}

function openPayslip(month) {
  payslipMonth = month;
  const p = data.payslips[month] || {};
  $('#payslip-title').textContent = `Loonstrook ${monthLabel(month)}`;
  const f = $('#form-payslip').elements;
  for (const [k] of PAYSLIP_FIELDS) f[k].value = p[k] ?? '';
  $('#btn-delete-payslip').hidden = !data.payslips[month];
  updatePayslipSuggestion();
  $('#dlg-payslip').showModal();
}

// Netto volgens de loonstrook: bruto + vergoedingen + vakantiegeld - loonheffing - pensioen
function updatePayslipSuggestion() {
  const f = $('#form-payslip').elements;
  const n = k => num(f[k].value) || 0;
  const suggestion = n('gross') + n('allowances') + n('holidayPay') - n('tax') - n('pension');
  $('#payslip-suggestion').textContent = n('gross')
    ? `Berekend: bruto + vergoedingen + vakantiegeld − loonheffing − pensioen = ${money(suggestion)}. Neem het netto over van je loonstrook.`
    : '';
}

function onPayslipSubmit(e) {
  e.preventDefault();
  const f = e.target.elements;
  const p = {};
  for (const [k] of PAYSLIP_FIELDS) p[k] = num(f[k].value) || 0;
  data.payslips[payslipMonth] = p;
  $('#dlg-payslip').close();
  commit();
}

function deletePayslip() {
  if (!confirm('Deze loonstrook verwijderen?')) return;
  delete data.payslips[payslipMonth];
  $('#dlg-payslip').close();
  commit();
}
