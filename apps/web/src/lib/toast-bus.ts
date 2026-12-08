export type ToastVariant = "default" | "success" | "error" | "info";

export interface ToastItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly variant: ToastVariant;
  readonly createdAt: number;
}

type ToastListener = (toasts: readonly ToastItem[]) => void;

const DEFAULT_DURATION_MS = 5000;

let toastCounter = 0;
let currentToasts: ToastItem[] = [];
const listeners = new Set<ToastListener>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function emit(): void {
  for (const listener of listeners) {
    listener(currentToasts);
  }
}

export function dismissToast(id: string): void {
  const existingTimer = timers.get(id);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    timers.delete(id);
  }
  currentToasts = currentToasts.filter((item) => item.id !== id);
  emit();
}

export function pushToast(params: {
  readonly title: string;
  readonly description?: string;
  readonly variant?: ToastVariant;
  readonly durationMs?: number;
}): string {
  toastCounter += 1;
  const id = `toast_${toastCounter}_${Date.now()}`;
  const item: ToastItem = {
    id,
    title: params.title,
    variant: params.variant ?? "default",
    createdAt: Date.now(),
    ...(params.description !== undefined ? { description: params.description } : {})
  };

  currentToasts = [...currentToasts.slice(-4), item];
  emit();

  const duration = params.durationMs ?? DEFAULT_DURATION_MS;
  if (duration > 0) {
    const timer = setTimeout(() => {
      dismissToast(id);
    }, duration);
    timers.set(id, timer);
  }

  return id;
}

export function subscribeToToasts(listener: ToastListener): () => void {
  listeners.add(listener);
  listener(currentToasts);
  return () => {
    listeners.delete(listener);
  };
}

export const toast = {
  success(title: string, description?: string): string {
    return pushToast({
      title,
      variant: "success",
      ...(description !== undefined ? { description } : {})
    });
  },
  error(title: string, description?: string): string {
    return pushToast({
      title,
      variant: "error",
      durationMs: 7000,
      ...(description !== undefined ? { description } : {})
    });
  },
  info(title: string, description?: string): string {
    return pushToast({
      title,
      variant: "info",
      ...(description !== undefined ? { description } : {})
    });
  }
};
