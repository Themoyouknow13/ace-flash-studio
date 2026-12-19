import React, { useEffect, useState } from "react";
import { Upload, Wand2 } from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useSessionStore } from "../stores/useSessionStore.ts";
import type { MatcheringResult } from "../stores/types.ts";

export const MatcheringCard: React.FC = () => {
  const activeId = useSessionStore((s) => s.activeId);
  const sessions = useSessionStore((s) => s.sessions);
  const refreshLibrary = useSessionStore((s) => s.refreshLibrary);
  const selectTakeB = useSessionStore((s) => s.selectTakeB);

  const [refs, setRefs] = useState<Array<{ fileName: string; sizeBytes: number }>>([]);
  const [refMode, setRefMode] = useState<"session" | "upload">("session");
  const [refSessionId, setRefSessionId] = useState("");
  const [refFileName, setRefFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<MatcheringResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRefs = async () => {
    try {
      const r = await aceClient.listMatcheringRefs();
      setRefs(r.refs);
      if (!refFileName && r.refs.length > 0) setRefFileName(r.refs[0].fileName);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadRefs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const res = await aceClient.uploadMatcheringRef(file);
      await loadRefs();
      setRefFileName(res.fileName);
      setRefMode("upload");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleRun = async () => {
    if (!activeId) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await aceClient.runMatchering(activeId, {
        referenceSessionId: refMode === "session" ? refSessionId : undefined,
        referenceFileName: refMode === "upload" ? refFileName : undefined,
        importToLibrary: true,
      });
      setResult(res);
      if (res.importedSessionId) {
        await refreshLibrary();
        await selectTakeB(res.importedSessionId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 pt-2 border-t border-[#1D2432] flex items-center justify-between gap-2 flex-wrap font-mono-num text-[10px]">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="hardware-label text-[#A78BFA] flex items-center gap-1">
          <Wand2 className="w-3 h-3" /> MATCHERING REF MASTER
        </span>
        <select
          value={refMode}
          onChange={(e) => setRefMode(e.target.value as "session" | "upload")}
          className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-white outline-none"
        >
          <option value="session">Library Track</option>
          <option value="upload">Uploaded Reference</option>
        </select>

        {refMode === "session" ? (
          <select
            value={refSessionId}
            onChange={(e) => setRefSessionId(e.target.value)}
            className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-0.5 text-white outline-none max-w-[200px]"
          >
            <option value="">Pick reference take...</option>
            {sessions
              .filter((s) => s.id !== activeId)
              .slice(0, 40)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || s.caption.slice(0, 28)}
                </option>
              ))}
          </select>
        ) : (
          <select
            value={refFileName}
            onChange={(e) => setRefFileName(e.target.value)}
            className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-0.5 text-white outline-none max-w-[180px]"
          >
            {refs.length === 0 && <option value="">No uploaded refs yet</option>}
            {refs.map((r) => (
              <option key={r.fileName} value={r.fileName}>
                {r.fileName}
              </option>
            ))}
          </select>
        )}

        <label className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#141923] hover:bg-[#1E2534] border border-[#252E3E] text-[#CBD5E1] cursor-pointer">
          <Upload className="w-3 h-3 text-[#2EE6A6]" />
          <span>{uploading ? "Uploading..." : "Upload Ref"}</span>
          <input
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUpload(f);
              e.target.value = "";
            }}
          />
        </label>

        <button
          onClick={() => void handleRun()}
          disabled={
            !activeId ||
            busy ||
            (refMode === "session" ? !refSessionId : !refFileName)
          }
          className="px-2.5 py-0.5 rounded bg-[#A78BFA] hover:brightness-110 disabled:opacity-40 text-[#0A0C10] font-bold"
        >
          {busy ? "Matching..." : "Match & Load Deck B"}
        </button>
      </div>

      {error && <span className="text-[#F45D48]">{error}</span>}
      {result && (
        <span className="text-[#2EE6A6]">
          Before {result.before.integratedLufs} LUFS → Matched {result.after.integratedLufs} LUFS (Ref{" "}
          {result.reference.integratedLufs}) · Deck B Ready
        </span>
      )}
    </div>
  );
};
