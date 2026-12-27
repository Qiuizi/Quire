import { useEffect, useRef, useState, type RefObject } from "react";

export function useElementSize<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setSize((prev) => {
        const w = Math.round(r.width);
        const h = Math.round(r.height);
        return prev.width === w && prev.height === h ? prev : { width: w, height: h };
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1));
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    let disposed = false;
    const bind = () => {
      if (disposed) return;
      try {
        mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      } catch {
        mq = null;
        return;
      }
      const onChange = () => {
        setDpr(window.devicePixelRatio || 1);
        bind();
      };
      mq.addEventListener("change", onChange, { once: true });
    };
    bind();
    const onResize = () => setDpr(window.devicePixelRatio || 1);
    window.addEventListener("resize", onResize);
    return () => {
      disposed = true;
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return dpr;
}

export function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return debounced;
}