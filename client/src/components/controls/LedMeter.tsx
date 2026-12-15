import React from "react";

interface LedMeterProps {
  peakL: number; // 0..1
  peakR: number; // 0..1
  segments?: number;
  orientation?: "horizontal" | "vertical";
}

export const LedMeter: React.FC<LedMeterProps> = ({
  peakL,
  peakR,
  segments = 22,
  orientation = "horizontal",
}) => {
  const toLevel = (lin: number) => {
    if (lin <= 0.0005) return 0;
    const db = 20 * Math.log10(lin); // -66..0
    return Math.max(0, Math.min(1, (db + 54) / 54));
  };

  const lvlL = toLevel(peakL);
  const lvlR = toLevel(peakR);

  const renderBar = (lvl: number, label: string) => {
    const litCount = Math.round(lvl * segments);
    return (
      <div
        className={
          orientation === "horizontal"
            ? "flex items-center gap-1"
            : "flex flex-col-reverse items-center gap-0.5"
        }
      >
        <span className="font-mono-num text-[9px] text-[#6E788A] w-2.5 text-center">{label}</span>
        <div
          className={
            orientation === "horizontal"
              ? "flex items-center gap-[2px]"
              : "flex flex-col-reverse gap-[2px]"
          }
        >
          {Array.from({ length: segments }).map((_, i) => {
            const frac = (i + 1) / segments;
            const active = i < litCount;
            let color = "#2EE6A6";
            if (frac > 0.88) color = "#F45D48";
            else if (frac > 0.72) color = "#F59E0B";
            return (
              <span
                key={i}
                className={
                  orientation === "horizontal"
                    ? "w-[5px] h-[9px] rounded-[1px]"
                    : "w-[8px] h-[4px] rounded-[1px]"
                }
                style={{
                  backgroundColor: active ? color : "#1A202B",
                  boxShadow: active ? `0 0 4px ${color}66` : "none",
                }}
              />
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className={orientation === "horizontal" ? "flex flex-col gap-[3px]" : "flex gap-1.5"}>
      {renderBar(lvlL, "L")}
      {renderBar(lvlR, "R")}
    </div>
  );
};
