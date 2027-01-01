import { types } from 'node:util';
import { list, object, text } from './schema.mjs';
import { MAX_BYTES, checkInput, fail } from './validate.mjs';

// Each ledger package ships these helpers so it can run on its own.
export function parseGbpPence(raw, path = '$') {
  if (raw == null) return 0n;
  if (!['string', 'number', 'bigint'].includes(typeof raw)) {
    fail('INVALID_TYPE', path);
  }
  if (typeof raw === 'number' && !Number.isFinite(raw)) fail('INVALID_TYPE', path, RangeError);
  if (typeof raw === 'number' && Math.abs(raw) > Number.MAX_SAFE_INTEGER / 100) {
    fail('OUT_OF_RANGE', path, RangeError);
  }
  if (String(raw).length > 48) fail('PAYLOAD_TOO_LARGE', path, RangeError);
  const cleaned = String(raw).trim().replace(/^([£-])[ \u00a0\u202f]+(?=[£-])/, '$1');
  if (cleaned === '') return 0n;
  // Validate the grouping before removing it, so "1,2" cannot become twelve pounds.
  const match = cleaned.match(/^(-?£?|£-)\s*(\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:\.(\d+))?$/);
  if (match === null) fail('INVALID_FORMAT', path, RangeError, 'Invalid GBP decimal amount.');
  const sign = match[1].includes('-') ? -1n : 1n;
  const pounds = BigInt(match[2].replace(/[,\s]/g, ''));
  const fracRaw = (match[3] ?? '').padEnd(2, '0');
  if (fracRaw.length > 2 && /[1-9]/.test(fracRaw.slice(2))) {
    fail('INVALID_FORMAT', path, RangeError, 'Sub-penny precision in GBP amount.');
  }
  const pence = BigInt(fracRaw.slice(0, 2));
  return sign * (pounds * 100n + pence);
}

export function formatPenceGbp(pence) {
  if (typeof pence !== 'bigint') fail('INVALID_TYPE', '$');
  const neg = pence < 0n ? '-' : '';
  const abs = pence < 0n ? -pence : pence;
  const result = `${neg}£${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  if (result.length > 48) fail('OUTPUT_PAYLOAD_TOO_LARGE', '$', RangeError);
  return result;
}

function dataValue(object, key, path) {
  const slot = Object.getOwnPropertyDescriptor(object, key);
  if (slot?.enumerable && Object.hasOwn(slot, 'value')) return slot.value;
  fail('INVALID_TYPE', path);
}

// Preserve the direct API's aliases and own fields. Read no getters or iterators
// supplied by the caller. Count aliases at their original UTF-8 length.
export function ownRows(value, path, columns, budget = { remaining: MAX_BYTES }) {
  if (types.isProxy(value)) fail('INVALID_TYPE', path);
  if (types.isSet(value)) {
    if (Reflect.ownKeys(value).length > 0) fail('UNKNOWN_PROPERTY', path);
    if (Object.getOwnPropertyDescriptor(Set.prototype, 'size').get.call(value) > 1000) {
      fail('PAYLOAD_TOO_LARGE', path, RangeError);
    }
    value = Array.from(Set.prototype.values.call(value));
  }
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    fail('INVALID_TYPE', path);
  }
  if (value.length > 1000) fail('PAYLOAD_TOO_LARGE', path, RangeError);
  if (Reflect.ownKeys(value).length !== value.length + 1) fail('INVALID_TYPE', path);
  const aliases = new Map(Object.entries(columns).flatMap(([name, keys]) => keys.map(key => [key, name])));
  const rows = [];
  budget.remaining -= 2 + Math.max(0, value.length - 1);
  for (let i = 0; i < value.length; i += 1) {
    const at = path + '[' + i + ']';
    const entry = dataValue(value, i, at);
    if (types.isProxy(entry) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      fail('INVALID_TYPE', at);
    }
    const prototype = Object.getPrototypeOf(entry);
    if (prototype && prototype !== Object.prototype &&
        (types.isProxy(prototype) || Object.hasOwn(prototype, 'constructor'))) fail('INVALID_TYPE', at);
    const row = Object.create(null);
    const keys = Reflect.ownKeys(entry);
    budget.remaining -= 2 + Math.max(0, keys.length - 1);
    for (const key of keys) {
      const name = aliases.get(key);
      if (name === undefined) fail('UNKNOWN_PROPERTY', at);
      const field = at + '.' + name;
      if (Object.hasOwn(row, name)) fail('CONFLICTING_PROPERTIES', field, RangeError);
      const item = dataValue(entry, key, field);
      if (item != null && !['bigint', 'number', 'string'].includes(typeof item)) fail('INVALID_TYPE', field);
      if (typeof item === 'string' && item.length > budget.remaining) fail('PAYLOAD_TOO_LARGE', field, RangeError);
      const scalar = typeof item === 'bigint' ? String(item) : item;
      budget.remaining -= key.length + 3 + Buffer.byteLength(JSON.stringify(scalar ?? null));
      if (budget.remaining < 0) fail('PAYLOAD_TOO_LARGE', field, RangeError);
      row[name] = item;
    }
    rows.push(row);
  }
  if (budget.remaining < 0) fail('PAYLOAD_TOO_LARGE', path, RangeError);
  return rows;
}

const column = { ...text(128), pattern: '^[a-z0-9_]+$' };
const csvOptions = object({
  requiredColumns: list(list(column, 64, 1), 64),
  allowedColumns: list(column, 64),
}, []);

export function parseCsv(text, options = {}) {
  checkInput(csvOptions, options);
  const { requiredColumns = [], allowedColumns } = { __proto__: null, ...options };
  if (text == null) text = '';
  if (types.isProxy(text)) fail('INVALID_TYPE', '$');
  if (types.isUint8Array(text) && Object.getPrototypeOf(text) === Buffer.prototype) {
    if (Object.hasOwn(text, 'length')) fail('INVALID_TYPE', '$');
    if (text.length > MAX_BYTES) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(text);
    } catch {
      fail('INVALID_ENCODING', '$', SyntaxError);
    }
  }
  if (typeof text !== 'string') fail('INVALID_TYPE', '$');
  if (Buffer.byteLength(text) > MAX_BYTES) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
  const invalid = message => fail('INVALID_CSV', '$', SyntaxError, message);
  const rows = [];
  let remaining = MAX_BYTES - 2;
  let headers;
  let fields = [];
  let field = '';
  let quoted = false;
  let closed = false;

  function endField() {
    if (fields.length >= 64) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
    fields.push(field.trim());
    field = '';
    closed = false;
  }

  function endRecord() {
    if (!fields.length && !closed && !field.trim()) {
      field = '';
      return;
    }
    endField();
    if (headers === undefined) {
      headers = fields.map((name) => name.toLowerCase().replace(/[^a-z0-9_]/g, '_'));
      if (new Set(headers).size < headers.length) invalid('Duplicate CSV column name.');
    } else {
      if (fields.length > headers.length) invalid('Too many CSV columns.');
      if (rows.length >= 1000) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
      // Create own data properties even for a header named __proto__.
      const row = Object.fromEntries(headers.map((key, i) => [key, fields[i] ?? '']));
      remaining -= Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (remaining < 0) fail('OUTPUT_PAYLOAD_TOO_LARGE', '$', RangeError);
      rows.push(row);
    }
    fields = [];
  }

  // A newline terminates a record only outside a quoted field.
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else {
        field += ch;
      }
    } else if (ch === ',') {
      endField();
    } else if (ch === '\r' || ch === '\n') {
      endRecord();
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else if (closed) {
      if (ch.trim()) invalid('Unexpected character after quoted CSV field.');
    } else if (ch === '"') {
      if (field.trim()) invalid('Unexpected quote in CSV field.');
      quoted = true;
    } else {
      field += ch;
    }
  }
  if (quoted) invalid('Unterminated quoted CSV field.');
  endRecord();
  for (const aliases of requiredColumns) {
    if (!aliases.some((name) => headers?.includes(name))) {
      fail('REQUIRED_PROPERTY', '$.' + aliases[0], SyntaxError, 'Missing CSV column ' + aliases[0] + '.');
    }
  }
  if (allowedColumns && headers?.some(key => !allowedColumns.includes(key))) fail('UNKNOWN_PROPERTY', '$');
  return rows;
}
