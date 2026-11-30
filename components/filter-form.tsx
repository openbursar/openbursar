"use client";
// GET form that works without JS; with JS, selects submit on change and search debounces (ui-design §6 Filter bar).
import { usePathname, useRouter } from "next/navigation";
import { useRef, useTransition } from "react";

export function FilterForm({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const ref = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, start] = useTransition();
  const go = () => {
    const fd = new FormData(ref.current!);
    const qs = new URLSearchParams();
    fd.forEach((v, k) => { if (String(v)) qs.set(k, String(v)); });
    start(() => router.replace(`${path}?${qs.toString()}`, { scroll: false }));
  };
  return (
    <form ref={ref} method="get" className="filterbar" data-pending={pending || undefined}
      onChange={(e) => {
        const t = e.target as HTMLElement;
        if (t instanceof HTMLInputElement && t.type === "search") {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(go, 300);
        } else go();
      }}
      onSubmit={(e) => { e.preventDefault(); go(); }}>
      {children}
    </form>
  );
}
