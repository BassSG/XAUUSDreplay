/** Adapt an optional pairing callback so React's click event is never treated as a status message. */
export function ignoreClickEvent(handler?: (note?: string) => void) {
  return () => handler?.();
}
