import React, { useRef, useState } from "react";
import { useMidiStore } from "../../stores/useMidiStore.ts";
import type { MidiTarget } from "../../stores/types.ts";

export type KnobAccent = "teal" | "amber" | "coral" | "violet";

const ACCENT_HEX: Record<KnobAccent, string> = {
  teal: "#2EE6A6",
  amber: "#F59E0B",
  coral: "#F45D48",
  violet: "#A78BFA",
};

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  accent?: KnobAccent;
  bipolar?: boolean;
  size?: number;
  formatValue?: (val: number) => string;
  midiTarget?: MidiTarget;
  onChange: (val: number) => void;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  if (Math.abs(endAngle - startAngle) < 0.01) return "";
  const s = Math.min(startAngle, endAngle);
  const e = Math.max(startAngle, endAngle);
  const start = polarToCartesian(cx, cy, r, e);
  const end = polarToCartesian(cx, cy, r, s);
  const largeArc = e - s <= 180 ? "0" : "1";
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  unit = "",
  accent = "teal",
  bipolar = false,
  size = 44,
  formatValue,
  midiTarget,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const startRef = useRef({ y: 0, val: value });

  const learnTarget = useMidiStore((s) => s.learnTarget);
  const setLearnTarget = useMidiStore((s) => s.setLearnTarget);
  const isLearningThis = Boolean(midiTarget && learnTarget === midiTarget);
  const learnActive = Boolean(learnTarget);

  const clamped = Math.max(min, Math.min(max, value));
  const norm = max === min ? 0 : (clamped - min) / (max - min);
  const startDeg = -135;
  const endDeg = 135;
  const currentDeg = startDeg + norm * (endDeg - startDeg);
  const color = ACCENT_HEX[accent];

  const snapValue = (raw: number) => {
    const c = Math.max(min, Math.min(max, raw));
    const snapped = Math.round((c - min) / step) * step + min;
    const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    return Number(Math.max(min, Math.min(max, snapped)).toFixed(decimals));
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (learnActive && midiTarget) {
      e.preventDefault();
      setLearnTarget(isLearningThis ? null : midiTarget);
      return;
    }
    e.preventDefault();
    setDragging(true);
    startRef.current = { y: e.clientY, val: clamped };

    const onMove = (ev: PointerEvent) => {
      const dy = startRef.current.y - ev.clientY;
      const sensitivity = ev.shiftKey ? 520 : 150;
      const delta = (dy / sensitivity) * (max - min);
      onChange(snapValue(startRef.current.val + delta));
    };

    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    const mult = e.shiftKey ? 1 : step < 1 ? 2 : 1;
    onChange(snapValue(clamped + dir * step * mult));
  };

  const handleDoubleClick = () => {
    if (defaultValue !== undefined) onChange(defaultValue);
  };

  const cx = 24;
  const cy = 24;
  const r = 19;
  const trackPath = describeArc(cx, cy, r, startDeg, endDeg);
  const arcOrigin = bipolar ? 0 : startDeg;
  const valuePath = describeArc(cx, cy, r, arcOrigin, currentDeg);
  const indicatorEnd = polarToCartesian(cx, cy, 12.5, currentDeg);
  const indicatorStart = polarToCartesian(cx, cy, 5, currentDeg);

  const displayText = formatValue
    ? formatValue(clamped)
    : `${step < 0.1 ? clamped.toFixed(2) : step < 1 ? clamped.toFixed(1) : Math.round(clamped)}${unit}`;

  return (
    <div
      className={`flex flex-col items-center select-none group ${
        isLearningThis ? "ring-1 ring-[#A78BFA] rounded-md bg-[#A78BFA]/10 px-1 py-0.5 animate-pulse" : ""
      }`}
      title={
        midiTarget
          ? `${label}: Drag vertically (Shift=fine), scroll wheel, double-click to reset. Click while MIDI LEARN is armed to bind knob.`
          : `${label}: Drag vertically (Shift=fine), scroll wheel, double-click to reset.`
      }
    >
      <div
        onPointerDown={handlePointerDown}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
        className={`relative cursor-ns-resize ${dragging ? "scale-105" : ""} transition-transform`}
        style={{ width: size, height: size }}
      >
        <svg viewBox="0 0 48 48" className="w-full h-full overflow-visible">
          <path
            d={trackPath}
            fill="none"
            stroke="#222938"
            strokeWidth="3"
            strokeLinecap="round"
          />
          {valuePath && (
            <path
              d={valuePath}
              fill="none"
              stroke={isLearningThis ? "#A78BFA" : color}
              strokeWidth="3"
              strokeLinecap="round"
              style={{
                filter: `drop-shadow(0 0 4px ${isLearningThis ? "#A78BFA88" : color + "77"})`,
              }}
            />
          )}
          <circle
            cx={cx}
            cy={cy}
            r="13.5"
            fill="#161C26"
            stroke={dragging ? color : "#2E3748"}
            strokeWidth="1.5"
          />
          <circle cx={cx} cy={cy} r="10.5" fill="#11161F" />
          <line
            x1={indicatorStart.x}
            y1={indicatorStart.y}
            x2={indicatorEnd.x}
            y2={indicatorEnd.y}
            stroke={isLearningThis ? "#A78BFA" : color}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </div>
      <span className="hardware-label text-[9px] mt-0.5 leading-tight text-center">{label}</span>
      <span
        className="font-mono-num text-[10px] font-medium leading-tight"
        style={{ color: isLearningThis ? "#A78BFA" : "#D3DCE8" }}
      >
        {isLearningThis ? "LEARN..." : displayText}
      </span>
    </div>
  );
};
