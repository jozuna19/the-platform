import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { closeSheet, toastMessage } from "../data/app";
import { useAtom } from "./atom";
import { attachSwipe, dialogCount, openDialog } from "./dialog";
import { Icon } from "./icons";
import { stepperValue } from "./input";

export function Card({ title, right, children, brackets, class: cls = "", accent }: {
  title?: ComponentChildren; right?: ComponentChildren; children?: ComponentChildren; brackets?: boolean; class?: string; accent?: "ember" | "cyan" | "emerald";
}) {
  return (
    <section class={"card reveal " + (brackets ? "brackets " : "") + cls} data-accent={accent}>
      {(title || right) && (
        <header class="card-head">
          <h2 class="eyebrow">{title}</h2>
          <div class="card-right">{right}</div>
        </header>
      )}
      {children}
    </section>
  );
}

export function Sheet({ title, sub, children, full, actions, onClose = closeSheet }: {
  title: string; sub?: string; children: ComponentChildren; full?: boolean; actions?: ComponentChildren; onClose?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const id = useId();
  useEffect(() => {
    document.documentElement.classList.add("locked");
    const release = openDialog(ref.current!, () => close.current());
    const unswipe = attachSwipe(head.current!, ref.current!, () => close.current());
    return () => {
      unswipe();
      release();
      if (!dialogCount()) document.documentElement.classList.remove("locked");
    };
  }, []);
  return (
    <div class={"scrim" + (full ? " full" : "")} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={"sheet" + (full ? " sheet-full" : "")} role="dialog" aria-modal="true" aria-labelledby={id + "-t"} aria-describedby={sub ? id + "-s" : undefined}
        tabIndex={-1} ref={ref}>
        <header class="sheet-head" ref={head}>
          <span class="sheet-grab" aria-hidden="true" />
          <div>
            <h3 id={id + "-t"}>{title}</h3>
            {sub && <small class="muted" id={id + "-s"}>{sub}</small>}
          </div>
          <div class="row gap">
            {actions}
            <button class="iconbtn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
          </div>
        </header>
        <div class="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/* the message at the top of the screen, with a button when it can be taken back */
export function Toast() {
  const message = useAtom(toastMessage), action = message?.action;
  return (
    <div class="toast" role="status" data-on={message ? true : undefined} data-action={action ? true : undefined}>
      <span>{message?.text}</span>
      {action && <button type="button" onClick={() => { toastMessage.set(null); action.run(); }}>{action.label}</button>}
    </div>
  );
}

/* Number field with − and + buttons. Every keystroke reaches onChange (onInput), so tapping LOG SET
 * right after typing saves what was typed: iOS Safari doesn't blur the field, or fire change, on that tap. */
export function Stepper({ label, value, step, min = 0, unit, onChange }: {
  label: string; value: number; step: number; min?: number; unit?: string; onChange: (v: number) => void;
}) {
  const clamp = (v: number) => Math.max(min, Math.round(v * 100) / 100);
  const [text, setText] = useState<string | null>(null); // what is typed, while it differs from value
  useEffect(() => { if (text !== null && stepperValue(text, min) !== value) setText(null); }, [value]);
  const bump = (v: number) => { setText(null); onChange(clamp(v)); };
  return (
    <div class="stepper">
      <button type="button" aria-label={"Less " + label} onClick={() => bump(value - step)}><Icon name="minus" size={16} /></button>
      <label>
        <input type="number" inputMode="decimal" aria-label={label} value={text ?? value}
          onInput={(e) => {
            const raw = (e.target as HTMLInputElement).value;
            setText(raw);
            const v = stepperValue(raw, min);
            if (v !== null) onChange(v);
          }}
          onBlur={() => setText(null)}
          onFocus={(e) => (e.target as HTMLInputElement).select()} />
        <span>{unit || label}</span>
      </label>
      <button type="button" aria-label={"More " + label} onClick={() => bump(value + step)}><Icon name="plus" size={16} /></button>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div class="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button type="button" key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

export const Bar = ({ p, tone }: { p: number; tone?: string }) => (
  <div class="bar" data-tone={tone}><span style={{ transform: `scaleX(${Math.max(0, Math.min(1, p || 0))})` }} /></div>
);

export const Stat = ({ v, l, tone }: { v: ComponentChildren; l: ComponentChildren; tone?: string }) => (
  <div class="stat" data-tone={tone}><b class="mono">{v}</b><span>{l}</span></div>
);

export const Empty = ({ children }: { children: ComponentChildren }) => <p class="empty">{children}</p>;
export const Skeleton = ({ h = 16, w = "100%" }: { h?: number; w?: string }) => <div class="skel" style={{ height: h + "px", width: w }} />;

export function LineChart({ xs, ys, color, fmt, invert, unitTicks }: {
  xs: number[]; ys: number[]; color: string; fmt: (v: number) => string | number; invert?: boolean; unitTicks?: boolean;
}) {
  const W = 320, H = 110, pl = 36, pr = 6, pt = 8, pb = 18;
  if (!ys || ys.length < 3) return null;
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (hi - lo < 1e-6) hi = lo + 1;
  const xmax = xs[xs.length - 1] || 1;
  const X = (i: number) => pl + (W - pl - pr) * (xs[i] / xmax);
  const Y = (v: number) => { let q = (v - lo) / (hi - lo); if (invert) q = 1 - q; return pt + (H - pt - pb) * (1 - q); };
  const path = ys.map((v, i) => (i ? "L" : "M") + X(i).toFixed(1) + "," + Y(v).toFixed(1)).join(" ");
  const miles = unitTicks ? Array.from({ length: Math.max(0, Math.ceil(xmax) - 1) }, (_, i) => i + 1) : [];
  return (
    <svg class="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: "110px" }}>
      {[lo, (lo + hi) / 2, hi].map((v) => (
        <g key={v}>
          <text x={pl - 4} y={Y(v) + 3} text-anchor="end">{fmt(v)}</text>
          <line x1={pl} x2={W - pr} y1={Y(v)} y2={Y(v)} />
        </g>
      ))}
      <path d={`${path} L${X(ys.length - 1)},${H - pb} L${pl},${H - pb} Z`} fill={color} opacity="0.12" />
      <path d={path} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" />
      {miles.map((m) => <text key={m} x={pl + (W - pl - pr) * (m / xmax)} y={H - 5} text-anchor="middle">{m}</text>)}
    </svg>
  );
}
