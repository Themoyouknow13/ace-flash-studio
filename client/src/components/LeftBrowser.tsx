import React, { useMemo, useState } from "react";
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  Library,
  Music,
  Package,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import { aceClient } from "../api/aceClient.ts";
import { useComposerStore } from "../stores/useComposerStore.ts";
import { buildLineageTree, useSessionStore, type LineageNode } from "../stores/useSessionStore.ts";
import { useAudioStore } from "../stores/useAudioStore.ts";
import type { SavedPrompt } from "../stores/types.ts";
import type { StudioTab } from "./TopBar.tsx";

interface LeftBrowserProps {
  onSelectTab: (tab: StudioTab) => void;
}

export const LeftBrowser: React.FC<LeftBrowserProps> = ({ onSelectTab }) => {
  const [tab, setTab] = useState<"takes" | "crate" | "prompts">("takes");
  const [crateSearch, setCrateSearch] = useState("");
  const [crateLang, setCrateLang] = useState("all");
  const [crateType, setCrateType] = useState<"all" | "vocal" | "instrumental">("all");
  const [vaultSearch, setVaultSearch] = useState("");
  const [vaultCategory, setVaultCategory] = useState("all");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [packToast, setPackToast] = useState<{ label: string; folderPath?: string } | null>(null);
  const [editingPrompt, setEditingPrompt] = useState<{
    id: string;
    name: string;
    style: string;
    bpm: string;
    keyscale: string;
    caption: string;
    lyrics: string;
  } | null>(null);

  const sessions = useSessionStore((s) => s.sessions);
  const forkMap = useSessionStore((s) => s.forkMap);
  const examples = useSessionStore((s) => s.examples);
  const savedPrompts = useSessionStore((s) => s.savedPrompts);
  const promptMeta = useSessionStore((s) => s.promptMeta);
  const hiddenTakeIds = useSessionStore((s) => s.hiddenTakeIds);
  const showHiddenTakes = useSessionStore((s) => s.showHiddenTakes);
  const playlists = useSessionStore((s) => s.playlists);
  const activePlaylist = useSessionStore((s) => s.activePlaylist);
  const searchQuery = useSessionStore((s) => s.searchQuery);
  const sortBy = useSessionStore((s) => s.sortBy);
  const activeId = useSessionStore((s) => s.activeId);
  const compareId = useSessionStore((s) => s.compareId);

  const setFilter = useSessionStore((s) => s.setFilter);
  const selectTakeA = useSessionStore((s) => s.selectTakeA);
  const selectTakeB = useSessionStore((s) => s.selectTakeB);
  const rateSong = useSessionStore((s) => s.rateSong);
  const renameSong = useSessionStore((s) => s.renameSong);
  const updatePrompt = useSessionStore((s) => s.updatePrompt);
  const deletePrompt = useSessionStore((s) => s.deletePrompt);
  const hideTake = useSessionStore((s) => s.hideTake);
  const hideFailedTakes = useSessionStore((s) => s.hideFailedTakes);
  const setShowHiddenTakes = useSessionStore((s) => s.setShowHiddenTakes);
  const createPlaylist = useSessionStore((s) => s.createPlaylist);

  const loadExample = useComposerStore((s) => s.loadExample);
  const loadPresetWithMeta = useComposerStore((s) => s.loadPresetWithMeta);
  const setCrossfade = useAudioStore((s) => s.setCrossfade);

  const visibleSessions = useMemo(
    () =>
      showHiddenTakes
        ? sessions
        : sessions.filter((s) => !hiddenTakeIds.includes(s.id)),
    [sessions, hiddenTakeIds, showHiddenTakes]
  );

  const lineageRoots = useMemo(
    () => buildLineageTree(visibleSessions, forkMap),
    [visibleSessions, forkMap]
  );

  const failedCount = useMemo(
    () => visibleSessions.filter((s) => s.status === "failed").length,
    [visibleSessions]
  );

  const vaultCategories = useMemo(() => {
    const cats = new Set<string>();
    for (const sp of savedPrompts) {
      const c = promptMeta[sp.id]?.category || sp.style;
      if (c && c.trim()) cats.add(c.trim());
    }
    return Array.from(cats).sort();
  }, [savedPrompts, promptMeta]);

  const filteredVaultPrompts = useMemo(() => {
    const q = vaultSearch.trim().toLowerCase();
    return savedPrompts.filter((sp) => {
      const cat = (promptMeta[sp.id]?.category || sp.style || "").trim();
      if (vaultCategory !== "all" && cat !== vaultCategory) return false;
      if (!q) return true;
      return (
        sp.name.toLowerCase().includes(q) ||
        sp.caption.toLowerCase().includes(q) ||
        cat.toLowerCase().includes(q)
      );
    });
  }, [savedPrompts, promptMeta, vaultSearch, vaultCategory]);

  const crateLanguages = useMemo(() => {
    const setLang = new Set<string>();
    for (const ex of examples) {
      if (ex.language) setLang.add(ex.language);
    }
    return Array.from(setLang).sort();
  }, [examples]);

  const filteredExamples = useMemo(() => {
    const q = crateSearch.trim().toLowerCase();
    return examples.filter((ex) => {
      if (crateLang !== "all" && ex.language !== crateLang) return false;
      const isInst =
        (ex.language || "").toLowerCase() === "instrumental" ||
        !ex.lyrics ||
        ex.lyrics
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .every((l) => /^\[.*\]$/.test(l));
      if (crateType === "vocal" && isInst) return false;
      if (crateType === "instrumental" && !isInst) return false;
      if (!q) return true;
      return (
        ex.caption.toLowerCase().includes(q) ||
        (ex.style || "").toLowerCase().includes(q) ||
        (ex.language || "").toLowerCase().includes(q)
      );
    });
  }, [examples, crateSearch, crateLang, crateType]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const formatDur = (sec: number) => {
    if (!sec || !Number.isFinite(sec)) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  };

  const handleExportVibePack = async (
    e: React.MouseEvent,
    sessionId: string,
    title: string
  ) => {
    e.stopPropagation();
    const packName = window.prompt("Vibe Pack folder name (LoRA dataset):", "Curated_Vibe_Pack");
    if (!packName) return;
    try {
      const res = await aceClient.exportVibePack(sessionId, { packName, title });
      setPackToast({ label: `Vibe Pack saved (${res.files.length} files)`, folderPath: res.folderPath });
      window.setTimeout(() => setPackToast(null), 5000);
    } catch (err) {
      setPackToast({ label: err instanceof Error ? err.message : String(err) });
      window.setTimeout(() => setPackToast(null), 4000);
    }
  };

  const openPromptEditor = (sp: SavedPrompt) => {
    const meta = promptMeta[sp.id] || {};
    setEditingPrompt({
      id: sp.id,
      name: sp.name,
      style: meta.category || sp.style || "",
      bpm: meta.bpm || "",
      keyscale: meta.keyscale || "",
      caption: sp.caption,
      lyrics: sp.lyrics || "",
    });
  };

  const renderNode = (node: LineageNode, depth = 0): React.ReactNode => {
    const s = node.session;
    const isA = activeId === s.id;
    const isB = compareId === s.id;
    const isHidden = hiddenTakeIds.includes(s.id);
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsedIds.has(s.id);

    return (
      <div key={s.id}>
        <div
          onClick={() => void selectTakeA(s.id, false)}
          style={{ marginLeft: `${depth * 12}px` }}
          className={`group rounded-md p-2 mb-1 border cursor-pointer transition ${
            isA
              ? "bg-[#192330] border-[#2EE6A6]/60 shadow-[inset_2px_0_0_#2EE6A6]"
              : isB
                ? "bg-[#221A1D] border-[#F45D48]/60 shadow-[inset_2px_0_0_#F45D48]"
                : "bg-[#121620] border-[#1F2735] hover:border-[#323F54]"
          } ${isHidden ? "opacity-60" : ""}`}
        >
          <div className="flex items-start justify-between gap-1.5">
            <div className="flex items-center gap-1 min-w-0 flex-1">
              {hasChildren && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCollapse(s.id);
                  }}
                  className="text-[#7D889B] hover:text-white shrink-0"
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
              )}
              {depth > 0 && <GitBranch className="w-3 h-3 text-[#F45D48] shrink-0" />}
              {renamingId === s.id ? (
                <input
                  autoFocus
                  value={renameText}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.stopPropagation();
                      const next = renameText.trim();
                      setRenamingId(null);
                      if (next) void renameSong(s.id, next);
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      setRenamingId(null);
                    }
                  }}
                  onBlur={() => {
                    const next = renameText.trim();
                    setRenamingId(null);
                    if (next && next !== s.title) void renameSong(s.id, next);
                  }}
                  className="w-full bg-[#0B0E14] border border-[#2EE6A6] rounded px-1 py-0.5 text-xs text-white outline-none"
                />
              ) : (
                <span className="text-xs font-medium text-white truncate">
                  {s.title || s.caption.slice(0, 32)}
                </span>
              )}
            </div>
            <span className="font-mono-num text-[10px] text-[#7D889B] shrink-0">
              {formatDur(s.seconds)}
            </span>
          </div>

          <div className="text-[10px] text-[#7D889B] truncate mt-0.5">{s.caption}</div>

          <div className="flex items-center justify-between mt-1.5 gap-1">
            <div className="flex items-center gap-1">
              <span
                className={`font-mono-num text-[9px] uppercase px-1 rounded ${
                  s.status === "complete"
                    ? "bg-[#2EE6A6]/15 text-[#2EE6A6]"
                    : s.status === "running"
                      ? "bg-[#F59E0B]/20 text-[#F59E0B] animate-pulse"
                      : s.status === "failed"
                        ? "bg-[#F45D48]/20 text-[#F45D48]"
                        : "bg-[#1F2735] text-[#9AA6BA]"
                }`}
              >
                {s.status}
              </span>
              {node.cutSeconds !== undefined && (
                <span className="font-mono-num text-[9px] text-[#F45D48]">
                  @{Math.round(node.cutSeconds)}s
                </span>
              )}
            </div>

            <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(s.id);
                  setRenameText(s.title || "");
                }}
                className="p-0.5 rounded hover:bg-[#232C3B] text-[#6B768A] hover:text-white"
                title="Rename Take"
              >
                <Pencil className="w-2.5 h-2.5" />
              </button>
              {s.status === "complete" && (
                <button
                  onClick={(e) => void handleExportVibePack(e, s.id, s.title || s.caption.slice(0, 32))}
                  className="p-0.5 rounded hover:bg-[#232C3B] text-[#6B768A] hover:text-[#A78BFA]"
                  title="Export to LoRA Vibe Pack"
                >
                  <Package className="w-2.5 h-2.5" />
                </button>
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void hideTake(s.id);
                }}
                className="p-0.5 rounded hover:bg-[#232C3B] text-[#6B768A] hover:text-[#F45D48]"
                title={isHidden ? "Restore Take" : "Hide / Archive Take"}
              >
                {isHidden ? <Eye className="w-2.5 h-2.5 text-[#2EE6A6]" /> : <EyeOff className="w-2.5 h-2.5" />}
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void rateSong(s.id, s.rating === 1 ? 0 : 1);
                }}
                className={`p-0.5 rounded hover:bg-[#232C3B] ${
                  s.rating === 1 ? "text-[#2EE6A6]" : "text-[#6B768A]"
                }`}
                title="Like Take"
              >
                <ThumbsUp className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void rateSong(s.id, s.rating === -1 ? 0 : -1);
                }}
                className={`p-0.5 rounded hover:bg-[#232C3B] ${
                  s.rating === -1 ? "text-[#F45D48]" : "text-[#6B768A]"
                }`}
                title="Dislike Take"
              >
                <ThumbsDown className="w-3 h-3" />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void selectTakeA(s.id, true);
                  setCrossfade(0);
                }}
                className={`px-1.5 py-0.5 rounded font-mono-num text-[9px] font-bold ${
                  isA ? "bg-[#2EE6A6] text-[#0A0C10]" : "bg-[#1E2634] text-[#9AA6BA] hover:text-white"
                }`}
                title="Load & Play on Deck A"
              >
                A
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void selectTakeB(isB ? null : s.id);
                }}
                className={`px-1.5 py-0.5 rounded font-mono-num text-[9px] font-bold ${
                  isB ? "bg-[#F45D48] text-white" : "bg-[#1E2634] text-[#9AA6BA] hover:text-white"
                }`}
                title="Load on Deck B for Instant A/B Compare"
              >
                B
              </button>
            </div>
          </div>
        </div>
        {hasChildren && !isCollapsed && (
          <div className="border-l border-[#F45D48]/30 ml-2 pl-1">
            {node.children.map((ch) => renderNode(ch, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="w-[270px] shrink-0 hardware-panel border-r border-[#222A38] flex flex-col overflow-hidden">
      {/* Sidebar Tabs */}
      <div className="p-2 border-b border-[#222A38] bg-[#10141C]">
        <div className="grid grid-cols-3 gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#222A38]">
          <button
            onClick={() => setTab("takes")}
            className={`py-1 rounded text-[10px] font-display font-semibold tracking-wider transition ${
              tab === "takes"
                ? "bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/40"
                : "text-[#7D889B] hover:text-white"
            }`}
          >
            TAKES {sessions.length}
          </button>
          <button
            onClick={() => setTab("crate")}
            className={`py-1 rounded text-[10px] font-display font-semibold tracking-wider transition ${
              tab === "crate"
                ? "bg-[#2EE6A6]/15 text-[#2EE6A6] border border-[#2EE6A6]/40"
                : "text-[#7D889B] hover:text-white"
            }`}
          >
            CRATE {examples.length || 200}
          </button>
          <button
            onClick={() => setTab("prompts")}
            className={`py-1 rounded text-[10px] font-display font-semibold tracking-wider transition ${
              tab === "prompts"
                ? "bg-[#A78BFA]/20 text-[#A78BFA] border border-[#A78BFA]/40"
                : "text-[#7D889B] hover:text-white"
            }`}
          >
            VAULT
          </button>
        </div>
      </div>

      {/* TAKES TAB */}
      {tab === "takes" && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2 space-y-1.5 border-b border-[#1D2432]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#647084] absolute left-2 top-2" />
              <input
                value={searchQuery}
                onChange={(e) => setFilter({ searchQuery: e.target.value })}
                placeholder="Search takes..."
                className="w-full bg-[#0B0E14] border border-[#232C3C] rounded pl-7 pr-2 py-1 text-xs text-white placeholder-[#566175] outline-none focus:border-[#2EE6A6]"
              />
            </div>
            <div className="flex items-center gap-1">
              {(["newest", "liked", "oldest"] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => setFilter({ sortBy: s })}
                  className={`flex-1 py-0.5 rounded text-[10px] uppercase font-mono-num ${
                    sortBy === s
                      ? "bg-[#1D2534] text-[#2EE6A6] border border-[#2EE6A6]/40"
                      : "text-[#6E788A] hover:text-white bg-[#0D1118]"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
            {(failedCount > 0 || hiddenTakeIds.length > 0) && (
              <div className="flex items-center justify-between gap-1 font-mono-num text-[9px]">
                {failedCount > 0 && (
                  <button
                    onClick={() => void hideFailedTakes()}
                    className="px-1.5 py-0.5 rounded bg-[#F45D48]/15 text-[#F45D48] hover:bg-[#F45D48]/25"
                  >
                    Clean {failedCount} Failed
                  </button>
                )}
                {hiddenTakeIds.length > 0 && (
                  <button
                    onClick={() => setShowHiddenTakes(!showHiddenTakes)}
                    className="ml-auto px-1.5 py-0.5 rounded bg-[#181F2B] text-[#8A96AA] hover:text-white"
                  >
                    {showHiddenTakes ? "Hide Archived" : `Archived (${hiddenTakeIds.length})`}
                  </button>
                )}
              </div>
            )}
            {packToast && (
              <div className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-[#A78BFA]/15 border border-[#A78BFA]/40 text-[10px] text-[#E6EDF3]">
                <span className="truncate">{packToast.label}</span>
                {packToast.folderPath && (
                  <button
                    onClick={() => void aceClient.openFolder(packToast.folderPath!)}
                    className="text-[#2EE6A6] shrink-0"
                    title="Open Folder"
                  >
                    <FolderOpen className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {lineageRoots.length === 0 ? (
              <div className="text-center py-8 px-3">
                <Music className="w-8 h-8 text-[#2D3648] mx-auto mb-2" />
                <p className="text-xs text-[#7D889B] leading-relaxed">
                  No takes yet. Generate a song from the Composer Deck, load one from{" "}
                  <button
                    onClick={() => setTab("crate")}
                    className="text-[#2EE6A6] underline"
                  >
                    CRATE 200
                  </button>
                  , or sketch with your MPK Mini in{" "}
                  <button
                    onClick={() => onSelectTab("score")}
                    className="text-[#A78BFA] underline"
                  >
                    SCORE & MIDI
                  </button>
                  .
                </p>
              </div>
            ) : (
              lineageRoots.map((n) => renderNode(n, 0))
            )}
          </div>
        </div>
      )}

      {/* CRATE 200 TAB */}
      {tab === "crate" && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2 space-y-1.5 border-b border-[#1D2432]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#647084] absolute left-2 top-2" />
              <input
                value={crateSearch}
                onChange={(e) => setCrateSearch(e.target.value)}
                placeholder="Filter 200 SongBench examples..."
                className="w-full bg-[#0B0E14] border border-[#232C3C] rounded pl-7 pr-2 py-1 text-xs text-white placeholder-[#566175] outline-none focus:border-[#2EE6A6]"
              />
            </div>
            <div className="flex gap-1">
              <select
                value={crateLang}
                onChange={(e) => setCrateLang(e.target.value)}
                className="flex-1 bg-[#0B0E14] border border-[#232C3C] rounded px-1.5 py-1 text-[10px] text-[#CBD5E1] outline-none"
              >
                <option value="all">All Languages (30)</option>
                {crateLanguages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
              <select
                value={crateType}
                onChange={(e) => setCrateType(e.target.value as "all" | "vocal" | "instrumental")}
                className="bg-[#0B0E14] border border-[#232C3C] rounded px-1.5 py-1 text-[10px] text-[#CBD5E1] outline-none"
              >
                <option value="all">All</option>
                <option value="vocal">Vocal</option>
                <option value="instrumental">Inst</option>
              </select>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredExamples.map((ex) => (
              <div
                key={String(ex.id)}
                className="p-2 rounded bg-[#121620] border border-[#1F2735] hover:border-[#2EE6A6]/50 transition"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono-num text-[10px] text-[#F59E0B]">
                    #{String(ex.id).padStart(3, "0")} · {ex.language || "en"}
                  </span>
                  <button
                    onClick={() => {
                      loadExample(ex.caption, ex.lyrics || "");
                      onSelectTab("studio");
                    }}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2EE6A6]/15 hover:bg-[#2EE6A6]/30 text-[#2EE6A6] text-[10px] font-semibold"
                  >
                    <Sparkles className="w-2.5 h-2.5" /> Load
                  </button>
                </div>
                <p className="text-[11px] text-[#D3DCE8] line-clamp-2 mt-1">{ex.caption}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PROMPTS & PLAYLISTS VAULT TAB */}
      {tab === "prompts" && (
        <div className="flex-1 overflow-y-auto p-2 space-y-3">
          <div>
            <div className="hardware-label flex items-center gap-1 mb-1.5">
              <Library className="w-3 h-3 text-[#A78BFA]" /> Playlists
            </div>
            <div className="flex gap-1 mb-2">
              <input
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="New playlist..."
                className="flex-1 bg-[#0B0E14] border border-[#232C3C] rounded px-2 py-1 text-xs text-white outline-none"
              />
              <button
                onClick={() => {
                  if (!newPlaylistName.trim()) return;
                  void createPlaylist(newPlaylistName.trim());
                  setNewPlaylistName("");
                }}
                className="px-2 rounded bg-[#1F2736] hover:bg-[#2A3548] text-white"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1">
              <button
                onClick={() => {
                  setFilter({ activePlaylist: "" });
                  setTab("takes");
                }}
                className={`w-full text-left px-2 py-1 rounded text-xs ${
                  !activePlaylist ? "bg-[#1C2332] text-[#2EE6A6]" : "text-[#9AA6BA] hover:bg-[#151A24]"
                }`}
              >
                All Library Songs
              </button>
              {playlists.map((pl) => (
                <button
                  key={pl.id}
                  onClick={() => {
                    setFilter({ activePlaylist: pl.id });
                    setTab("takes");
                  }}
                  className={`w-full flex items-center justify-between px-2 py-1 rounded text-xs ${
                    activePlaylist === pl.id
                      ? "bg-[#1C2332] text-[#2EE6A6]"
                      : "text-[#9AA6BA] hover:bg-[#151A24]"
                  }`}
                >
                  <span className="truncate">{pl.name}</span>
                  <span className="font-mono-num text-[10px] text-[#647084]">
                    {pl.songs.length}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="hardware-label flex items-center justify-between gap-1 mb-1.5">
              <span className="flex items-center gap-1">
                <Bookmark className="w-3 h-3 text-[#F59E0B]" /> Saved Prompts ({filteredVaultPrompts.length}/{savedPrompts.length})
              </span>
            </div>
            <div className="space-y-1.5 mb-2">
              <div className="relative">
                <Search className="w-3 h-3 text-[#647084] absolute left-2 top-2" />
                <input
                  value={vaultSearch}
                  onChange={(e) => setVaultSearch(e.target.value)}
                  placeholder="Search VAULT..."
                  className="w-full bg-[#0B0E14] border border-[#232C3C] rounded pl-6 pr-2 py-1 text-[11px] text-white outline-none focus:border-[#A78BFA]"
                />
              </div>
              {vaultCategories.length > 0 && (
                <select
                  value={vaultCategory}
                  onChange={(e) => setVaultCategory(e.target.value)}
                  className="w-full bg-[#0B0E14] border border-[#232C3C] rounded px-2 py-1 text-[10px] text-[#CBD5E1] outline-none"
                >
                  <option value="all">All Vibes / Styles</option>
                  {vaultCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {editingPrompt && (
              <div className="p-2 rounded bg-[#141A26] border border-[#A78BFA] space-y-1.5 mb-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono-num text-[9px] text-[#A78BFA] font-bold">
                    EDIT VAULT RECIPE
                  </span>
                  <button
                    onClick={() => setEditingPrompt(null)}
                    className="text-[#7D889B] hover:text-white"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                <input
                  value={editingPrompt.name}
                  onChange={(e) => setEditingPrompt({ ...editingPrompt, name: e.target.value })}
                  placeholder="Name"
                  className="w-full bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[11px] text-white outline-none"
                />
                <div className="grid grid-cols-3 gap-1">
                  <input
                    value={editingPrompt.style}
                    onChange={(e) => setEditingPrompt({ ...editingPrompt, style: e.target.value })}
                    placeholder="Vibe"
                    className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[10px] text-[#A78BFA] outline-none"
                  />
                  <input
                    value={editingPrompt.bpm}
                    onChange={(e) => setEditingPrompt({ ...editingPrompt, bpm: e.target.value })}
                    placeholder="BPM"
                    className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[10px] text-[#2EE6A6] outline-none"
                  />
                  <input
                    value={editingPrompt.keyscale}
                    onChange={(e) => setEditingPrompt({ ...editingPrompt, keyscale: e.target.value })}
                    placeholder="Key"
                    className="bg-[#0B0E14] border border-[#242C3A] rounded px-1.5 py-0.5 text-[10px] text-[#F59E0B] outline-none"
                  />
                </div>
                <textarea
                  rows={3}
                  value={editingPrompt.caption}
                  onChange={(e) => setEditingPrompt({ ...editingPrompt, caption: e.target.value })}
                  className="w-full bg-[#0B0E14] border border-[#242C3A] rounded p-1.5 text-[10px] text-white outline-none resize-none"
                />
                <textarea
                  rows={3}
                  value={editingPrompt.lyrics}
                  onChange={(e) => setEditingPrompt({ ...editingPrompt, lyrics: e.target.value })}
                  className="w-full bg-[#0B0E14] border border-[#242C3A] rounded p-1.5 font-mono-num text-[10px] text-white outline-none resize-none"
                />
                <button
                  onClick={async () => {
                    const prevMeta = promptMeta[editingPrompt.id] || {};
                    await updatePrompt(
                      editingPrompt.id,
                      {
                        name: editingPrompt.name,
                        style: editingPrompt.style,
                        caption: editingPrompt.caption,
                        lyrics: editingPrompt.lyrics,
                      },
                      {
                        ...prevMeta,
                        category: editingPrompt.style || undefined,
                        bpm: editingPrompt.bpm || undefined,
                        keyscale: editingPrompt.keyscale || undefined,
                      }
                    );
                    setEditingPrompt(null);
                  }}
                  className="w-full flex items-center justify-center gap-1 py-1 rounded bg-[#2EE6A6] text-[#0A0C10] text-[10px] font-bold"
                >
                  <Check className="w-3 h-3" /> Save Changes
                </button>
              </div>
            )}

            {filteredVaultPrompts.length === 0 ? (
              <div className="text-[11px] text-[#647084]">
                {savedPrompts.length === 0
                  ? "Click Save to VAULT in the Composer Deck to store recipes here."
                  : "No matching VAULT recipes."}
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredVaultPrompts.map((sp) => {
                  const meta = promptMeta[sp.id];
                  return (
                    <div
                      key={sp.id}
                      className="p-2 rounded bg-[#121620] border border-[#1F2735] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium text-white truncate">{sp.name}</span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            onClick={() => {
                              loadPresetWithMeta(sp.caption, sp.lyrics, meta);
                              onSelectTab("studio");
                            }}
                            className="p-1 rounded bg-[#2EE6A6]/15 text-[#2EE6A6] hover:bg-[#2EE6A6]/30"
                            title="Load Recipe & Metadata"
                          >
                            <Play className="w-2.5 h-2.5" />
                          </button>
                          <button
                            onClick={() => openPromptEditor(sp)}
                            className="p-1 rounded text-[#7D889B] hover:text-white"
                            title="Edit Recipe"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                          </button>
                          <button
                            onClick={() => void deletePrompt(sp.id)}
                            className="p-1 rounded text-[#7D889B] hover:text-[#F45D48]"
                            title="Delete Prompt"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </div>
                      {(meta?.bpm || meta?.keyscale || sp.style) && (
                        <div className="flex items-center gap-1 flex-wrap font-mono-num text-[9px]">
                          {meta?.bpm && (
                            <span className="px-1 rounded bg-[#2EE6A6]/15 text-[#2EE6A6]">
                              {meta.bpm} BPM
                            </span>
                          )}
                          {meta?.keyscale && (
                            <span className="px-1 rounded bg-[#A78BFA]/15 text-[#A78BFA]">
                              {meta.keyscale}
                            </span>
                          )}
                          {(meta?.category || sp.style) && (
                            <span className="px-1 rounded bg-[#1C2332] text-[#9AA6BA] truncate max-w-[140px]">
                              {meta?.category || sp.style}
                            </span>
                          )}
                        </div>
                      )}
                      <p className="text-[10px] text-[#7D889B] line-clamp-2">{sp.caption}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
