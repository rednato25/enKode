import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  isTopModalLayer,
  nextModalLayerId,
  pushModalLayer,
  removeModalLayer,
} from "../lib/modalStack";

interface ModalProps {
  labelledBy: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ labelledBy, onClose, className, children }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<number | null>(null);
  if (layerRef.current === null) layerRef.current = nextModalLayerId();

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const layerId = layerRef.current;
    if (layerId === null) return;

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    pushModalLayer(layerId);

    const focusables = () =>
      dialog
        ? Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
            (element) => element.offsetParent !== null,
          )
        : [];

    const first = dialog?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[0];
    if (first) {
      first.focus();
    } else {
      dialog?.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopModalLayer(layerId)) return;

      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const elements = focusables();
      if (!elements.length) {
        event.preventDefault();
        return;
      }

      const firstElement = elements[0];
      const lastElement = elements[elements.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === firstElement || !dialog?.contains(active)) {
          event.preventDefault();
          lastElement.focus();
        }
      } else if (active === lastElement || !dialog?.contains(active)) {
        event.preventDefault();
        firstElement.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      removeModalLayer(layerId);
      window.requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
      });
    };
  }, []);

  return createPortal(
    <div
      className="modalwrap on"
      data-modal-layer={layerRef.current}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current();
      }}
    >
      <div
        className={`modal${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        ref={dialogRef}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
