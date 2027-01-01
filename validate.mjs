import { closeSync, openSync, readSync } from 'node:fs';
import { types } from 'node:util';

export const MAX_BYTES = 256 * 1024;

// Only the keywords used by the bundled contracts are supported. All tool
// objects are closed and oneOf branches use distinct JSON types.
function matchesType(type, value) {
  switch (type) {
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
      && [Object.prototype, null].includes(Object.getPrototypeOf(value));
    case 'array': return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
    case 'integer': return Number.isInteger(value);
    case 'number': return Number.isFinite(value);
    case 'null': return value === null;
    case 'boolean': case 'string': return typeof value === type;
    default: return false;
  }
}

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function validate(schema, value, maxBytes = MAX_BYTES) {
  // Count compact UTF-8 JSON as we walk. Never call getters, toJSON or a
  // coercion supplied by the caller. Paths only include declared field names.
  let remaining = maxBytes;
  function visit(rule, item, path, depth = 0) {
    const fail = code => ({ code, path });
    if (types.isProxy(item)) return fail('INVALID_TYPE');
    // Protocol metadata is open JSON. Bound nesting even for in-process calls.
    if (depth > 32) return fail('PAYLOAD_TOO_LARGE');
    if (rule === true) {
      const type = item === null ? 'null' : Array.isArray(item) ? 'array' : typeof item;
      rule = { type, additionalProperties: true, items: true };
    }
    if (rule.oneOf) {
      const matches = rule.oneOf.filter(branch => matchesType(branch.type, item));
      if (matches.length !== 1) return fail('INVALID_TYPE');
      rule = matches[0];
    }
    if (!matchesType(rule.type, item)) return fail('INVALID_TYPE');
    if (rule.type === 'object' || rule.type === 'array') {
      const array = rule.type === 'array';
      if (array && (item.length > rule.maxItems || item.length > remaining)) return fail('PAYLOAD_TOO_LARGE');
      if (array && item.length < rule.minItems) return fail('OUT_OF_RANGE');
      const keys = Reflect.ownKeys(item);
      if (array && keys.length !== item.length + 1) return fail('INVALID_TYPE');
      const open = rule.additionalProperties === true;
      if (!array && !open && keys.some(key => !Object.hasOwn(rule.properties, key))) return fail('UNKNOWN_PROPERTY');
      for (const key of rule.required ?? []) {
        if (!Object.hasOwn(item, key)) return { code: 'REQUIRED_PROPERTY', path: path + '.' + key };
      }
      if (rule.not?.required?.every(key => Object.hasOwn(item, key))) return fail('CONFLICTING_PROPERTIES');
      const size = array ? item.length : keys.length;
      remaining -= 2 + Math.max(0, size - 1);
      for (let i = 0; i < size; i += 1) {
        const key = array ? i : keys[i];
        const slot = Object.getOwnPropertyDescriptor(item, key);
        if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) return fail('INVALID_TYPE');
        if (!array) {
          if (typeof key !== 'string') return fail('INVALID_TYPE');
          if (key.length > remaining) return fail('PAYLOAD_TOO_LARGE');
          remaining -= Buffer.byteLength(JSON.stringify(key)) + 1;
        }
        const child = array ? rule.items : open ? true : rule.properties[key];
        const error = visit(child, slot.value, open ? path : path + (array ? '[' + i + ']' : '.' + key), depth + 1);
        if (error) return error;
      }
    } else {
      if (typeof item === 'string' && item.length > remaining) return fail('PAYLOAD_TOO_LARGE');
      remaining -= Buffer.byteLength(JSON.stringify(item));
      if (remaining < 0) return fail('PAYLOAD_TOO_LARGE');
      if (typeof item === 'string') {
        const length = Array.from(item).length;
        if (length > rule.maxLength) return fail('PAYLOAD_TOO_LARGE');
        if (length < rule.minLength) return fail('OUT_OF_RANGE');
        if (rule.format === 'date' && !isDate(item)) return fail('INVALID_DATE');
        if (rule.format === 'uri' && (/[\u0000-\u0020\u007f]/u.test(item) || !URL.canParse(item))) return fail('INVALID_FORMAT');
        if (rule.pattern && !new RegExp(rule.pattern, 'u').test(item)) return fail('INVALID_FORMAT');
      }
      if (typeof item === 'number') {
        if (item < rule.minimum || item > rule.maximum) return fail('OUT_OF_RANGE');
        // Avoid a floating point remainder for values such as 0.29.
        if (rule.multipleOf === 0.01 && !/^-?\d+(?:\.\d{1,2})?$/.test(String(item))) return fail('INVALID_FORMAT');
      }
      if (rule.enum && !rule.enum.includes(item)) return fail('INVALID_FORMAT');
      if (Object.hasOwn(rule, 'const') && item !== rule.const) return fail('INVALID_FORMAT');
    }
    return remaining < 0 ? fail('PAYLOAD_TOO_LARGE') : null;
  }
  return visit(schema, value, '$');
}

// Only errors created here can cross the public boundary with a field path.
const failures = new WeakSet();

export function fail(code, path, ErrorClass = TypeError, message = 'Invalid value at ' + path + '.') {
  const error = Object.assign(new ErrorClass(message), { code, error_code: code, path });
  failures.add(error);
  throw error;
}

function check(schema, value, prefix) {
  const error = validate(schema, value);
  if (error) {
    const range = error.code === 'OUT_OF_RANGE' || error.code === 'PAYLOAD_TOO_LARGE';
    fail(prefix + error.code, error.path, range ? RangeError : TypeError);
  }
  return value;
}

export const checkInput = (schema, value) => check(schema, value, '');
export const checkOutput = (schema, value) => check(schema, value, 'OUTPUT_');

function failure(error) {
  return failures.has(error)
    ? { ok: false, error_code: error.code, path: error.path }
    : { ok: false, error_code: 'HANDLER_FAILED', path: '$' };
}

export function tool(inputSchema, outputSchema, handler) {
  const checked = report => checkOutput(outputSchema, report);
  return input => {
    try {
      const result = handler(checkInput(inputSchema, input));
      if (types.isPromise(result)) return result.then(checked).catch(failure);
      return checked(result);
    } catch (error) {
      return failure(error);
    }
  };
}

// Stop at the first excess byte, including whitespace on standard input.
export function readInput(source) {
  const buffer = Buffer.allocUnsafe(MAX_BYTES + 1);
  let fd;
  let length = 0;
  try {
    fd = typeof source === 'number' ? source : openSync(source, 'r');
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
  } catch {
    fail('INPUT_READ_FAILED', '$');
  } finally {
    if (typeof fd === 'number' && typeof source === 'string') closeSync(fd);
  }
  if (length > MAX_BYTES) fail('PAYLOAD_TOO_LARGE', '$', RangeError);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  } catch {
    fail('INVALID_ENCODING', '$');
  }
}
