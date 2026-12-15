import React, { useEffect, useState } from "react";
import { ArrangementStage } from "./components/ArrangementStage.tsx";
import { BenchmarkWorkspace } from "./components/BenchmarkWorkspace.tsx";
import { ComposerDeck } from "./components/ComposerDeck.tsx";
import { CoverRemixWorkspace } from "./components/CoverRemixWorkspace.tsx";
import { HardwarePatchbay } from "./components/HardwarePatchbay.tsx";
import { LeftBrowser } from "./components/LeftBrowser.tsx";
import { ScoreMidiWorkspace } from "./components/ScoreMidiWorkspace.tsx";
import { TopBar, type StudioTab } from "./components/TopBar.tsx";
import { TransportBar } from "./components/TransportBar.tsx";
import { useAudioStore } from "./stores/useAudioStore.ts";
import { useDaemonStore } from "./stores/useDaemonStore.ts";
import { useMidiStore } from "./stores/useMidiStore.ts";
import { useSessionStore } from "./stores/useSessionStore.ts";

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTab>("studio");

  const initWs = useDaemonStore((s) => s.initWs);
  const readiness = useDaemonStore((s) => s.info?.readiness);
  const initEngineHooks = useAudioStore((s) => s.initEngineHooks);
  const initMidi = useMidiStore((s) => s.initMidi);
  const loadInitialData = useSessionStore((s) => s.loadInitialData);

  useEffect(() => {
    initWs();
    initEngineHooks();
    void initMidi();
  }, [initWs, initEngineHooks, initMidi]);

  useEffect(() => {
    if (readiness === "ready") {
      useSessionStore.setState({ lastError: null });
      void loadInitialData();
    }
  }, [readiness, loadInitialData]);

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.code === "Space") {
        e.preventDefault();
        void useAudioStore.getState().togglePlay();
      } else if (e.key === "1") {
        setActiveTab("studio");
      } else if (e.key === "2") {
        setActiveTab("score");
      } else if (e.key === "3") {
        setActiveTab("cover");
      } else if (e.key === "4") {
        setActiveTab("benchmark");
      } else if (e.key.toLowerCase() === "l") {
        const audio = useAudioStore.getState();
        audio.setLoop(!audio.loopEnabled);
      } else if (e.key.toLowerCase() === "m") {
        const audio = useAudioStore.getState();
        audio.setBypass(!audio.bypassMastering);
      } else if (e.key.toLowerCase() === "a") {
        useAudioStore.getState().setCrossfade(0);
      } else if (e.key.toLowerCase() === "b") {
        useAudioStore.getState().setCrossfade(1);
      } else if (e.key.toLowerCase() === "r") {
        const sess = useSessionStore.getState();
        const pos = useAudioStore.getState().positionSec;
        if (sess.activeId && pos > 1) {
          void sess.forkRetake(sess.activeId, { seconds: pos });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0A0C10] text-[#E6EDF3] overflow-hidden">
      <TopBar activeTab={activeTab} onSelectTab={setActiveTab} />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <LeftBrowser onSelectTab={setActiveTab} />

        {activeTab === "studio" && (
          <main className="flex-1 flex flex-col gap-2.5 p-2.5 min-w-0 min-h-0 overflow-hidden">
            <ArrangementStage />
            <ComposerDeck onSelectTab={setActiveTab} />
          </main>
        )}

        {activeTab === "score" && <ScoreMidiWorkspace onSelectTab={setActiveTab} />}
        {activeTab === "cover" && <CoverRemixWorkspace onSelectTab={setActiveTab} />}
        {activeTab === "benchmark" && <BenchmarkWorkspace />}

        <HardwarePatchbay />
      </div>

      <TransportBar />
    </div>
  );
};

export default App;
