"""
Zet het Excel-bestand met jaarfinanciën (tabbladen FIN-JJJJ, CFG-Doelen) om naar
de gegevens van de module Financiën.

Gebruik:
  pip install openpyxl
  python tools/excel_naar_financien.py Financien.xlsx                 -> data/financien-uit-excel.json
  python tools/excel_naar_financien.py Financien.xlsx --gebruiker ID  -> meteen in de lokale testserver

Het JSON-bestand zet je in de app terug met Financiën -> Instellingen -> Back-up terugzetten.
Dat vervangt de financiële gegevens van dat account.

Wat het doet:
- Jaren tot en met het huidige jaar worden werkelijke bedragen per maand ("handmatig"),
  latere jaren worden de planning.
- Per jaarblad: inkomsten volgens de formule van "Totaal Netto Inkomen", uitgaven per
  groep (de kopjes zoals Fundamenteel, Sport, Fun), vaste lasten volgens de formule van
  "Vaste lasten", de loonstrook (bruto, vergoedingen, vakantiegeld, loonheffing,
  pensioen, auto van de zaak) en de standen van de rekeningen.
- Alleen standen die echt zijn ingetypt worden overgenomen; berekende standen (formules)
  rekent de app zelf uit met het rendement uit die formules.
- Beleggen (aandelen, crypto) wordt een overboeking naar de beleggingsrekening.
- Achteraf vergelijkt het de totalen per maand met die in het Excel-bestand.

Het Excel-bestand en de uitvoer bevatten je financiële gegevens: ze staan in .gitignore.
"""

import argparse
import json
import re
import shutil
import sys
from datetime import date
from pathlib import Path

try:
    import openpyxl
except ImportError:
    sys.exit('Installeer eerst openpyxl: pip install openpyxl')

MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus',
          'september', 'oktober', 'november', 'december']
CURRENT_YEAR = date.today().year

# Namen die in verschillende jaren anders heten, maar hetzelfde zijn
CATEGORY_ALIASES = {
    'trainingpeaks join': 'Trainingpeaks',
    'jva/helsdingen lidmaatschap': 'JVA lidmaatschap',
    'feestjes': 'Feestjes & uitjes',
    'uitjes': 'Feestjes & uitjes',
    'verzorging': 'Verzorging & Wonen',
    'icloud & domeinnaam': 'iCloud, domeinnaam & Bitwarden',
    'icloud & domeinnaam & bitwarden': 'iCloud, domeinnaam & Bitwarden',
    'icloud': 'iCloud, domeinnaam & Bitwarden',
    'domeinnaam': 'iCloud, domeinnaam & Bitwarden',
    'jv lidmaatschap 1x per jaar': 'JV lidmaatschap',
    'it abbonementen': 'IT-abonnementen',
    'telefoon abbonement': 'Telefoonabonnement',
    'investeren aandelen': 'Beleggen Trading 212',
    'aandelen': 'Beleggen Trading 212',
    'investeren crypto': 'Beleggen crypto (Bitvavo)',
}
INCOME_ALIASES = {
    'tredion vakantiegeld': 'Vakantiegeld',
    'vakantiegeld': 'Vakantiegeld',
    'verkoop': 'Verkoop',
    'extra': 'Extra inkomsten',
    'extra /zorgtoeslag': 'Extra / zorgtoeslag',
    'stuffie / zorgtoeslag': 'Stuffie / zorgtoeslag',
}
GROUP_ALIASES = {'fundementeel': 'Fundamenteel'}
# Beleggen: naar welke rekening het geld gaat
TRANSFER_ACCOUNTS = {'Beleggen Trading 212': 'trading212', 'Beleggen crypto (Bitvavo)': 'bitvavo'}
ACCOUNTS = {
    'betaalrekening': ('betaalrekening', 'Betaalrekening', 'betaal'),
    'spaarrekening': ('spaarrekening', 'Spaarrekening', 'spaar'),
    'betaal- en spaarrekening': ('spaarrekening', 'Spaarrekening', 'spaar'),
    'trading212': ('trading212', 'Trading 212', 'belegging'),
    'bitvavo': ('bitvavo', 'Bitvavo', 'crypto'),
}
SALARY = 'Salaris (netto)'


def clean(label):
    """'Trainingpeaks* Join*  ' -> 'trainingpeaks join' (voor vergelijken)."""
    return re.sub(r'\s+', ' ', str(label).replace('*', '')).strip().lower()


def display(label):
    return re.sub(r'\s+', ' ', str(label).replace('*', '')).strip()


def slug(text):
    return 'xl-' + re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')


def refs(formula):
    """Rijnummers uit een formule als '=C17+C18+C20' (alleen kolom C)."""
    if not isinstance(formula, str) or not formula.startswith('=') or 'SUM(' in formula.upper():
        return None
    return {int(n) for n in re.findall(r'\bC(\d+)\b', formula)}


def number(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


class Converter:
    def __init__(self, path):
        self.values = openpyxl.load_workbook(path, data_only=True)
        self.formulas = openpyxl.load_workbook(path, data_only=False)
        self.categories = {}        # naam -> categorie
        self.manual = {}            # 'JJJJ-MM' -> {id: bedrag}
        self.plans = {}             # 'JJJJ' -> {id: [12]}
        self.payslips = {}
        self.snapshots = {}         # rekening-sleutel -> {maand: stand}
        self.rates = {}             # rekening-sleutel -> factor per maand
        self.account_seen = {}      # rekening-sleutel -> (naam, soort)
        self.group_order = []
        self.checks = []            # (jaar, maand, wat, excel, app)

    # ---------- Categorieën ----------

    def category(self, name, kind, group=None, fixed=None, year=0):
        c = self.categories.get(name)
        if not c:
            c = self.categories[name] = {'id': slug(name), 'name': name, 'kind': kind, 'budget': None,
                                         'group': '', 'fixed': False, 'accountId': None, '_year': -1}
        # De indeling van het nieuwste jaar wint
        if year >= c['_year']:
            if group is not None:
                c['group'] = group
            if fixed is not None:
                c['fixed'] = fixed
            c['_year'] = year
        return c

    def put(self, year, month_idx, category, amount):
        if amount is None or abs(amount) < 0.005:
            return
        if year <= CURRENT_YEAR:
            m = f'{year}-{month_idx + 1:02d}'
            bucket = self.manual.setdefault(m, {})
            bucket[category['id']] = round(bucket.get(category['id'], 0) + amount, 2)
        else:
            arr = self.plans.setdefault(str(year), {}).setdefault(category['id'], [0] * 12)
            arr[month_idx] = round(arr[month_idx] + amount, 2)

    # ---------- Eén jaarblad ----------

    def sheet(self, year):
        v = self.values[f'FIN-{year}']
        f = self.formulas[f'FIN-{year}']
        label = lambda r: v.cell(r, 1).value
        rows = {clean(label(r)): r for r in range(1, v.max_row + 1) if label(r)}

        def find(prefix):
            return next((r for key, r in rows.items() if key.startswith(prefix)), None)

        income_head, expense_head, account_head = find('inkomen'), find('uitgaven'), find('rekening')
        net_row, total_income_row = find('inkomen netto loon'), find('totaal netto inkomen')
        fixed_row, extra_row, total_expense_row = find('vaste lasten'), find('extra uitgaven'), find('totaal uitgaven')
        # Kolommen van de maanden uit de kopregel van Uitgaven
        cols = {}
        for c in range(1, v.max_column + 1):
            h = v.cell(expense_head, c).value
            if isinstance(h, str) and h.strip().lower() in MONTHS:
                cols[MONTHS.index(h.strip().lower())] = c
        month_values = lambda r: [number(v.cell(r, cols[i]).value) for i in range(12)]

        # ---- Inkomsten ----
        parts = refs(f.cell(total_income_row, 3).value)
        if parts is None:
            # Geen formule (bijv. 2024): nettoloon plus de losse inkomstenregels
            parts = {net_row} | {r for r in range(income_head + 1, net_row)
                                 if re.search(r'vakantie|verkoop|zorgtoeslag|extra', clean(label(r) or ''))}
        for r in sorted(parts):
            key = clean(label(r))
            name = SALARY if r == net_row else INCOME_ALIASES.get(key, display(label(r)))
            cat = self.category(name, 'in', group='', year=year)
            for i, amount in enumerate(month_values(r)):
                self.put(year, i, cat, amount)

        # Loonstrook (alleen werkelijke jaren)
        if year <= CURRENT_YEAR:
            fields = {'gross': 'bruto', 'allowances': 'reis', 'holidayPay': 'vakantiegeld', 'tax': 'loonheffing',
                      'pension': 'pensioen', 'carBenefit': 'auto van de zaak'}
            found = {k: find_in(rows, word, income_head, net_row) for k, word in fields.items()}
            if not found['allowances']:
                found['allowances'] = find_in(rows, 'vergoeding', income_head, net_row)
            nets = month_values(net_row)
            for i in range(12):
                if nets[i] is None:
                    continue
                slip = {k: abs(month_values(r)[i] or 0) if r else 0 for k, r in found.items()}
                slip['net'] = nets[i]
                if slip['gross'] or slip['net']:
                    self.payslips[f'{year}-{i + 1:02d}'] = {k: round(x, 2) for k, x in slip.items()}

        # ---- Uitgaven ----
        fixed_rows = refs(f.cell(fixed_row, 3).value)
        group = 'Overig'
        for r in range(expense_head + 1, fixed_row):
            text = label(r)
            if text is None or not str(text).strip():
                continue
            values = month_values(r)
            if all(x is None for x in values) and number(v.cell(r, 2).value) is None:
                group = GROUP_ALIASES.get(clean(text), display(text))
                if group not in self.group_order:
                    self.group_order.append(group)
                continue
            key = clean(text)
            name = CATEGORY_ALIASES.get(key, display(text))
            if name in TRANSFER_ACCOUNTS:
                cat = self.category(name, 'overboeking', group='Sparen en beleggen', year=year)
                cat['accountId'] = 'xl-acc-' + TRANSFER_ACCOUNTS[name]
            elif key.startswith('inkomsten'):
                cat = self.category(name, 'in', group='', year=year)
            else:
                fixed = (r in fixed_rows) if fixed_rows is not None else ('*' not in str(text))
                cat = self.category(name, 'uit', group=group, fixed=fixed, year=year)
            sign = 1 if cat['kind'] == 'in' else -1
            for i, amount in enumerate(values):
                self.put(year, i, cat, None if amount is None else sign * amount)

        # ---- Rekeningen ----
        if account_head:
            r = account_head + 1
            while r <= v.max_row and not clean(label(r) or '').startswith('totaal'):
                key = clean(label(r) or '')
                if key in ACCOUNTS:
                    acc_key, acc_name, acc_type = ACCOUNTS[key]
                    self.account_seen[acc_key] = (acc_name, acc_type)
                    for i in range(12):
                        cell_f = f.cell(r, cols[i]).value
                        value = number(v.cell(r, cols[i]).value)
                        typed = value is not None and not (isinstance(cell_f, str) and cell_f.startswith('='))
                        if typed and year <= CURRENT_YEAR:
                            self.snapshots.setdefault(acc_key, {})[f'{year}-{i + 1:02d}'] = round(value, 2)
                        factor = re.search(r'\*\s*(1\.\d+)', str(cell_f or ''))
                        # Rendement uit de formule; het huidige jaar (of het laatste daarvoor) wint
                        if factor and year <= max(CURRENT_YEAR, min(self.formula_years())):
                            self.rates[acc_key] = float(factor.group(1))
                r += 1

        # ---- Controle: totalen per maand vergelijken met Excel ----
        excel_in, excel_out = month_values(total_income_row), month_values(total_expense_row)
        for i in range(12):
            app_in = app_out = 0.0
            for c in self.categories.values():
                amount = self.amount(year, i, c['id'])
                if c['kind'] == 'in':
                    app_in += amount
                else:
                    app_out -= amount   # uitgaven + beleggen, zoals "Totaal Uitgaven" in Excel
            for what, excel, app in (('inkomsten', excel_in[i], app_in), ('uitgaven', excel_out[i], app_out)):
                if excel is not None and abs(excel - app) > 0.01:
                    self.checks.append((year, i + 1, what, excel, app))

    def amount(self, year, i, cat_id):
        if year <= CURRENT_YEAR:
            return self.manual.get(f'{year}-{i + 1:02d}', {}).get(cat_id, 0)
        return self.plans.get(str(year), {}).get(cat_id, [0] * 12)[i]

    def formula_years(self):
        return [int(n[4:]) for n in self.values.sheetnames if re.fullmatch(r'FIN-\d{4}', n)]

    # ---------- Alles ----------

    def run(self):
        for year in sorted(self.formula_years()):
            self.sheet(year)
        accounts = []
        for key, (name, kind) in self.account_seen.items():
            factor = self.rates.get(key, 1.0)
            accounts.append({
                'id': 'xl-acc-' + key, 'name': name, 'iban': '', 'startBalance': 0, 'type': kind,
                'annualReturn': round((factor ** 12 - 1) * 100, 2), 'receivesSurplus': key == 'spaarrekening',
            })
        goals = []
        if 'CFG-Doelen' in self.values.sheetnames:
            ws = self.values['CFG-Doelen']
            for r in range(1, ws.max_row + 1):
                if 'doel' in clean(ws.cell(r, 1).value or '') and number(ws.cell(r, 2).value):
                    goals.append({'id': 'xl-doel-huis', 'name': 'Eigen geld huis', 'amount': number(ws.cell(r, 2).value)})
        categories = [{k: c[k] for k in c if not k.startswith('_')} for c in self.categories.values()]
        salary = self.categories.get(SALARY)
        return {
            'accounts': accounts, 'categories': categories, 'rules': [], 'transactions': [],
            'manual': self.manual, 'plans': self.plans, 'payslips': self.payslips,
            'snapshots': {'xl-acc-' + k: s for k, s in self.snapshots.items()},
            'goals': goals,
            'settings': {'salaryCategoryId': salary['id'] if salary else None,
                         'groupOrder': self.group_order + ['Sparen en beleggen']},
        }


def find_in(rows, word, start, end):
    return next((r for key, r in rows.items() if word in key and start < r < end), None)


def main():
    parser = argparse.ArgumentParser(description='Excel met jaarfinanciën omzetten naar de module Financiën')
    parser.add_argument('excel', type=Path)
    parser.add_argument('--uit', type=Path, default=Path('data/financien-uit-excel.json'),
                        help='waar het JSON-bestand komt (standaard data/financien-uit-excel.json)')
    parser.add_argument('--gebruiker', help='id van een gebruiker: meteen in data/users/<id>/financien/data.json zetten')
    args = parser.parse_args()

    conv = Converter(args.excel)
    data = conv.run()
    months = sorted(data['manual'])
    print(f'{len(data["categories"])} categorieën, {len(data["accounts"])} rekeningen, '
          f'{len(months)} maanden met werkelijke bedragen ({months[0]} t/m {months[-1]}), '
          f'planning voor {", ".join(sorted(data["plans"])) or "geen jaren"}, '
          f'{len(data["payslips"])} loonstroken, {sum(len(s) for s in data["snapshots"].values())} standen, '
          f'{len(data["goals"])} doel(en)')
    for a in data['accounts']:
        print(f'  rekening {a["name"]}: {a["annualReturn"]}% per jaar'
              f'{", krijgt wat over blijft" if a["receivesSurplus"] else ""}')
    if conv.checks:
        print(f'\nAfwijkingen van de totalen in Excel ({len(conv.checks)}):')
        for year, month, what, excel, app in conv.checks:
            print(f'  {year}-{month:02d} {what}: Excel {excel:.2f}, app {app:.2f} (verschil {app - excel:+.2f})')
    else:
        print('Alle maandtotalen komen overeen met Excel.')

    if args.gebruiker:
        target = Path('data/users') / args.gebruiker / 'financien' / 'data.json'
        target.parent.mkdir(parents=True, exist_ok=True)
        version = 0
        if target.exists():
            version = json.loads(target.read_text(encoding='utf-8')).get('version', 0)
            shutil.copy2(target, target.with_suffix('.json.voor-excel-import'))
        target.write_text(json.dumps({'version': version + 1, 'data': data}, ensure_ascii=False), encoding='utf-8')
        print(f'\nGeschreven naar {target}')
    else:
        args.uit.parent.mkdir(parents=True, exist_ok=True)
        args.uit.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
        print(f'\nGeschreven naar {args.uit}. Zet het terug via Financiën -> Instellingen -> Back-up terugzetten.')


if __name__ == '__main__':
    main()
