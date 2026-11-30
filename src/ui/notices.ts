/** Tiny notice bus for transient user feedback (errors, info). Framework-agnostic. */
export type NoticeKind = 'info' | 'warning' | 'error';
export interface Notice {
  id: number;
  kind: NoticeKind;
  text: string;
}
export type Notify = (text: string, kind?: NoticeKind) => void;

let notices: Notice[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const notify: Notify = (text, kind = 'info') => {
  const n = { id: nextId++, kind, text };
  notices = [...notices.slice(-4), n];
  emit();
  setTimeout(() => dismiss(n.id), kind === 'error' ? 7000 : 4500);
};

export function dismiss(id: number): void {
  notices = notices.filter((n) => n.id !== id);
  emit();
}

export const noticeStore = {
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  get: () => notices,
};
