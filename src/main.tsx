import { createRoot } from "react-dom/client";
import { useState } from "react";
import { applyChange, checkUpstream, labels, loadPreview, loadWorkspace, openSession, update, type Action, type Approval, type Review, type UpstreamReport, type Workspace } from "./api";
import { Dashboard } from "./Dashboard";
import "./tokens.css";
import "./preview.css";

function Preview({ reviews, errors }: Awaited<ReturnType<typeof loadPreview>>) {
  return <>
    <header><strong><i aria-hidden="true">///</i> TAXIS</strong><span>Fixture preview</span></header>
    <main>
      <h1>Scanner states</h1>
      <p>Sample data only. Expand a result to inspect its evidence.</p>
      {errors.length > 0 && <p role="alert">{errors.join(" · ")}</p>}
      {reviews.length === 0 && <p>No sample results available.</p>}
      <section aria-label="Sample results">
        {reviews.map(({ name, path, agents, state, detail, repository }) =>
          <details key={path} data-state={state} open={state === "Flagged"}>
            <summary>
              <b>{name}</b>
              <span>{agents.join(", ")}</span>
              <em>{labels[state]}</em>
            </summary>
            <article>
              <code>{path}</code>
              <p>{detail}</p>
              {repository?.flags.map(({ pattern, file, line }) =>
                <p className="finding" key={JSON.stringify([pattern, file, line])}>
                  {pattern} · {file}{line !== null && `:${line}`}
                </p>
              )}
              {Object.entries(repository?.diffs ?? {}).map(([file, lines]) =>
                <pre key={file}>{lines.join("\n")}</pre>
              )}
            </article>
          </details>
        )}
      </section>
    </main>
  </>;
}

const container = document.getElementById("root");
if (!container) throw new Error("Missing root element");
const root = createRoot(container);
function App({ session, suggestions, initial }: Awaited<ReturnType<typeof openSession>> & { initial: Workspace }) {
  const [workspace, setWorkspace] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [scope, setScope] = useState<UpstreamReport>();
  const [report, setReport] = useState<UpstreamReport>();
  const [upstreamFailure, setUpstreamFailure] = useState<string>();
  const [controller, setController] = useState<AbortController>();
  const [outcomes, setOutcomes] = useState<Workspace["history"]>([]);
  async function apply(approval: Approval) {
    setBusy(true);
    setError(undefined);
    setOutcomes([]);
    try {
      const result = await applyChange(session, approval);
      setWorkspace(result.workspace);
      setOutcomes(result.outcomes);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Check History and the destination before retrying.");
    } finally {
      setScope(undefined);
      setReport(undefined);
      setUpstreamFailure(undefined);
      setBusy(false);
      window.scrollTo(0, 0);
    }
  }
  async function upstream(selected: Review[]) {
    const operation = new AbortController();
    setController(operation);
    setBusy(true);
    setError(undefined);
    setUpstreamFailure(undefined);
    try {
      const result = await checkUpstream(session, selected, operation.signal);
      if (selected.length) {
        setReport(result);
        setWorkspace(previous => ({ ...previous, history: result.history }));
      } else {
        setScope(result);
        setReport(undefined);
      }
    } catch (problem) {
      setUpstreamFailure(operation.signal.aborted ? "Upstream check canceled." :
        problem instanceof Error ? problem.message : "Upstream check failed");
    } finally {
      setController(undefined);
      setBusy(false);
    }
  }
  async function run(action: Action, showError = true) {
    const operation = action.path === "scan" || action.path === "sources" || action.path === "compare" ||
      action.path === "linked/check" ? new AbortController() : undefined;
    setController(operation);
    setBusy(true);
    setError(undefined);
    try {
      const updated = await update(session, action, operation?.signal);
      setWorkspace(updated);
      if (action.path === "edit/save") setOutcomes(updated.history.slice(0, 1));
      if (action.path === "scan" || action.path === "sources" || action.path === "forget" || action.path === "edit/save") {
        setScope(undefined);
        setReport(undefined);
        setUpstreamFailure(undefined);
      }
      return updated;
    } catch (problem) {
      const message = operation?.signal.aborted ? "Operation canceled. Reload to check the latest saved results." :
        problem instanceof Error ? problem.message : "Request failed";
      if (showError) setError(message);
      return message;
    } finally {
      setController(undefined);
      setBusy(false);
    }
  }
  return <Dashboard {...{ workspace, suggestions, busy, error, run, upstream, scope, report, upstreamFailure, controller, session, apply, outcomes }}
    dismiss={() => setOutcomes([])} />;
}

root.render(<main><p role="status">Loading workspace…</p></main>);
openSession().then(async session => {
  if (location.search === "?preview") {
    root.render(<div className="preview"><Preview {...await loadPreview(session.session)} /></div>);
  } else {
    root.render(<App {...session} initial={await loadWorkspace(session.session)} />);
  }
}).catch(problem => root.render(<main>
  <h1>Workspace unavailable</h1>
  <p role="alert">{problem instanceof Error ? problem.message : "Check the local server."}</p>
  <button className="primary" onClick={() => location.reload()}>Reload workspace</button>
</main>));
