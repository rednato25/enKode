import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./Icon";

/** One thing to do about a message, for example to open what it speaks of. */
export interface ToastAction {
  label: string;
  run: () => void;
}

export type PushToast = (message: string, action?: ToastAction) => void;

interface ToastItem {
  id: number;
  message: string;
  action?: ToastAction;
}

interface ToastContextValue {
  pushToast: PushToast;
}

const ToastContext = createContext<ToastContextValue | null>(null);

function ToastMessage({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const timeout = window.setTimeout(() => onDismiss(toast.id), toast.action ? 12_000 : 5200);
    return () => window.clearTimeout(timeout);
  }, [toast.id, toast.action, onDismiss]);

  return (
    <div className="toast" role="status">
      <span className="toast-icon" aria-hidden="true">
        <Icon name="info" size={15} />
      </span>
      <p>{toast.message}</p>
      {toast.action ? (
        <button
          type="button"
          className="linkbutton"
          onClick={() => {
            toast.action?.run();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="toast-close"
        aria-label="Close notification"
        onClick={() => onDismiss(toast.id)}
      >
        <Icon name="close" size={11} strokeWidth={1.6} />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback<PushToast>((message, action) => {
    const id = nextId.current++;
    setToasts((current) => [...current.slice(-2), { id, message, action }]);
  }, []);

  const value = useMemo(() => ({ pushToast }), [pushToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <ToastMessage key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside ToastProvider");
  return value;
}
