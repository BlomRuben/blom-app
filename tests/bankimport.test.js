// Tests voor het inlezen van bankbestanden (modules/financien/js/bankimport.js).
// Draaien: node tests/bankimport.test.js
// De voorbeeldregels zijn verzonnen, in het formaat van elke bank.
'use strict';

const assert = require('assert');
const path = require('path');
const B = require(path.join(__dirname, '..', 'modules', 'financien', 'js', 'bankimport.js'));

function read(text) {
  const rows = B.parseCsv(text, B.detectDelimiter(text));
  const profile = B.detect(rows);
  return { profile, txs: B.toTransactions(rows, profile) };
}

const tests = {
  ING() {
    const { profile, txs } = read(`"Datum";"Naam / Omschrijving";"Rekening";"Tegenrekening";"Code";"Af Bij";"Bedrag (EUR)";"Mutatiesoort";"Mededelingen";"Saldo na mutatie";"Tag"
"20261120";"Albert Heijn 1234";"NL01INGB0001234567";"";"BA";"Af";"45,67";"Betaalautomaat";"Pasvolgnr: 001";"1.200,00";""
"20261125";"Werkgever BV";"NL01INGB0001234567";"NL02RABO0123456789";"OV";"Bij";"2.850,00";"Overschrijving";"Salaris";"4.050,00";""`);
    assert.equal(profile.bank, 'ING');
    assert.equal(txs[0].amount, -45.67);
    assert.equal(txs[0].date, '2026-11-20');
    assert.equal(txs[1].amount, 2850);
    assert.equal(txs[1].counterIban, 'NL02RABO0123456789');
  },
  Rabobank() {
    const { profile, txs } = read(`"IBAN/BBAN","Munt","BIC","Volgnr","Datum","Rentedatum","Bedrag","Saldo na trn","Tegenrekening IBAN/BBAN","Naam tegenpartij","Naam uiteindelijke partij","Naam initiërende partij","BIC tegenpartij","Code","Batch ID","Transactiereferentie","Machtigingskenmerk","Incassant ID","Betalingskenmerk","Omschrijving-1","Omschrijving-2","Omschrijving-3","Reden retour","Oorspr bedrag","Oorspr munt","Koers"
"NL11RABO0123456789","EUR","RABONL2U","1","2026-11-03","2026-11-03","-145,00","+1.000,00","NL22INGB0009876543","Energiebedrijf","","","INGBNL2A","id","","","","","","Termijnbedrag","nov 2026","","","","",""`);
    assert.equal(profile.bank, 'Rabobank');
    assert.equal(txs[0].amount, -145);
    assert.equal(txs[0].counterparty, 'Energiebedrijf');
    assert.equal(txs[0].description, 'Termijnbedrag nov 2026');
  },
  'ABN AMRO'() {
    const { profile, txs } = read('123456789\tEUR\t20261104\t1000,00\t954,33\t20261104\t-45,67\tBEA, Betaalpas                   Albert Heijn 1234,PAS123 NR:ABC123, 04.11.26/12:00 AMSTERDAM\n' +
      '123456789\tEUR\t20261105\t954,33\t854,33\t20261105\t-100,00\t/TRTP/SEPA OVERBOEKING/IBAN/NL22INGB0009876543/BIC/INGBNL2A/NAME/J. Jansen/REMI/Terugbetaling/EREF/NOTPROVIDED\n');
    assert.equal(profile.bank, 'ABN AMRO');
    assert.equal(txs[0].counterparty, 'Albert Heijn 1234');
    assert.equal(txs[0].amount, -45.67);
    assert.equal(txs[1].counterparty, 'J. Jansen');
    assert.equal(txs[1].counterIban, 'NL22INGB0009876543');
  },
  'ASN / RegioBank / SNS'() {
    const { profile, txs } = read(`"02-12-2026","NL01ASNB0123456789","NL02INGB0001234567","Albert Heijn 1234","","","","EUR","1500.00","EUR","-45.67","02-12-2026","02-12-2026","8810","BEA","123456","","'Betaalautomaat 12:00 pasnr. 001'","1"
"25-11-2026","NL01ASNB0123456789","NL03RABO0111222333","Werkgever BV","","","","EUR","1000.00","EUR","2371.91","25-11-2026","25-11-2026","8828","OVB","123457","","'Salaris november'","1"`);
    assert.equal(profile.bank, 'ASN / RegioBank / SNS');
    assert.equal(txs[0].date, '2026-12-02');
    assert.equal(txs[0].amount, -45.67);
    assert.equal(txs[0].counterparty, 'Albert Heijn 1234');
    assert.equal(txs[0].description, 'Betaalautomaat 12:00 pasnr. 001');
    assert.equal(txs[1].amount, 2371.91);
  },
  bunq() {
    const { profile, txs } = read(`"Date";"Interest Date";"Amount";"Account";"Counterparty";"Name";"Description"
"2026-11-08";"2026-11-08";"-13.99";"NL33BUNQ2000000000";"NL44ABNA0000000001";"Streamingdienst";"Abonnement"`);
    assert.equal(profile.bank, 'bunq');
    assert.equal(txs[0].amount, -13.99);
    assert.equal(txs[0].counterparty, 'Streamingdienst');
  },
  'onbekende bank'() {
    const { profile, txs } = read(`Boekingsdatum,Naam,Omschrijving,Bedrag
25-11-2026,Gemeente,"Belasting, 2026","-1.234,56"
31-02-2026,Fout,"x",1`);
    assert.equal(profile.bank, null);
    assert.equal(txs[0].date, '2026-11-25');
    assert.equal(txs[0].amount, -1234.56);
    assert.equal(txs[0].description, 'Belasting, 2026');
    assert.ok(txs[1].error, 'ongeldige datum wordt gemeld');
  },
  'dubbele transacties'() {
    // Twee gelijke koffie op één dag, waarvan er één al bestaat: één is nieuw
    const coffee = { date: '2026-11-01', amount: -3.5, counterparty: 'Cafe', description: 'Koffie' };
    const marked = B.markDuplicates([{ ...coffee }, { ...coffee }], [{ ...coffee, accountId: 'a' }], 'a');
    assert.deepEqual(marked.map(t => t.duplicate), [true, false]);
  },
  'bedragen en tekens'() {
    assert.equal(B.parseAmount('1,234.56'), 1234.56);
    assert.equal(B.parseAmount('+5'), 5);
    assert.equal(B.parseAmount(''), null);
    assert.equal(B.decode(new Uint8Array([0x44, 0xe9])), 'Dé');   // Windows-1252
  },
};

let failed = 0;
for (const [name, test] of Object.entries(tests)) {
  try {
    test();
    console.log(`✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`✗ ${name}: ${err.message}`);
  }
}
console.log(failed ? `${failed} test(s) mislukt` : 'Alle tests geslaagd');
process.exit(failed ? 1 : 0);
