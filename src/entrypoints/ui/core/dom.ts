import { hashValue64 } from '../../../domain/hash';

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

export function iconEl(name: string, cls = ''): HTMLSpanElement {
  const icon = el('span', cls ? `material-icons ${cls}` : 'material-icons', name);
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.append(ta);
  try {
    ta.select();
    if (!document.execCommand('copy')) {
      throw new Error('Copy command failed');
    }
  } finally {
    ta.remove();
  }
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
      const key = hashValue64(keyObj);
      if (lastKeys.get(section) === key) return false;
      lastKeys.set(section, key);
      return true;
    },
    clear(): void {
      lastKeys.clear();
    },
  };
}
