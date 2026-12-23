/** Preserve Firestore timestamps, sentinel values, and native dates. */
export function stripUndefined<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, value]) => {
    if (value === undefined) return [];
    if (value && Object.getPrototypeOf(value) === Object.prototype) return [[key, stripUndefined(value)]];
    if (Array.isArray(value)) return [[key, value.map(item =>
      item && Object.getPrototypeOf(item) === Object.prototype ? stripUndefined(item) : item)]];
    return [[key, value]];
  })) as T;
}
