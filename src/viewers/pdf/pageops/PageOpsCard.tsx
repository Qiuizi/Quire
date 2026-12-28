import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { AdapterRuntime } from "../../../viewers/adapter";
import PageOpsThumb from "./PageOpsThumb";
import type { PageEntry } from "./pageOpsModel";

/** One page card in the page-management grid: shared thumbnail + selection/drop feedback. */
export default function PageOpsCard({
  adapter,
  entry,
  idx,
  selected,
  focused,
  dropBefore,
  dropAfter,
  frameW,
  frameH,
  frameHMax,
  generation,
  dpr,
  invert,
  onPointerDown,
  onClick,
}: {
  adapter: AdapterRuntime;
  entry: PageEntry;
  idx: number;
  selected: boolean;
  focused: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  frameW: number;
  frameH: number;
  frameHMax: number;
  generation: number;
  dpr: number;
  invert: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      data-index={idx}
      role="option"
      aria-selected={selected}
      className={`pageops-card${selected ? " is-selected" : ""}${focused ? " is-focused" : ""}${dropBefore ? " is-drop-before" : ""}${dropAfter ? " is-drop-after" : ""}`}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <div className="pageops-card-frame" style={{ height: frameHMax }}>
        <PageOpsThumb
          adapter={adapter}
          entry={entry}
          frameW={frameW}
          frameH={frameH}
          generation={generation}
          dpr={dpr}
          invert={invert}
        />
      </div>
      <span className="pageops-page-no">{idx + 1}</span>
    </div>
  );
}