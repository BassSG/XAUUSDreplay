// Library sources the user added themselves (a .pine file they own). Keyed by the
// import path exactly as the script writes it, so `import User/Lib/3` keeps that
// name and version. Nothing here is fetched from a URL.
export type PineLibraries = Record<string, string>;

const STORAGE_KEY = 'xau-pine-libraries';
let libraries: PineLibraries = load();
const listeners = new Set<() => void>();

function load(): PineLibraries {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PineLibraries) : {};
  } catch {
    return {};
  }
}

function commit(next: PineLibraries) {
  libraries = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the sources still work for this session.
  }
  for (const listener of listeners) listener();
}

export function getPineLibraries(): PineLibraries {
  return libraries;
}

export function subscribePineLibraries(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Import path must be `user/library/version`, the shape PineTS resolves by. */
export function isLibraryPath(path: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\d+$/.test(path);
}

export function addPineLibrary(path: string, source: string): void {
  const key = path.trim();
  if (!isLibraryPath(key)) throw Error('พาธต้องเป็น user/library/version เช่น MyName/MyLib/1');
  if (!source.trim()) throw Error('ซอร์สไลบรารีว่างเปล่า');
  if (source.length > 250000) throw Error('ซอร์สไลบรารียาวเกิน 250,000 ตัวอักษร');
  // PineTS reads the version from a line of its own; without it the library is
  // rejected even though the import path resolves.
  if (!/^\s*\/\/@version\s*=\s*\d+\s*$/m.test(source)) throw Error('ซอร์สไลบรารีต้องมีบรรทัด //@version=6 ของตัวเอง');
  commit({...libraries, [key]: source});
}

export function removePineLibrary(path: string): void {
  if (!(path in libraries)) return;
  const next = {...libraries};
  delete next[path];
  commit(next);
}
