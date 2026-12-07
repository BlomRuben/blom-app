'use strict';

// ============================================================
//  Financiën – tabblad Meerjaren
//  Per jaar inkomen, uitgaven, sparen en beleggen, wat er over
//  blijft en je vermogen, met grafieken en je doelen. Jaren (en
//  maanden) in de toekomst zijn een prognose op basis van je
//  planning en het verwachte rendement van je rekeningen.
// ============================================================

const CHART_INCOME = '#2563a6';   // inkomsten (blauw)
const CHART_EXPENSE = '#c2410c';  // uitgaven (oranje); samen goed te onderscheiden, ook bij kleurenblindheid

function compactMoney(n) {
  const abs = Math.abs(n);
  const s = abs >= 1000 ? `€ ${Math.round(abs / 1000).toLocaleString('nl-NL')}k` : `€ ${Math.round(abs)}`;
  return n < 0 ? `−${s}` : s;
}

// Mooie verdeling van de y-as: 0 en 4 à 5 ronde stappen
function niceTicks(min, max) {
  const span = Math.max(max - min, 1);
  const raw = span / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(f => f * pow).find(s => s >= raw);
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(Math.round(v * 100) / 100);
  // Altijd minstens twee waarden, ook als alles 0 is (anders deelt de grafiek door nul)
  if (ticks.length < 2 || ticks.at(-1) < max) ticks.push(Math.round((ticks.at(-1) + step) * 100) / 100);
  return ticks;
}

function renderMultiYear() {
  const years = yearRange();
  const nowYear = Number(currentMonth().slice(0, 4));
  const goal = data.goals[0];
  if (!data.transactions.length && !Object.keys(data.manual).length && !Object.keys(data.plans).length) {
    $('#multi-view').innerHTML = `<div class="empty-state card"><h2>Nog geen gegevens</h2>
      <p>Importeer een bankafschrift of vul onder Jaar je planning in. Dan zie je hier per jaar je inkomsten,
        uitgaven en vermogen, en een prognose voor de komende jaren.</p></div>`;
    return;
  }
  const rows = years.map(y => {
    const s = yearSummary(y);
    const end = wealthAt(monthKey(y, 12));
    return { ...s, end, ratio: s.income > 0 ? (s.income - s.expense) / s.income : null };
  });

  $('#multi-view').innerHTML = `
    ${renderGoals()}
    <div class="table-wrap"><table class="table multi-table">
      <thead><tr><th>Jaar</th><th class="num">Inkomsten</th><th class="num">Uitgaven</th><th class="num">Gespaard en belegd</th>
        <th class="num">Over houden</th><th class="num" title="(inkomsten − uitgaven) / inkomsten">Spaarquote</th>
        <th class="num">Vermogen eind jaar</th>${goal ? `<th class="num">${esc(goal.name)}</th>` : ''}</tr></thead>
      <tbody>${rows.map(r => `
        <tr class="clickable ${r.year > nowYear ? 'planned' : ''}" data-goto-year="${r.year}">
          <td>${r.year}${r.year === nowYear ? ' <span class="badge">lopend</span>' : r.year > nowYear ? ' <span class="badge">prognose</span>' : ''}</td>
          <td class="num">${money(r.income)}</td>
          <td class="num">${money(r.expense)}</td>
          <td class="num">${money(r.invest)}</td>
          <td class="num">${signed(r.over)}</td>
          <td class="num">${r.ratio == null ? '–' : `${Math.round(r.ratio * 100)}%`}</td>
          <td class="num">${money(r.end)}</td>
          ${goal ? `<td class="num">${Math.round(r.end / goal.amount * 100)}%</td>` : ''}
        </tr>`).join('')}
      </tbody>
    </table></div>
    <p class="muted small">Klik op een jaar voor het jaaroverzicht. “Over houden” is wat er overblijft na uitgaven én sparen/beleggen,
      zoals in je Excel. De spaarquote telt sparen en beleggen wél als gespaard.</p>

    <div class="card chart-card">
      <h3>Vermogen per maand</h3>
      ${wealthChart(goal)}
    </div>
    <div class="cards chart-pair">
      <div class="card chart-card"><h3>Inkomsten en uitgaven per jaar</h3>${incomeExpenseChart(rows, nowYear)}</div>
      <div class="card chart-card"><h3>Over houden per jaar</h3>${overChart(rows, nowYear)}</div>
    </div>`;
}

function renderGoals() {
  if (!data.goals.length) {
    return `<p class="muted small">Tip: stel onder Instellingen een doel in, zoals eigen geld voor een huis. Dan zie je hier wanneer je het haalt.</p>`;
  }
  const now = currentMonth();
  return `<div class="cards goals">${data.goals.map(g => {
    const have = wealthAt(now);
    const pct = Math.max(0, Math.min(1, have / g.amount));
    const reached = goalReachedMonth(g);
    return `<div class="card goal">
      <div class="card-head"><h3 class="grow">${esc(g.name)}</h3><strong>${Math.round(have / g.amount * 100)}%</strong></div>
      <div class="budget-track" title="${esc(money(have))} van ${esc(money(g.amount))}"><div class="budget-fill" style="width:${pct * 100}%"></div></div>
      <p class="small">${esc(money(have))} van ${esc(money(g.amount))} ·
        ${have >= g.amount ? '<span class="ok">✓ gehaald</span>'
          : reached ? `naar verwachting gehaald in <strong>${esc(monthLabel(reached).toLowerCase())}</strong>`
          : 'met deze planning nog niet gehaald binnen de prognose'}</p>
    </div>`;
  }).join('')}</div>`;
}

// ---------- Grafieken (SVG) ----------

function wealthChart(goal) {
  const points = projection().months;
  if (points.length < 2) return '<p class="muted">Nog te weinig gegevens voor een grafiek.</p>';
  const W = 960, H = 300, L = 70, R = 16, T = 16, B = 30;
  const values = points.map(p => p.total);
  const ticks = niceTicks(Math.min(0, ...values), Math.max(...values, goal?.amount ?? 0));
  const yMin = ticks[0], yMax = ticks.at(-1);
  const x = i => L + (i / (points.length - 1)) * (W - L - R);
  const y = v => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
  const now = currentMonth();
  const split = Math.max(0, points.findIndex(p => p.month > now) - 1);
  const path = list => list.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const actual = points.slice(0, split + 1).map((p, i) => [i, p.total]);
  const future = points.slice(split).map((p, i) => [i + split, p.total]);
  const yearStarts = points.map((p, i) => [p, i]).filter(([p]) => p.month.endsWith('-01'));
  const step = Math.ceil(yearStarts.length / 10);
  const colW = (W - L - R) / (points.length - 1);

  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vermogen per maand, van ${esc(monthLabel(points[0].month))} tot ${esc(monthLabel(points.at(-1).month))}">
    ${ticks.map(t => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${compactMoney(t)}</text>`).join('')}
    ${yearStarts.filter((_, k) => k % step === 0).map(([p, i]) => `<line class="tick" x1="${x(i)}" x2="${x(i)}" y1="${H - B}" y2="${H - B + 4}"/><text class="axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${p.month.slice(0, 4)}</text>`).join('')}
    ${goal ? `<line class="goal-line" x1="${L}" x2="${W - R}" y1="${y(goal.amount)}" y2="${y(goal.amount)}"/>
      <text class="axis goal-label" x="${L + 6}" y="${y(goal.amount) - 6}" text-anchor="start">${esc(goal.name)}: ${esc(money(goal.amount))}</text>` : ''}
    <path class="line actual" d="${path(actual)}"/>
    ${future.length > 1 ? `<path class="line projected" d="${path(future)}"/>` : ''}
    ${points.map((p, i) => `<rect class="hit" x="${x(i) - colW / 2}" y="${T}" width="${colW}" height="${H - T - B}"><title>${esc(monthLabel(p.month))}: ${esc(money(p.total))}${p.projected ? ' (prognose)' : ''}</title></rect>`).join('')}
  </svg>
  <p class="legend-line small muted"><span class="key key-solid"></span> werkelijk / berekend tot nu
    <span class="key key-dashed"></span> prognose ${goal ? '<span class="key key-goal"></span> doel' : ''}</p>`;
}

function barFrame(rows, values, W, H, L, B, T) {
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const yMin = ticks[0], yMax = ticks.at(-1);
  const y = v => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
  const slot = (W - L - 10) / rows.length;
  const axis = ticks.map(t => `<line class="grid" x1="${L}" x2="${W - 10}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${compactMoney(t)}</text>`).join('');
  return { y, slot, axis };
}

function incomeExpenseChart(rows, nowYear) {
  const W = 460, H = 260, L = 58, B = 28, T = 12;
  const { y, slot, axis } = barFrame(rows, rows.flatMap(r => [r.income, r.expense]), W, H, L, B, T);
  const bw = Math.min(22, slot / 3);
  return `<p class="legend-line small"><span class="key" style="background:${CHART_INCOME}"></span> Inkomsten
      <span class="key" style="background:${CHART_EXPENSE}"></span> Uitgaven</p>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Inkomsten en uitgaven per jaar">
    ${axis}
    ${rows.map((r, i) => {
      const cx = L + slot * i + slot / 2;
      const op = r.year > nowYear ? ' opacity="0.5"' : '';
      return `<g${op}>
        <rect x="${cx - bw - 1}" y="${y(r.income)}" width="${bw}" height="${Math.max(0, y(0) - y(r.income))}" rx="2" fill="${CHART_INCOME}"><title>${r.year} inkomsten: ${esc(money(r.income))}</title></rect>
        <rect x="${cx + 1}" y="${y(r.expense)}" width="${bw}" height="${Math.max(0, y(0) - y(r.expense))}" rx="2" fill="${CHART_EXPENSE}"><title>${r.year} uitgaven: ${esc(money(r.expense))}</title></rect>
      </g><text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${r.year}</text>`;
    }).join('')}
  </svg>`;
}

function overChart(rows, nowYear) {
  const W = 460, H = 260, L = 58, B = 28, T = 18;
  const { y, slot, axis } = barFrame(rows, rows.map(r => r.over), W, H, L, B, T);
  const bw = Math.min(30, slot * 0.55);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Over houden per jaar">
    ${axis}
    ${rows.map((r, i) => {
      const cx = L + slot * i + slot / 2;
      const top = Math.min(y(r.over), y(0));
      return `<g${r.year > nowYear ? ' opacity="0.5"' : ''}>
        <rect class="bar-over" x="${cx - bw / 2}" y="${top}" width="${bw}" height="${Math.abs(y(r.over) - y(0))}" rx="2"><title>${r.year}: ${esc(money(r.over))}</title></rect>
        <text class="value" x="${cx}" y="${r.over >= 0 ? top - 4 : top + Math.abs(y(r.over) - y(0)) + 12}" text-anchor="middle">${compactMoney(r.over)}</text>
      </g><text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${r.year}</text>`;
    }).join('')}
  </svg>`;
}
