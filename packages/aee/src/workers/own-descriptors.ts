/**
 * Returns own property descriptors without invoking accessors.
 * The null prototype prevents keys such as "__proto__" from mutating the map.
 */
export function ownPropertyDescriptors(value: object): Record<string, PropertyDescriptor> {
  const descriptors: Record<string, PropertyDescriptor> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor) descriptors[key] = descriptor;
  }
  return descriptors;
}
