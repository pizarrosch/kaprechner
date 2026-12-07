// Euro-Referenzkurse der EZB (eurofxref-hist.csv): Einheiten Fremdwährung je 1 EUR.
// Für Tage ohne Kurs (Wochenende, Feiertag) wird der letzte vorherige Kurs verwendet.

export class FxTable {
  constructor() {
    /** @type {Map<string, Map<string, number>>} currency -> (yyyymmdd -> rate) */
    this.rates = new Map();
    /** @type {Map<string, string[]>} sortierte Datumslisten je Währung */
    this.days = new Map();
  }

  static fromEcbCsv(csvText) {
    const fx = new FxTable();
    const lines = csvText.trim().split(/\r?\n/);
    const header = lines[0].split(',').map((h) => h.trim());
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',');
      const date = (cols[0] || '').trim().replace(/-/g, '');
      if (!/^\d{8}$/.test(date)) continue;
      for (let c = 1; c < header.length; c++) {
        const cur = header[c];
        const v = parseFloat(cols[c]);
        if (!cur || !Number.isFinite(v) || v <= 0) continue;
        if (!fx.rates.has(cur)) fx.rates.set(cur, new Map());
        fx.rates.get(cur).set(date, v);
      }
    }
    for (const [cur, map] of fx.rates) fx.days.set(cur, [...map.keys()].sort());
    return fx;
  }

  /** Kurs (Fremdwährung je EUR) am Tag `date` (yyyymmdd) oder dem letzten Handelstag davor. */
  rate(currency, date) {
    if (currency === 'EUR') return 1;
    const map = this.rates.get(currency);
    if (!map) throw new Error(`Kein EZB-Kurs für Währung ${currency}.`);
    const exact = map.get(date);
    if (exact) return exact;
    const days = this.days.get(currency);
    // binäre Suche: letzter Tag <= date
    let lo = 0, hi = days.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] <= date) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (found < 0) throw new Error(`Kein EZB-Kurs für ${currency} am oder vor ${date}.`);
    const d = days[found];
    if (daysBetween(d, date) > 10) throw new Error(`EZB-Kurs für ${currency} am ${date} fehlt (letzter: ${d}).`);
    return map.get(d);
  }

  toEur(amount, currency, date) {
    return amount / this.rate(currency, date);
  }
}

function daysBetween(a, b) {
  const da = Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6, 8));
  const db = Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6, 8));
  return Math.round((db - da) / 86400000);
}
