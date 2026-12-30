import { useEffect, useState } from "react";
import type { AdapterRuntime } from "../../viewers/adapter";
import { toggleLeft, useLayout } from "../../stores/layoutStore";
import { ToolbarBtn } from "./ToolbarBits";
import { IconSidebar } from "../../components/icons";
import { formatZoom } from "../../services/contractV040";
import { imageToolbarKey, sendImageCommand, type ImageToolbarState } from "./imageToolbarState";
import { ipcV040 } from "../../services/ipcV040";
import { toast } from "../../stores/notificationStore";

const EMPTY: ImageToolbarState = { format: "", width: 0, height: 0, zoom: 1, rotation: 0, canPrev: false, canNext: false, index: 0, total: 0, animated: false, playing: true, fitActive: true };

export default function ImageToolbar({ tabId, adapter }: { tabId: string; adapter: AdapterRuntime }) {
  const layout = useLayout();
  const key = imageToolbarKey(adapter.handle.path);
  const [st, setSt] = useState<ImageToolbarState>(EMPTY);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    const onState = (ev: Event) => {
      const d = (ev as CustomEvent<ImageToolbarState & { key?: string }>).detail;
      if (d?.key === key) setSt(d);
    };
    window.addEventListener("quire:image-state", onState);
    return () => window.removeEventListener("quire:image-state", onState);
  }, [key]);
  const cmd = (c: string, arg?: unknown) => sendImageCommand(key, c, arg);
  const name = adapter.handle.path.split(/[\\/]/).pop() ?? "图片";
  const controls = 14 + (st.animated ? 1 : 0);
  return (
    <div className="image-toolbar" data-tab={tabId} data-control-count={controls} style={{ display: "contents" }}>
      <ToolbarBtn title={layout.leftOpen ? "收起左侧抽屉" : "展开左侧抽屉"} onClick={toggleLeft}><IconSidebar size={15} /></ToolbarBtn>
      <span className="wb-tb-title">{name}</span>
      <span className="image-toolbar-meta">{st.format}{st.width ? ` · ${st.width} × ${st.height}` : ""}</span>
      <ToolbarBtn title="适应窗口 (Ctrl+0)" active={st.fitActive} onClick={() => cmd("fit")}>适应窗口</ToolbarBtn>
      <ToolbarBtn title="原始大小 (Ctrl+1)" onClick={() => cmd("100")}>100%</ToolbarBtn>
      <ToolbarBtn title="缩小 −" onClick={() => cmd("zoom", Math.max(0.05, st.zoom / 1.25))}>−</ToolbarBtn>
      <input className="image-zoom-slider" aria-label="缩放" type="range" min={5} max={800} step={5} value={Math.round(st.zoom * 100)} onChange={(e) => cmd("zoom", Number(e.target.value) / 100)} style={{ width: 86 }} />
      <span className="image-zoom-pct">{formatZoom(st.zoom)}</span>
      <ToolbarBtn title="向左旋转 90° (只改视图)" onClick={() => cmd("rot-l")}>↺</ToolbarBtn>
      <ToolbarBtn title="向右旋转 90° (只改视图)" onClick={() => cmd("rot-r")}>↻</ToolbarBtn>
      {st.animated ? <ToolbarBtn title={st.playing ? "暂停 GIF（停在当前帧，前端无法读取精确帧，暂停时显示首帧）" : "播放 GIF"} onClick={() => cmd("gif")}>{st.playing ? "暂停" : "播放"}</ToolbarBtn> : null}
      <ToolbarBtn title="上一张 (←)" disabled={!st.canPrev} onClick={() => cmd("prev")}>‹</ToolbarBtn>
      <span className="image-index">{st.total ? `${st.index + 1} / ${st.total}` : "—"}</span>
      <ToolbarBtn title="下一张 (→)" disabled={!st.canNext} onClick={() => cmd("next")}>›</ToolbarBtn>
      <div style={{ position: "relative", display: "inline-flex" }}>
        <ToolbarBtn title="更多" onClick={() => setMoreOpen((v) => !v)}>更多</ToolbarBtn>
        {moreOpen ? (
          <div className="wb-more-menu m3-more-menu" role="menu" aria-label="图片更多操作" style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 300 }}>
            <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); cmd("original"); }}>查看原始尺寸</button>
            <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void ipcV040.revealInFolder(adapter.handle.path).catch(() => toast("无法打开文件夹")); }}>在文件夹中显示</button>
          </div>
        ) : null}
      </div>
      <ToolbarBtn title="Aa" onClick={() => cmd("strip-toggle")}>Aa</ToolbarBtn>
    </div>
  );
}
