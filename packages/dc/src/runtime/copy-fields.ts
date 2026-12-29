/** Only plain list data and short scalar values can leave an artboard with an element. */
export function copyFields(inputs: Record<string, unknown>, fields: readonly string[], now = () => performance.now()): Record<string, unknown> {
  const started = now();
  const result: Record<string, unknown> = Object.create(null);
  const lists: string[] = [];
  let available = 200;
  for (const name of new Set(fields)) {
    if (!available || now() - started >= 1500) break;
    if (!/^[a-z_$][a-z_$0-9]*$/i.test(name) || ['constructor', '__proto__'].includes(name)) continue;
    const value: unknown = Object.getOwnPropertyDescriptor(inputs, name)?.value;
    if (Array.isArray(value)) lists.push(name);
    else if (value === null || typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.length <= 4000)) {
      result[name] = value;
      available--;
    }
  }
  let space = 100_000;
  for (const name of lists) {
    if (!available || now() - started >= 1500) break;
    let left = 20_000;
    const copy = (value: unknown): unknown => {
      if (left-- === 0 || (left % 128 === 0 && now() - started >= 1500)) throw new RangeError();
      if (value === null || typeof value === 'boolean' || typeof value === 'undefined') return value;
      if (typeof value === 'function') return {};
      if (typeof value === 'string' && value.length <= space) return value;
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (Array.isArray(value)) {
        if (value.length > left) throw new RangeError();
        return Array.from(value, copy);
      }
      if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError();
      if ('$$typeof' in value) return {};
      return Object.fromEntries(Object.keys(value).map(key => {
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (!field || !('value' in field)) throw new TypeError();
        return [key, copy(field.value)];
      }));
    };
    try {
      const encoded = JSON.stringify(copy(inputs[name]));
      if (encoded.length <= space) {
        result[name] = JSON.parse(encoded);
        space -= encoded.length;
        available--;
      }
    } catch {
      // One oversized list, reference cycle or custom object does not invalidate the other fields.
    }
  }
  return now() - started >= 1500 || JSON.stringify(result).length > 400_000 ? {} : result;
}
