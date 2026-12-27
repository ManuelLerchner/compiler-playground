import { useEffect, useState, type MouseEvent } from "react";
import { MachinesPage } from "./MachinesPage";
import { OptimizerPage } from "./OptimizerPage";
import { OverviewPage } from "./OverviewPage";
import { pageAt, WORKBENCHES } from "./pages";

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
    scrollTo(0, 0);
  }];
}

export function App() {
  const [path, go] = usePath();
  const page = pageAt(path);
  useEffect(() => void (document.title = page ? `${page.title} · Compiler playground` : "Compiler playground"), [page]);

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
  const link = (to: string) => ({
    href: to,
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      go(to);
    },
  });

  return (
    <>
      <header>
        <h1>Compiler playground</h1>
        <nav aria-label="Pages">
          <a {...link("/")} aria-current={page ? undefined : "page"}>Overview</a>
          {[...Map.groupBy(WORKBENCHES, (p) => p.language)].map(([language, pages]) => (
            <div key={language} role="group" aria-label={language} data-language={language}>
              <span>{language}</span>
              {pages.map((p) => <a key={p.path} {...link(p.path)} aria-current={p === page ? "page" : undefined}>{p.title}</a>)}
            </div>
          ))}
        </nav>
        <label className="theme">Theme
          <select value={theme} onChange={(e) => pickTheme(e.target.value)}>
            <option value="">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
      </header>
      <main>{!page ? <OverviewPage link={link} /> : page.machine ? <MachinesPage key={page.machine} machine={page.machine} /> : <OptimizerPage />}</main>
      <footer>
        Everything runs in your browser. Built after the compiler construction and program optimization lectures at TUM.
        By <a href="https://manuellerchner.de/">Manuel Lerchner</a>.
      </footer>
    </>
  );
}
