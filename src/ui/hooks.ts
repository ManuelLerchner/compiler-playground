import { useEffect, useRef, useState } from "react";

export function useDebounced<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** Left and right arrow, unless the user is typing or moving a control. */
export function useArrows(move: (delta: -1 | 1) => void): void {
  const latest = useRef(move);
  latest.current = move;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.altKey || e.ctrlKey || e.metaKey || el.closest?.("input, select, textarea, .cm-editor")) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        latest.current(e.key === "ArrowRight" ? 1 : -1);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
}

/** Calls `tick` repeatedly while playing; stops as soon as it returns false. */
export function usePlayer(tick: () => boolean, ms: number): [boolean, (on: boolean) => void] {
  const [playing, setPlaying] = useState(false);
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      if (!latest.current()) setPlaying(false);
    }, ms);
    return () => clearInterval(t);
  }, [playing, ms]);
  return [playing, setPlaying];
}
