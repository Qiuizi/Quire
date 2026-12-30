import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCurrentAdapter } from "../AdapterContext";
import { resolveImageSrc } from "../../services/assetProtocol";
import { ipcV040 } from "../../services/ipcV040";
import { isTauri } from "../../services/env";
import { openPath } from "../../stores/workspaceStore";
import { getFocusedTabId } from "../../stores/splitStore";
import { clampZoom, fitZoom, formatLabel, formatZoom, imageErrorText, nextRotation, type ImageInfo, type ImageSiblings } from "../../services/contractV040";
import { imageToolbarKey, publishImageToolbarState, type ImageToolbarState } from "../../workbench/toolbars/imageToolbarState";
import CanvasErrorView from "../../workbench/CanvasErrorView";
import { toAppError } from "../../services/errors";
import type { AppErrorPayload } from "../../services/contract";

export default function ImageViewer() {
  const adapter = useCurrentAdapter();
  const { docId, rev, tabId, path } = adapter.handle;
  const key = imageToolbarKey(path);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [info, setInfo] = useState<ImageInfo | null>(null);
  const [siblings, setSiblings] = useState<ImageSiblings | null>(null);
  const [error, setError] = useState<AppErrorPayload | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);
  const [rotation, setRotation] = useState<0 | 1 | 2 | 3>(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [playing, setPlaying] = useState(true);
  const [original, setOriginal] = useState(false);
  const [stripOpen, setStripOpen] = useState(true);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null); setInfo(null); setRotation(0); setPan({ x: 0, y: 0 }); setFit(true); setPlaying(true); setOriginal(false);
    if (!isTauri) {
      setInfo({ format: "png", width: 1200, height: 800, rawWidth: 1200, rawHeight: 800, exifOrientation: 1, animated: false, frameCount: 1, hasAlpha: true, sizeBytes: 0, needsDownsample: false, displayUrl: "", originalUrl: "", screenUrl: null, rawUrl: null, thumbUrl: "", svg: null, warnings: [] });
      return;
    }
    void ipcV040.imageInfo(docId, rev).then((i) => {
      if (!alive) return;
      setInfo(i);
      const w = i.width, h = i.height;
      window.setTimeout(() => { if (alive) setZoom(fitZoom(w, h, box.w, box.h)); }, 0);
      return ipcV040.imageListSiblings(docId, rev, "natural");
    }).then((s) => { if (alive && s) setSiblings(s); }).catch((e) => { if (alive) { const err = toAppError(e); setError({ ...err, message: imageErrorText(err.code) }); } });
    return () => { alive = false; };
  }, [docId, rev]);

  useEffect(() => {
    if (!isTauri || !siblings || siblings.warnings.length > 0) return;
    let alive = true;
    const created: string[] = [];
    const targets = siblings.items.filter((it) => it.path !== path);
    void (async () => {
      for (const it of targets) {
        if (!alive) break;
        try {
          const bytes = await ipcV040.imageSiblingThumb(it.path);
          if (!alive) break;
          const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
          created.push(url);
          setThumbs((prev) => ({ ...prev, [it.path]: url }));
        } catch { /* keep filename fallback when a thumbnail cannot be produced */ }
      }
    })();
    return () => { alive = false; created.forEach((u) => URL.revokeObjectURL(u)); };
  }, [siblings, path, docId, rev]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const computeFit = useCallback(() => {
    if (!info) return 1;
    const rotated = rotation % 2 === 1;
    const iw = rotated ? info.height : info.width;
    const ih = rotated ? info.width : info.height;
    const maxH = Math.max(100, box.h - (stripOpen ? 96 : 24));
    const z = fitZoom(iw, ih, Math.max(100, box.w - 24), maxH);
    setFit(true); setPan({ x: 0, y: 0 }); setZoom(z);
  }, [info, rotation, box.w, box.h, stripOpen]);

  useEffect(() => { if (fit && info) computeFit(); }, [fit, info, rotation, box.w, box.h, stripOpen, computeFit]);

  const changeZoom = (z: number, px = 0, py = 0) => {
    const next = clampZoom(z);
    setZoom((old) => {
      const ratio = next / old;
      setPan((p) => ({ x: px - (px - p.x) * ratio, y: py - (py - p.y) * ratio }));
      return next;
    });
    setFit(false);
  };

  const switchSibling = async (index: number) => {
    if (!siblings || index < 0 || index >= siblings.items.length || siblings.warnings.length > 0) return;
    const item = siblings.items[index];
    if (!isTauri) return;
    try {
      await ipcV040.imageOpenSibling(item.path, tabId);
      await openPath(item.path, { tabId });
    } catch (e) {
      const err = toAppError(e);
      if (err.code === "INVALID_ARGUMENT" && (err.details as { reason?: string } | undefined)?.reason === "pathNotAllowed") {
        const fresh = await ipcV040.imageListSiblings(docId, rev, "natural").catch(() => null);
        if (fresh) setSiblings(fresh);
      }
    }
  };

  const currentIndex = siblings?.currentIndex ?? 0;
  const canPrev = Boolean(siblings && siblings.warnings.length === 0 && currentIndex > 0);
  const canNext = Boolean(siblings && siblings.warnings.length === 0 && currentIndex < siblings.items.length - 1);

  const toolbarState: ImageToolbarState = useMemo(() => ({
    format: info ? formatLabel(info.format) : "", width: info?.width ?? 0, height: info?.height ?? 0,
    zoom, rotation, canPrev, canNext, index: currentIndex, total: siblings?.items.length ?? 0,
    animated: Boolean(info?.animated), playing, fitActive: fit,
  }), [info, zoom, rotation, canPrev, canNext, currentIndex, siblings, playing, fit]);
  useEffect(() => { publishImageToolbarState(key, toolbarState); }, [key, toolbarState]);

  useEffect(() => {
    const onCmd = (ev: Event) => {
      const d = (ev as CustomEvent<{ key: string; cmd: string; arg?: unknown }>).detail;
      if (!d || d.key !== key) return;
      if (getFocusedTabId() !== tabId) return;
      if (d.cmd === "fit") computeFit();
      else if (d.cmd === "100") { setFit(false); setPan({ x: 0, y: 0 }); setZoom(1); }
      else if (d.cmd === "zoom") changeZoom(Number(d.arg));
      else if (d.cmd === "rot-l") setRotation((r) => nextRotation(r, -1));
      else if (d.cmd === "rot-r") setRotation((r) => nextRotation(r, 1));
      else if (d.cmd === "prev") void switchSibling(currentIndex - 1);
      else if (d.cmd === "next") void switchSibling(currentIndex + 1);
      else if (d.cmd === "gif") setPlaying((v) => !v);
      else if (d.cmd === "strip-toggle") setStripOpen((v) => !v);
      else if (d.cmd === "original") { setFit(false); setPan({ x: 0, y: 0 }); setZoom(1); setOriginal(true); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (getFocusedTabId() !== tabId) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "0") { e.preventDefault(); computeFit(); }
        else if (e.key === "1") { e.preventDefault(); setFit(false); setPan({ x: 0, y: 0 }); setZoom(1); }
        return;
      }
      if (e.key === "ArrowLeft") { e.preventDefault(); void switchSibling(currentIndex - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); void switchSibling(currentIndex + 1); }
      else if (e.key === "+" || e.key === "=") { e.preventDefault(); changeZoom(zoom * 1.25); }
      else if (e.key === "-") { e.preventDefault(); changeZoom(zoom / 1.25); }
    };
    window.addEventListener("quire:image-command", onCmd);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("quire:image-command", onCmd); window.removeEventListener("keydown", onKey); };
  }, [key, tabId, zoom, currentIndex, siblings, box.w, box.h, rotation, stripOpen, info, fit]);

  useEffect(() => {
    const el = boxRef.current;
    if (!info || !el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      changeZoom(zoom * (e.deltaY < 0 ? 1.1 : 0.9), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [info, zoom]);

  if (error) return <CanvasErrorView error={error} actions={{ retry: () => window.location.reload(), home: () => undefined, relocate: () => undefined, openTabs: () => undefined, reveal: () => undefined }} />;
  if (!info) return <div className="image-loading" role="status">正在分析图片…</div>;

  const rotated = rotation % 2 === 1;
  const srcRoute = info.format === "svg" && info.svg ? info.svg.rasterUrl
    : info.needsDownsample && !original ? (info.screenUrl ?? info.displayUrl)
    : info.animated && playing ? (info.rawUrl ?? info.displayUrl)
    : info.animated && !playing ? `/image/${docId}/${rev}/frame/0`
    : info.displayUrl;
  // Backend image URLs (displayUrl / screenUrl / thumbUrl) are already absolute quire-asset URLs;
  // only relative routes may be prefixed. This fixes the double-prefix 400 regression.
  const src = isTauri && srcRoute ? resolveImageSrc(srcRoute) : "";
  const currentThumb = isTauri && info.thumbUrl ? resolveImageSrc(info.thumbUrl) : "";
  const deg = rotation * 90;
  const w = Math.max(1, (rotated ? info.height : info.width) * zoom);
  const h = Math.max(1, (rotated ? info.width : info.height) * zoom);

  return (
    <div className="image-viewer" style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--image-canvas-bg, #EDF2FA)" }}>
      {info.needsDownsample && !original ? (
        <div className="image-downsample-pill" style={{ position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)", zIndex: 4 }}>
          <span>原图 {info.width} × {info.height}，已按屏幕尺寸降采样显示</span>
          <button type="button" onClick={() => setOriginal(true)}>查看原始尺寸</button>
        </div>
      ) : null}
      <div ref={boxRef} className={`image-canvas${info.hasAlpha ? " has-alpha" : ""}`} style={{ flex: 1, minHeight: 0, position: "relative", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center" }}
        onPointerDown={(e) => { dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (!dragRef.current) return; const d = dragRef.current; setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y }); }}
        onPointerUp={() => { dragRef.current = null; }}
        onDoubleClick={() => { if (fit) { setFit(false); setPan({ x: 0, y: 0 }); setZoom(1); } else computeFit(); }}
      >
        {src ? <img className="image-content" alt={path.split(/[\\/]/).pop() ?? "image"} src={src} draggable={false}
          style={{ width: w, height: h, transform: `translate(${pan.x}px, ${pan.y}px) rotate(${deg}deg)`, transition: dragRef.current ? "none" : "transform 120ms ease", userSelect: "none", maxWidth: "none", maxHeight: "none" }} /> : <div className="image-preview-placeholder">预览不可用</div>}
        <button type="button" className="image-nav image-prev" aria-label="上一张" disabled={!canPrev} onClick={(e) => { e.stopPropagation(); void switchSibling(currentIndex - 1); }}>‹</button>
        <button type="button" className="image-nav image-next" aria-label="下一张" disabled={!canNext} onClick={(e) => { e.stopPropagation(); void switchSibling(currentIndex + 1); }}>›</button>
      </div>
      <div className="image-strip-wrap" style={{ display: "flex", alignItems: "center", gap: 4, padding: "4px 8px", minHeight: 34 }}>
        <button type="button" className="image-strip-toggle" aria-label={stripOpen ? "收起胶片栏" : "展开胶片栏"} title={stripOpen ? "收起胶片栏" : "展开胶片栏"} onClick={() => setStripOpen((v) => !v)}>{stripOpen ? "▾" : "▴"}</button>
        {stripOpen && siblings && siblings.items.length > 0 ? (
          <div className="image-strip" style={{ display: "flex", overflowX: "auto", gap: 6, flex: 1 }}>
            {siblings.items.map((it, i) => {
              const thumb = i === currentIndex ? currentThumb : thumbs[it.path];
              return (
                <button key={it.path} type="button" className={`image-strip-item${i === currentIndex ? " is-current" : ""}`} title={it.name} aria-label={it.name} disabled={siblings.warnings.length > 0} onClick={() => void switchSibling(i)}>
                  {thumb ? <img className="image-strip-thumb" src={thumb} alt={it.name} draggable={false} /> : <span className="image-strip-name">{it.name}</span>}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

