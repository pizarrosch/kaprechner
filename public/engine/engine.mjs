// KAPrechner – Berechnungskern für IBKR-Konten (deutsche Abgeltungsteuer-Logik).
// Läuft im Browser und in Node. Keine Netzwerkzugriffe.
//
// Grundprinzipien:
// - Fremdwährung: Anschaffungskosten zum EZB-Kurs am Anschaffungstag, Erlöse zum Kurs am
//   Veräußerungstag (§ 20 Abs. 4 Satz 1 EStG). Maßgeblich ist der Handelstag.
// - FIFO je Wertpapier (§ 20 Abs. 4 Satz 7 EStG), getrennt nach Long- und Short-Positionen.
// - Kategorien: Aktien, Investmentfonds (KAP-INV), Termingeschäfte (gekaufte Optionen),
//   Stillhaltergeschäfte (verkaufte Optionen), Dividenden, Ersatzzahlungen (Payment in Lieu),
//   Zinsen, Quellensteuer. Rohstoffe (z. B. Gold) gehören nicht in die Anlage KAP (§ 23 EStG).

const EPS = 1e-9;

export const DEFAULT_OPTIONS = {
  // Stillhalterprämie abzüglich der Kommission beim Verkauf (true) oder brutto (false)
  stillhalterNetOfCommission: true,
  // Maximal anrechenbare Quellensteuer je Land (Anteil der Bruttodividende)
  whtCaps: { US: 0.15, CA: 0.15, NL: 0.15, GB: 0, IE: 0, IL: 0.15, DEFAULT: 0.15 },
  // Quellensteuer auf "Payment in Lieu" (Ersatzzahlungen) anrechenbar?
  pilWhtCreditable: false,
};

// ---------------------------------------------------------------------------
// Normalisierung der IBKR-Daten
// ---------------------------------------------------------------------------

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function yearOf(date) {
  return date ? date.slice(0, 4) : '';
}

function hasNote(t, code) {
  return (t.notes || '').split(';').includes(code);
}

export function classify(rec) {
  const a = rec.assetCategory;
  if (a === 'STK') return rec.subCategory === 'ETF' ? 'FONDS' : 'AKTIE';
  if (a === 'OPT') return 'OPTION';
  if (a === 'CMDTY') return 'ROHSTOFF';
  if (a === 'CASH') return 'DEVISEN';
  return 'SONSTIGE';
}

/**
 * Führt mehrere geparste Flex-Dateien zusammen (z. B. ein Jahr pro Datei).
 * @param {Array<{statements: object[]}>} parsedFiles
 */
export function mergeStatements(parsedFiles) {
  const trades = new Map();
  const cancels = [];
  const cash = new Map();
  const corp = new Map();
  const securities = new Map();
  const transfers = [];
  const accounts = new Set();
  let firstDate = null;
  let lastDate = null;

  for (const file of parsedFiles) {
    for (const st of file.statements) {
      accounts.add(st.accountId);
      if (!firstDate || st.fromDate < firstDate) firstDate = st.fromDate;
      if (!lastDate || st.toDate > lastDate) lastDate = st.toDate;

      for (const t of st.trades) {
        if (t.levelOfDetail && t.levelOfDetail !== 'EXECUTION') continue;
        if (t.transactionType === 'TradeCancel') {
          cancels.push(t);
          continue;
        }
        trades.set(t.transactionID || `${t.tradeID}|${t.dateTime}|${t.quantity}`, t);
      }
      for (const s of st.securities) securities.set(s.conid, s);
      for (const c of st.corporateActions) corp.set(c.transactionID || `${c.conid}|${c.dateTime}|${c.quantity}`, c);
      for (const tr of st.transfers) transfers.push(tr);

      // Cash-Bewegungen: CashTransactions bevorzugt, sonst Statement of Funds
      if (st.cashTransactions.length) {
        for (const c of st.cashTransactions) {
          if (c.levelOfDetail && c.levelOfDetail !== 'DETAIL') continue;
          const n = fromCashTransaction(c);
          if (n) cash.set(`CT|${c.transactionID || JSON.stringify(c)}`, n);
        }
      } else {
        let i = 0;
        for (const l of st.fundLines) {
          i++;
          if (l.levelOfDetail && l.levelOfDetail !== 'Currency') continue;
          const n = fromFundLine(l);
          if (n) cash.set(`SOF|${st.accountId}|${l.transactionID || ''}|${l.date}|${l.activityCode}|${l.amount}|${l.activityDescription}|${i}`, n);
        }
      }
    }
  }

  // Stornierte Trades entfernen
  const cancelledIds = new Set(cancels.map((c) => c.origTradeID).filter(Boolean));
  for (const [k, t] of trades) if (cancelledIds.has(t.tradeID)) trades.delete(k);

  return {
    accounts: [...accounts],
    firstDate,
    lastDate,
    trades: [...trades.values()],
    cancelledCount: cancelledIds.size,
    cash: [...cash.values()],
    corporateActions: [...corp.values()],
    securities,
    transfers,
  };
}

function fromFundLine(l) {
  const code = l.activityCode;
  const desc = l.activityDescription || '';
  const base = {
    date: l.date || l.reportDate,
    currency: l.currency,
    amount: num(l.amount),
    symbol: l.symbol || '',
    isin: l.isin || '',
    conid: l.conid || '',
    country: l.issuerCountryCode || '',
    description: desc,
  };
  switch (code) {
    case 'DIV': return { ...base, type: 'DIV' };
    case 'PIL': return { ...base, type: 'PIL' };
    case 'FRTAX':
      return { ...base, type: /interest/i.test(desc) ? 'QST_ZINS' : /payment in lieu/i.test(desc) ? 'QST_PIL' : 'QST_DIV' };
    case 'CINT': return { ...base, type: 'ZINS' };
    case 'DINT': return { ...base, type: 'SOLLZINS' };
    case 'OFEE': case 'STAX': return { ...base, type: 'GEBUEHR' };
    default: return null;
  }
}

function fromCashTransaction(c) {
  const desc = c.description || '';
  const base = {
    date: (c.dateTime || c.reportDate || '').slice(0, 8),
    currency: c.currency,
    amount: num(c.amount),
    symbol: c.symbol || '',
    isin: c.isin || '',
    conid: c.conid || '',
    country: c.issuerCountryCode || '',
    description: desc,
  };
  switch (c.type) {
    case 'Dividends': return { ...base, type: 'DIV' };
    case 'Payment In Lieu Of Dividends': return { ...base, type: 'PIL' };
    case 'Withholding Tax':
      return { ...base, type: /interest/i.test(desc) ? 'QST_ZINS' : /payment in lieu/i.test(desc) ? 'QST_PIL' : 'QST_DIV' };
    case 'Broker Interest Received': case 'Bond Interest Received': return { ...base, type: 'ZINS' };
    case 'Broker Interest Paid': return { ...base, type: 'SOLLZINS' };
    case 'Other Fees': case 'Commission Adjustments': return { ...base, type: 'GEBUEHR' };
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// FIFO-Engine
// ---------------------------------------------------------------------------

/**
 * @param {ReturnType<typeof mergeStatements>} data
 * @param {import('./fx.mjs').FxTable} fx
 * @param {Partial<typeof DEFAULT_OPTIONS>} [opts]
 */
export function computeTax(data, fx, opts = {}) {
  const o = { ...DEFAULT_OPTIONS, ...opts, whtCaps: { ...DEFAULT_OPTIONS.whtCaps, ...(opts.whtCaps || {}) } };
  const positions = new Map(); // conid -> { lots: [] }
  const realized = []; // Zeilen für die Detailaufstellung
  const warnings = [];
  const pendingExercise = new Map(); // `${underlyingConid}|${dateTime}` -> EUR-Betrag (Optionsprämie)
  const ibkrCheck = new Map(); // year -> { ibkr, ours } in Handelswährung (nur Aktien & gekaufte Optionen)
  let openCloseMismatch = 0;

  const secInfo = (conid) => data.securities.get(conid) || {};

  // Ereignisse sortieren: Zeit, dann Optionen vor Aktien (Ausübung), dann Kapitalmaßnahmen zuletzt
  const events = [];
  for (const t of data.trades) {
    const kind = classify(t);
    if (kind === 'DEVISEN') continue;
    events.push({ ev: 'trade', t, kind, key: t.dateTime || t.tradeDate, order: kind === 'OPTION' ? 0 : 1 });
  }
  for (const c of data.corporateActions) events.push({ ev: 'ca', c, key: c.dateTime || c.reportDate, order: 2 });
  events.sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : a.order - b.order || num(a.t?.transactionID) - num(b.t?.transactionID)
  );

  const fxTrades = data.trades.filter((t) => classify(t) === 'DEVISEN');
  if (fxTrades.length) {
    warnings.push({
      code: 'DEVISEN',
      text: `${fxTrades.length} Devisentausch(e) gefunden. Währungsgewinne/-verluste (§ 23 EStG, Anlage SO) sind noch nicht berechnet.`,
    });
  }
  if (data.transfers.some((tr) => tr.assetCategory && tr.assetCategory !== 'CASH' && num(tr.quantity) !== 0)) {
    warnings.push({ code: 'DEPOTUEBERTRAG', text: 'Wertpapier-Überträge gefunden. Anschaffungsdaten aus dem Vordepot fehlen ggf.' });
  }

  // Kapitalmaßnahmen gruppieren (gleicher Zeitpunkt + Typ)
  const caGroups = new Map();
  for (const e of events.filter((e) => e.ev === 'ca')) {
    const k = `${e.c.dateTime}|${e.c.type}|${(e.c.actionDescription || '').split(' ')[0]}`;
    if (!caGroups.has(k)) caGroups.set(k, []);
    caGroups.get(k).push(e.c);
  }
  const caDone = new Set();

  for (const e of events) {
    if (e.ev === 'ca') {
      const k = `${e.c.dateTime}|${e.c.type}|${(e.c.actionDescription || '').split(' ')[0]}`;
      if (caDone.has(k)) continue;
      caDone.add(k);
      applyCorporateAction(caGroups.get(k));
      continue;
    }
    processTrade(e.t, e.kind);
  }

  function pos(conid) {
    if (!positions.has(conid)) positions.set(conid, { lots: [] });
    return positions.get(conid);
  }

  function applyCorporateAction(group) {
    const type = group[0].type;
    const olds = group.filter((c) => num(c.quantity) < 0);
    const news = group.filter((c) => num(c.quantity) > 0);
    const moveTypes = new Set(['FS', 'RS', 'FI', 'IC', 'SR', 'CH']);
    if (moveTypes.has(type) && olds.length === 1 && news.length === 1 && num(olds[0].proceeds) === 0 && num(news[0].proceeds) === 0) {
      const from = pos(olds[0].conid);
      const to = pos(news[0].conid);
      const ratio = num(news[0].quantity) / -num(olds[0].quantity);
      for (const lot of from.lots) {
        lot.qty *= ratio;
        to.lots.push(lot);
      }
      from.lots = [];
      return;
    }
    warnings.push({
      code: 'KAPITALMASSNAHME',
      text: `Kapitalmaßnahme nicht automatisch verarbeitet: ${group[0].actionDescription || type} (${(group[0].dateTime || '').slice(0, 8)}).`,
    });
  }

  function realize(row) {
    realized.push(row);
  }

  function processTrade(t, kind) {
    const date = t.tradeDate;
    const cur = t.currency;
    const q = num(t.quantity);
    if (Math.abs(q) < EPS) return;
    const commCur = t.ibCommissionCurrency || cur;
    const comm = num(t.ibCommission);
    const gross = num(t.proceeds) + num(t.taxes);
    let eurTotal = fx.toEur(gross, cur, date) + fx.toEur(comm, commCur, date);
    let curTotal = commCur === cur ? gross + comm : gross;
    const grossEur = fx.toEur(gross, cur, date);

    // Ausgeübte gekaufte Option: Prämie fließt in Anschaffungskosten bzw. mindert den Erlös
    const adjKey = `${t.conid}|${t.dateTime}`;
    if (pendingExercise.has(adjKey)) {
      const adj = pendingExercise.get(adjKey);
      eurTotal -= adj.eur;
      curTotal -= adj.cur;
      pendingExercise.delete(adjKey);
    }

    const p = pos(t.conid);
    const dir = q > 0 ? 1 : -1;
    const absQ = Math.abs(q);
    let remaining = absQ;
    let closedSomething = false;
    const isOptLike = kind === 'OPTION';
    const info = { symbol: t.symbol, description: t.description, isin: t.isin, kind, currency: cur };
    const yr = yearOf(date);

    while (remaining > EPS && p.lots.length && p.lots[0].side !== (dir > 0 ? 'L' : 'S')) {
      closedSomething = true;
      const lot = p.lots[0];
      const m = Math.min(remaining, lot.qty);
      const frac = m / absQ;
      const lotFrac = m / lot.qty;
      const portionEur = eurTotal * frac;
      const portionCur = curTotal * frac;
      const lotEur = lot.eur * lotFrac;
      const lotCur = lot.cur * lotFrac;

      if (lot.side === 'L') {
        // Verkauf / Verfall / Ausübung einer Long-Position
        if (isOptLike && hasNote(t, 'Ex')) {
          const k = `${t.underlyingConid || secInfo(t.conid).underlyingConid}|${t.dateTime}`;
          const prev = pendingExercise.get(k) || { eur: 0, cur: 0 };
          pendingExercise.set(k, { eur: prev.eur + lotEur - portionEur, cur: prev.cur + lotCur - portionCur });
        } else {
          const proceeds = portionEur;
          const cost = lotEur;
          realize({
            ...info, year: yr, date, openDate: lot.openDate, qty: m, side: 'LONG',
            category: kind === 'OPTION' ? 'TERMIN' : kind,
            event: hasNote(t, 'Ep') ? 'Verfall' : 'Verkauf',
            proceedsEur: proceeds, costEur: cost, gainEur: proceeds - cost,
          });
          if (kind === 'AKTIE' || kind === 'OPTION') addCheck(yr, portionCur - lotCur);
        }
      } else {
        // Eindeckung einer Short-Position
        const paid = -portionEur;
        if (isOptLike) {
          // Stillhalter: Prämie wurde bei Eröffnung versteuert; Glattstellung ist negativer Ertrag
          if (paid > EPS) {
            realize({
              ...info, year: yr, date, openDate: lot.openDate, qty: m, side: 'SHORT',
              category: 'STILLHALTER', event: 'Glattstellung',
              proceedsEur: 0, costEur: paid, gainEur: -paid,
            });
          }
        } else {
          realize({
            ...info, year: yr, date, openDate: lot.openDate, qty: m, side: 'SHORT',
            category: kind, event: 'Eindeckung',
            proceedsEur: lotEur, costEur: paid, gainEur: lotEur - paid,
          });
          if (kind === 'AKTIE') addCheck(yr, lotCur + portionCur);
        }
      }

      lot.qty -= m;
      lot.eur -= lotEur;
      lot.cur -= lotCur;
      remaining -= m;
      if (lot.qty <= EPS) p.lots.shift();
    }

    if (remaining > EPS) {
      const frac = remaining / absQ;
      const side = dir > 0 ? 'L' : 'S';
      let lotEur = Math.abs(eurTotal * frac);
      const lotCur = Math.abs(curTotal * frac);
      if (side === 'S' && isOptLike) {
        // Stillhalterprämie: Ertrag im Zeitpunkt des Zuflusses
        const premium = o.stillhalterNetOfCommission ? eurTotal * frac : grossEur * frac;
        realize({
          ...info, year: yr, date, openDate: date, qty: remaining, side: 'SHORT',
          category: 'STILLHALTER', event: 'Prämie', proceedsEur: premium, costEur: 0, gainEur: premium,
        });
        lotEur = Math.abs(eurTotal * frac);
      }
      p.lots.push({ side, qty: remaining, eur: lotEur, cur: lotCur, openDate: date, kind });
      const ind = t.openCloseIndicator || '';
      if (closedSomething ? !ind.includes('O') : ind && !ind.includes('O')) openCloseMismatch++;
    } else if ((t.openCloseIndicator || '').includes('O') && !(t.openCloseIndicator || '').includes('C')) {
      openCloseMismatch++;
    }

    const ibk = num(t.fifoPnlRealized);
    if (ibk && (kind === 'AKTIE' || (kind === 'OPTION' && !isShortOptionTrade(t)))) {
      if (!ibkrCheck.has(yr)) ibkrCheck.set(yr, { ibkr: 0, ours: 0 });
      ibkrCheck.get(yr).ibkr += ibk;
    }
  }

  function isShortOptionTrade(t) {
    return (t.buySell === 'SELL' && (t.openCloseIndicator || '').includes('O')) || (t.buySell === 'BUY' && (t.openCloseIndicator || '').includes('C'));
  }

  function addCheck(yr, v) {
    if (!ibkrCheck.has(yr)) ibkrCheck.set(yr, { ibkr: 0, ours: 0 });
    ibkrCheck.get(yr).ours += v;
  }

  if (pendingExercise.size) {
    warnings.push({ code: 'AUSUEBUNG', text: `${pendingExercise.size} Optionsausübung(en) ohne passende Aktienbuchung.` });
  }
  if (openCloseMismatch) {
    warnings.push({ code: 'POSITION', text: `${openCloseMismatch} Trade(s), bei denen Eröffnung/Schließung nicht zu IBKR passt – bitte prüfen, ob alle Jahre seit Kontoeröffnung hochgeladen sind.` });
  }

  // Cash-Erträge
  const income = data.cash.map((c) => ({ ...c, year: yearOf(c.date), amountEur: fx.toEur(c.amount, c.currency, c.date) }));

  // Offene Positionen (Bestand am Ende)
  const open = [];
  for (const [conid, p] of positions) {
    for (const lot of p.lots) {
      if (lot.qty > EPS) open.push({ conid, symbol: secInfo(conid).symbol || conid, ...lot });
    }
  }

  return { realized, income, warnings, open, ibkrCheck: Object.fromEntries(ibkrCheck), options: o };
}

// ---------------------------------------------------------------------------
// Jahreszusammenfassung
// ---------------------------------------------------------------------------

const r2 = (v) => Math.round(v * 100) / 100;

export function summarizeYear(result, year) {
  const y = String(year);
  const R = result.realized.filter((r) => r.year === y);
  const I = result.income.filter((i) => i.year === y);
  const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + f(x), 0);
  const pos = (arr) => sum(arr.filter((r) => r.gainEur > 0), (r) => r.gainEur);
  const neg = (arr) => sum(arr.filter((r) => r.gainEur < 0), (r) => r.gainEur);

  const aktien = R.filter((r) => r.category === 'AKTIE');
  const fonds = R.filter((r) => r.category === 'FONDS');
  const termin = R.filter((r) => r.category === 'TERMIN');
  const still = R.filter((r) => r.category === 'STILLHALTER');
  const rohstoff = R.filter((r) => r.category === 'ROHSTOFF');

  const byType = (t) => I.filter((i) => i.type === t);
  const div = sum(byType('DIV'), (i) => i.amountEur);
  const pil = sum(byType('PIL'), (i) => i.amountEur);
  const zins = sum(byType('ZINS'), (i) => i.amountEur);
  const qstDiv = -sum(byType('QST_DIV'), (i) => i.amountEur);
  const qstPil = -sum(byType('QST_PIL'), (i) => i.amountEur);
  const qstZins = -sum(byType('QST_ZINS'), (i) => i.amountEur);

  // Anrechenbare Quellensteuer je Land (Dividenden)
  const caps = result.options.whtCaps;
  const countries = new Map();
  for (const i of I) {
    if (i.type !== 'DIV' && i.type !== 'QST_DIV' && !(result.options.pilWhtCreditable && (i.type === 'PIL' || i.type === 'QST_PIL'))) continue;
    const c = i.country || countryFromIsin(i.isin) || '??';
    if (!countries.has(c)) countries.set(c, { gross: 0, wht: 0 });
    const e = countries.get(c);
    if (i.type === 'DIV' || i.type === 'PIL') e.gross += i.amountEur;
    else e.wht += -i.amountEur;
  }
  let anrechenbar = 0;
  const qstByCountry = {};
  for (const [c, e] of countries) {
    const cap = caps[c] ?? caps.DEFAULT;
    const credit = Math.max(0, Math.min(e.wht, cap * e.gross));
    anrechenbar += credit;
    qstByCountry[c] = { bruttoDividenden: r2(e.gross), quellensteuer: r2(e.wht), anrechenbar: r2(credit) };
  }

  const aktienG = pos(aktien), aktienV = neg(aktien);
  const terminG = pos(termin), terminV = neg(termin);
  const stillPraemien = sum(still.filter((r) => r.event === 'Prämie'), (r) => r.gainEur);
  const stillGlatt = sum(still.filter((r) => r.event === 'Glattstellung'), (r) => r.gainEur);

  return {
    jahr: y,
    aktien: { gewinne: r2(aktienG), verluste: r2(aktienV), saldo: r2(aktienG + aktienV), anzahl: aktien.length },
    termingeschaefte: { gewinne: r2(terminG), verluste: r2(terminV), saldo: r2(terminG + terminV), anzahl: termin.length },
    stillhalter: { praemien: r2(stillPraemien), glattstellungen: r2(stillGlatt), saldo: r2(stillPraemien + stillGlatt), anzahl: still.length },
    fonds: { gewinne: r2(pos(fonds)), verluste: r2(neg(fonds)), saldo: r2(sum(fonds, (r) => r.gainEur)), anzahl: fonds.length },
    dividenden: r2(div),
    ersatzzahlungen: r2(pil),
    zinsen: r2(zins),
    quellensteuer: { dividenden: r2(qstDiv), ersatzzahlungen: r2(qstPil), zinsen: r2(qstZins), anrechenbar: r2(anrechenbar), jeLand: qstByCountry },
    nichtAbziehbar: {
      sollzinsen: r2(-sum(byType('SOLLZINS'), (i) => i.amountEur)),
      gebuehren: r2(-sum(byType('GEBUEHR'), (i) => i.amountEur)),
    },
    anlageSO: { rohstoffe: r2(sum(rohstoff, (r) => r.gainEur)), anzahl: rohstoff.length },
  };
}

function countryFromIsin(isin) {
  return isin && /^[A-Z]{2}/.test(isin) ? isin.slice(0, 2) : '';
}
