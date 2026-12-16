"use client";

import { useRef, useState, type SyntheticEvent } from "react";

// Move the existing canvas to the browser's top layer without losing camera or WebGL state.
export function useExpandedSheet() {
  const ref = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  function toggle() {
    const sheet = ref.current!;
    if (expanded) {
      sheet.close();
      sheet.open = true;
      trigger.current?.focus({ preventScroll: true });
    } else {
      trigger.current = document.activeElement as HTMLElement | null;
      sheet.open = false;
      sheet.showModal();
    }
    sheet.scrollTop = 0;
    setExpanded(!expanded);
  }
  function onCancel(e: SyntheticEvent) {
    e.preventDefault();
    if (expanded) toggle();
  }
  return { ref, toggle, expanded, onCancel };
}
