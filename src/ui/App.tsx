import { useEffect, useState, type MouseEvent } from "react";
import { MachinesPage } from "./MachinesPage";
import { OptimizerPage } from "./OptimizerPage";

const PAGES = [
  { path: "/optimizer", title: "Optimizer" },
  { path: "/machines", title: "Virtual machines" },
] as const;

function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const sync = () => setPath(location.pathname);
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);
  return [path, (to) => {
    history.pushState(null, "", to);
    setPath(to);
  }];
}

export function App() {
  const [path, go] = usePath();
  const page = PAGES.find((p) => path.startsWith(p.path)) ?? PAGES[0];
  useEffect(() => void (document.title = `${page.title} · Compiler playground`), [page]);

  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? "");
  const pickTheme = (t: string) => {
    setTheme(t);
    if (t) document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
    try {
      localStorage.setItem("theme", t);
    } catch {
      // storage can be blocked; the choice then lasts until the page is closed
    }
  };
  const open = (e: MouseEvent, to: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    go(to);
  };

  return (
    <>
      <header>
        <h1>Compiler playground</h1>
        <nav aria-label="Workbench">
          {PAGES.map((p) => <a key={p.path} href={p.path} aria-current={p === page ? "page" : undefined} onClick={(e) => open(e, p.path)}>{p.title}</a>)}
        </nav>
        <label className="theme">Theme
          <select value={theme} onChange={(e) => pickTheme(e.target.value)}>
            <option value="">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
      </header>
      <main>{page.path === "/optimizer" ? <OptimizerPage /> : <MachinesPage />}</main>
      <footer>
        Everything runs in your browser. Built after the compiler construction and program optimization lectures at TUM.
        By <a href="https://manuellerchner.de/">Manuel Lerchner</a>.
      </footer>
    </>
  );
}
