import React, { useMemo, useState } from "react";
import { buildSongbookLines, getGuitarChordShape, transposeChordSymbol, type GuitarChordShape } from "../music/chordDiagrams.ts";
import type { ParsedScore } from "../music/abcModel.ts";

interface SongbookViewProps {
  title: string;
  lyrics: string;
  parsed: ParsedScore | null;
}

const ChordSvg: React.FC<{ shape: GuitarChordShape }> = ({ shape }) => {
  const minFret = shape.baseFret > 1 ? shape.baseFret : 1;
  return (
    <div className="bg-[#0D1119] border border-[#222B3B] rounded p-2 flex flex-col items-center gap-1 w-24 shrink-0">
      <span className="font-mono-num text-xs font-bold text-[#2EE6A6]">{shape.name}</span>
      <svg width="72" height="78" viewBox="0 0 72 78">
        {minFret > 1 && (
          <text x="2" y="22" fill="#F59E0B" fontSize="9" fontFamily="monospace">
            {minFret}fr
          </text>
        )}
        {/* Top nut */}
        <line
          x1="14"
          y1="14"
          x2="64"
          y2="14"
          stroke={minFret === 1 ? "#E6EDF3" : "#475569"}
          strokeWidth={minFret === 1 ? 3 : 1}
        />
        {/* 4 fret lines */}
        {[1, 2, 3, 4].map((f) => (
          <line
            key={f}
            x1="14"
            y1={14 + f * 14}
            x2="64"
            y2={14 + f * 14}
            stroke="#334155"
            strokeWidth={1}
          />
        ))}
        {/* 6 strings */}
        {shape.frets.map((fret, sIdx) => {
          const x = 14 + sIdx * 10;
          const relFret = fret > 0 ? fret - minFret + 1 : fret;
          return (
            <g key={sIdx}>
              <line x1={x} y1="14" x2={x} y2="70" stroke="#475569" strokeWidth={1} />
              {fret === -1 && (
                <text x={x - 3} y="10" fill="#F45D48" fontSize="9" fontFamily="monospace">
                  ×
                </text>
              )}
              {fret === 0 && (
                <circle cx={x} cy="8" r="2.8" fill="none" stroke="#2EE6A6" strokeWidth="1.2" />
              )}
              {relFret >= 1 && relFret <= 4 && (
                <circle cx={x} cy={14 + relFret * 14 - 7} r="4.2" fill="#A78BFA" />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const SongbookView: React.FC<SongbookViewProps> = ({ title, lyrics, parsed }) => {
  const [transpose, setTranspose] = useState(0);
  const [capo, setCapo] = useState(0);

  const uniqueChords = useMemo(() => {
    const raw = (parsed?.chords || []).map((c) => c.text).filter(Boolean);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of raw) {
      const t = transposeChordSymbol(c, transpose - capo);
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
    return out;
  }, [parsed, transpose, capo]);

  const lines = useMemo(
    () =>
      buildSongbookLines(
        lyrics,
        (parsed?.chords || []).map((c) => c.text),
        transpose,
        capo
      ),
    [lyrics, parsed, transpose, capo]
  );

  return (
    <div className="col-span-12 hardware-panel rounded-lg p-3 flex flex-col gap-3 overflow-hidden">
      <div className="flex items-center justify-between gap-3 flex-wrap border-b border-[#1E2635] pb-2">
        <div>
          <span className="hardware-label text-[#2EE6A6]">SONGBOOK · {title}</span>
          <span className="ml-3 font-mono-num text-[10px] text-[#8A96AA]">
            Key: {parsed?.headers.key || "C"} · Tempo: {Math.round(parsed?.headers.bpm || 120)} BPM · Meter:{" "}
            {parsed?.headers.meter || "4/4"}
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono-num text-[10px]">
          <div className="flex items-center gap-1">
            <span className="text-[#7D889B]">TRANSPOSE</span>
            <button
              onClick={() => setTranspose((t) => Math.max(-12, t - 1))}
              className="px-2 py-0.5 rounded bg-[#141923] border border-[#242C3A] text-white"
            >
              -1
            </button>
            <span className="w-8 text-center text-[#F59E0B]">
              {transpose > 0 ? `+${transpose}` : transpose}
            </span>
            <button
              onClick={() => setTranspose((t) => Math.min(12, t + 1))}
              className="px-2 py-0.5 rounded bg-[#141923] border border-[#242C3A] text-white"
            >
              +1
            </button>
          </div>

          <label className="flex items-center gap-1.5">
            <span className="text-[#7D889B]">CAPO</span>
            <select
              value={capo}
              onChange={(e) => setCapo(Number(e.target.value))}
              className="bg-[#0B0E14] border border-[#242C3A] rounded px-2 py-0.5 text-[#A78BFA]"
            >
              {[0, 1, 2, 3, 4, 5, 6, 7].map((c) => (
                <option key={c} value={c}>
                  {c === 0 ? "None" : `Fret ${c}`}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Guitar Chord Shapes */}
      {uniqueChords.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 shrink-0">
          {uniqueChords.map((c) => (
            <ChordSvg key={c} shape={getGuitarChordShape(c)} />
          ))}
        </div>
      )}

      {/* Lyric + Chord Sheet */}
      <div className="flex-1 overflow-y-auto recessed-screen rounded p-4 space-y-2.5 font-mono-num text-xs">
        {lines.length === 0 ? (
          <div className="text-[#6E788A]">
            Write lyrics in the Composer Deck and add chord symbols in ABC (`"Cmaj7"C2`) to populate the Songbook chord sheet.
          </div>
        ) : (
          lines.map((ln, idx) =>
            ln.section ? (
              <div key={idx} className="text-[#F59E0B] font-bold pt-2 tracking-wider uppercase text-[11px]">
                [{ln.section}]
              </div>
            ) : (
              <div key={idx} className="space-y-0.5">
                {ln.chords.length > 0 && (
                  <div className="text-[#A78BFA] font-bold text-[11px]">
                    {ln.chords.join("   ·   ")}
                  </div>
                )}
                <div className="text-[#E6EDF3]">{ln.lyric}</div>
              </div>
            )
          )
        )}
      </div>
    </div>
  );
};
