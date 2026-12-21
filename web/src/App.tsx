import { useCallback, useState } from "react";
import { useAppSelector } from "./store/store";
import { selectCloseState } from "./store/closeSlice";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { ReconciliationView } from "./components/ReconciliationView";
import { MatchingView } from "./components/MatchingView";
import { StreamLabView } from "./components/StreamLabView";
import { EvalHarnessView } from "./components/EvalHarnessView";
import { AuditView } from "./components/AuditView";
import { MaxDrawer } from "./components/MaxDrawer";

export function App() {
  const close = useAppSelector(selectCloseState);
  const [evalBadge, setEvalBadge] = useState<string>("48/48");
  const [evalAllPassed, setEvalAllPassed] = useState<boolean>(true);

  const handleEvalResult = useCallback((passed: number, total: number) => {
    setEvalBadge(`${passed}/${total}`);
    setEvalAllPassed(passed === total && total > 0);
  }, []);

  return (
    <div className={`app-shell ${close.drawerOpen ? "drawer-open" : ""}`}>
      <Sidebar evalBadge={evalBadge} evalAllPassed={evalAllPassed} />

      <div className="workspace-col">
        <TopBar />
        <main className="main-content">
          {close.activeTab === "reconciliations" && <ReconciliationView />}
          {close.activeTab === "matching" && <MatchingView />}
          {close.activeTab === "stream" && <StreamLabView />}
          {close.activeTab === "evals" && (
            <EvalHarnessView onSummaryChange={handleEvalResult} />
          )}
          {close.activeTab === "audit" && <AuditView />}
        </main>
      </div>

      <MaxDrawer />
    </div>
  );
}
