// Liest IBKR-Flex-Query-XML (Activity Flex Query) ohne externe Bibliotheken.
// Läuft im Browser und in Node. Flex-XML besteht aus flachen Elementen mit Attributen,
// daher reicht ein schlanker Tag-/Attribut-Parser.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s) {
  if (s.indexOf('&') === -1) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

function parseAttrs(src) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(src))) out[m[1]] = decode(m[2]);
  return out;
}

// Elemente, die wir sammeln (Name im XML -> Schlüssel im Ergebnis)
const COLLECT = {
  Trade: 'trades',
  StatementOfFundsLine: 'fundLines',
  CashTransaction: 'cashTransactions',
  CorporateAction: 'corporateActions',
  OpenPosition: 'openPositions',
  SecurityInfo: 'securities',
  Transfer: 'transfers',
  ConversionRate: 'conversionRates',
  AccountInformation: 'accountInfo',
};

/**
 * @param {string} text Inhalt einer Flex-Query-XML-Datei
 * @returns {{statements: Array<object>}}
 */
export function parseFlexXml(text) {
  if (typeof text !== 'string' || !text.includes('<FlexQueryResponse')) {
    throw new Error('Keine IBKR-Flex-Query-Datei (FlexQueryResponse fehlt).');
  }
  const statements = [];
  let cur = null;
  const tagRe = /<([A-Za-z][\w]*)\b([^>]*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(text))) {
    const name = m[1];
    if (name === 'FlexStatement') {
      cur = { ...parseAttrs(m[2]) };
      for (const k of Object.values(COLLECT)) cur[k] = [];
      statements.push(cur);
      continue;
    }
    const key = COLLECT[name];
    if (key && cur) cur[key].push(parseAttrs(m[2]));
  }
  if (!statements.length) throw new Error('Die Datei enthält keinen FlexStatement-Abschnitt.');
  return { statements };
}
