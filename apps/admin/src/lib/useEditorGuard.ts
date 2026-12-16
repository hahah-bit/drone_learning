import { useEffect } from "react";

/** Keep navigation from discarding edits or interrupting a pending save or upload. */
export function useEditorGuard(dirty: boolean, busy: boolean) {
  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    const check = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const link = e.target.closest("a");
      if (link && !link.target && (busy || !confirm("还有未保存的修改，确定离开吗？"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", check, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", check, true);
    };
  }, [dirty, busy]);
}
