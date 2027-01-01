// Share the vocabulary across all five connectors. Freeze every branch so
// inspecting a schema cannot alter the contract for the next invocation.
function freeze(value) {
  if (value && typeof value === 'object' && Object.isFrozen(value) === false) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function object(properties, required = Object.keys(properties)) {
  return freeze({ type: 'object', additionalProperties: false, properties, required });
}

export function input(tool, properties, required) {
  // Preserve the discovery API without adding a custom JSON Schema keyword.
  const schema = { ...object(properties, required) };
  Object.defineProperty(schema, 'tool', { value: tool });
  return freeze(schema);
}

export const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
export const integer = (maximum, minimum = 0) => ({ type: 'integer', minimum, maximum });
export const bool = freeze({ type: 'boolean' });
export const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
export const choice = (...values) => ({ type: 'string', enum: values });
export const nullable = schema => ({ oneOf: [schema, { type: 'null' }] });
export const date = freeze({ type: 'string', format: 'date' });

// Numeric inputs must be exact to a penny. Decimal strings can represent
// larger amounts and allow the thousands groups used by the ledger tools.
export function amount(signed = true) {
  const maximum = Number.MAX_SAFE_INTEGER / 100;
  const sign = signed ? '-?' : '';
  return {
    oneOf: [
      { type: 'number', minimum: signed ? -maximum : 0, maximum, multipleOf: 0.01 },
      { ...text(32), pattern: `^${sign}£?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\\.[0-9]{1,2})?$` },
    ],
  };
}

export const pounds = freeze({ ...text(48), pattern: '^-?£(?:0|[1-9][0-9]*)\\.[0-9]{2}$' });
