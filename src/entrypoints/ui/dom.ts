export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Tracks JSON-serialized section keys so unchanged DOM sections are never redrawn. */
export interface SectionDiffer {
  shouldUpdate(section: string, keyObj: unknown): boolean;
  clear(): void;
}

export function createSectionDiffer(): SectionDiffer {
  const lastKeys = new Map<string, string>();
  return {
    shouldUpdate(section: string, keyObj: unknown): boolean {
      const key = JSON.stringify(keyObj);
      if (lastKeys.get(section) === key) return false;
      lastKeys.set(section, key);
      return true;
    },
    clear(): void {
      lastKeys.clear();
    },
  };
}
