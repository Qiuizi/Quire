import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ASSOCIABLE,
  type ExtensionStatus,
  api,
  isTauri,
  kindMeta,
  onDemoStatusChange,
  demoAdopt,
} from "../platform";

const STEP_META = [
  { n: 1, t: "欢迎", d: "认识 Quire" },
  { n: 2, t: "文件类型", d: "哪些交给 Quire 打开" },
  { n: 3, t: "设为默认", d: "去 Windows 设置点一下" },
  { n: 4, t: "完成", d: "拖一份文件试试" },
];

const DEFAULT_ON = new Set(["pdf", "docx", "pptx", "md"]);

type Props = {
  onFinish: (exts: string[]) => void;
  onSkip: () => void;
};

function loadSelected(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem("quire.types.v1");
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      const out: Record<string, boolean> = {};
      ASSOCIABLE.forEach((e) => (out[e] = arr.includes(e)));
      if (Object.values(out).some(Boolean)) return out;
    }
  } catch {
    /* ignore */
  }
  const out: Record<string, boolean> = {};
  ASSOCIABLE.forEach((e) => (out[e] = DEFAULT_ON.has(e)));
  return out;
}

export default function Onboarding({ onFinish, onSkip }: Props) {
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useState<Record<string, boolean>>(loadSelected);
  const [statuses, setStatuses] = useState<ExtensionStatus[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const enabled = useMemo(
    () => ASSOCIABLE.filter((e) => selected[e]),
    [selected],
  );
  const enabledKey = enabled.join(",");

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await api.defaultsStatus([...ASSOCIABLE]);
      setStatuses(list);
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    refresh();
    return onDemoStatusChange(refresh);
  }, [refresh]);

  useEffect(() => {
    localStorage.setItem("quire.types.v1", JSON.stringify(enabled));
  }, [enabled]);

  // 进入第 3 步：登记能力清单，并轮询系统里的默认应用状态
  useEffect(() => {
    if (step !== 3) return;
    let alive = true;
    (async () => {
      try {
        await api.registerAssociations(enabled);
      } catch (e) {
        toast(`登记文件类型失败：${e}`);
      }
      if (alive) await refresh();
    })();
    const id = window.setInterval(() => {
      if (alive) refresh();
    }, 1500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, enabledKey, refresh, toast]);

  const statusByExt = useMemo(() => {
    const m: Record<string, ExtensionStatus> = {};
    statuses.forEach((s) => (m[s.ext] = s));
    return m;
  }, [statuses]);

  const doneCount = enabled.filter((e) => statusByExt[e]?.isQuire).length;
  const allDone = enabled.length > 0 && doneCount === enabled.length;

  useEffect(() => {
    if (allDone) setWaiting(false);
  }, [allDone]);

  const toggle = (ext: string) => {
    if (selected[ext] && enabled.length === 1) {
      toast("至少保留一个文件类型");
      return;
    }
    setSelected((prev) => ({ ...prev, [ext]: !prev[ext] }));
  };

  const openSettings = async () => {
    if (!isTauri) {
      setSheetOpen(true);
      return;
    }
    try {
      setWaiting(true);
      await api.openDefaultAppsSettings();
    } catch (e) {
      setWaiting(false);
      toast(`打不开 Windows 设置：${e}`);
    }
  };

  const setOne = async (ext: string) => {
    if (!isTauri) {
      demoAdopt([ext]);
      toast(`已将 .${ext} 设为 Quire`);
      return;
    }
    await openSettings();
  };

  const demoApply = (exts: string[]) => {
    demoAdopt(exts);
    setSheetOpen(false);
    toast(`已接管 ${exts.length} 个文件类型`);
  };

  const panelClass = (n: number) => `panel ${step === n ? "active" : ""}`;

  return (
    <div className="onboard">
      <aside className="rail">
        <div className="wordmark">
          Quire<i>.</i>
        </div>
        <div className="tagline">把散落的纸页，收成一册。</div>

        <nav className="steps" aria-label="设置步骤">
          {STEP_META.map((s) => {
            const active = step === s.n;
            const done = s.n === 4 ? false : step > s.n;
            return (
              <button
                key={s.n}
                type="button"
                className={`step ${active ? "active" : ""} ${done && !active ? "done" : ""}`}
                onClick={() => setStep(s.n)}
              >
                <span className="num">{done && !active ? "✓" : s.n}</span>
                <span>
                  <span className="t">{s.t}</span>
                  <span className="d">{s.d}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="rail-foot">
          <div>
            <b>只读查看</b> · 不改动你的任何文件
          </div>
          <div>
            Quire 0.1.0 · 首次设置{isTauri ? "" : " · 浏览器预览"}
          </div>
        </div>
      </aside>

      <section className="stage">
        {/* ============ 01 欢迎 ============ */}
        <div className={panelClass(1)}>
          <div className="hero">
            <div>
              <div className="eyebrow">Welcome · 01 / 04</div>
              <h1>
                把散落的纸页，
                <br />
                收成一册。
              </h1>
              <p className="lede">
                Quire 是 Windows 上的文档查看器：
                <b>PDF、Word、PPT、Excel、Markdown</b>……
                一个窗口，安静地读完。不需要登录，不联网，也不会改动你的文件。
              </p>
              <div className="chips" aria-hidden="true">
                <span className="chip">
                  <i style={{ background: "#C2543B" }} />
                  <b>PDF</b>文档
                </span>
                <span className="chip">
                  <i style={{ background: "#2F5D8C" }} />
                  <b>DOCX</b>Word
                </span>
                <span className="chip">
                  <i style={{ background: "#C8622D" }} />
                  <b>PPTX</b>演示
                </span>
                <span className="chip">
                  <i style={{ background: "#3E7C5B" }} />
                  <b>XLSX</b>表格
                </span>
                <span className="chip">
                  <i style={{ background: "#4A4657" }} />
                  <b>MD</b>笔记
                </span>
                <span className="chip">
                  <i style={{ background: "#6B6253" }} />
                  <b>TXT</b>文本
                </span>
              </div>
              <div className="actions">
                <button className="btn btn-primary" type="button" onClick={() => setStep(2)}>
                  开始设置
                  <ArrowIcon />
                </button>
                <button className="btn btn-ghost" type="button" onClick={onSkip}>
                  先随便逛逛
                </button>
              </div>
              <div className="fineprint">
                <InfoIcon />
                约 1 分钟 · 以后可在右上角「引导」里重新打开 · 点击左侧步骤可直达任意一屏
              </div>
            </div>

            <div className="folio" aria-hidden="true">
              <div className="sheet s1">
                <div className="s-meta">
                  <span>MD · 笔记</span>
                  <span>No. 07</span>
                </div>
                <div className="s-title">读书摘记</div>
                <div className="s-sub">READING NOTES</div>
                <div className="ln w1" />
                <div className="ln w2" />
                <div className="ln w3" />
                <div className="ln w4" />
                <div className="ln w2" />
                <div className="ln w5" />
              </div>
              <div className="sheet s2">
                <div className="s-meta">
                  <span>DOCX · 12 页</span>
                  <span>2026</span>
                </div>
                <div className="s-title">课程报告</div>
                <div className="s-sub">COURSE REPORT</div>
                <div className="ln w1" />
                <div className="ln w4" />
                <div className="ln w2" />
                <div className="ln w3" />
                <div className="ln w1" />
                <div className="ln w5" />
                <div className="ln w2" />
              </div>
              <div className="sheet s3">
                <div className="s-meta">
                  <span>PDF · 82 页</span>
                  <span>Vol. 03</span>
                </div>
                <div className="s-title">旷野来信</div>
                <div className="s-sub">LETTERS FROM AFAR</div>
                <div className="ln w1" />
                <div className="ln w2" />
                <div className="ln w4" />
                <div className="ln w3" />
                <div className="s-quote">
                  “把散落的纸页，
                  <br />
                  收成一册。”
                </div>
                <div className="ln w2" />
                <div className="ln w5" />
                <div className="s-page">— 12 —</div>
              </div>
              <div className="folio-tag">
                <span className="folio-dot" />
                <span>
                  <b>Quire 已就绪</b> · 6 种格式
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* ============ 02 文件类型 ============ */}
        <div className={panelClass(2)}>
          <div className="eyebrow">Step 02 / 04</div>
          <h2>哪些文件交给 Quire 打开？</h2>
          <p className="lede">
            点选你想接管的类型。每一项都标出了它<b>现在的默认应用</b>
            ——设置完之后，双击这些文件就会用 Quire 打开。
          </p>

          <div className="type-grid" role="group" aria-label="选择要接管的文件类型">
            {ASSOCIABLE.map((ext) => {
              const meta = kindMeta(ext);
              const on = !!selected[ext];
              const st = statusByExt[ext];
              return (
                <button
                  key={ext}
                  type="button"
                  className={`type-card ${on ? "on" : ""}`}
                  role="switch"
                  aria-checked={on}
                  onClick={() => toggle(ext)}
                >
                  <span className="type-icon" style={{ background: meta.color }}>
                    {meta.label}
                  </span>
                  <span className="type-info">
                    <span className="type-name">
                      {meta.cn}
                      <small>.{ext}</small>
                    </span>
                    <span className="type-now">
                      当前默认 · <b>{st ? st.current : "读取中…"}</b>
                    </span>
                  </span>
                  <span className="switch" aria-hidden="true" />
                </button>
              );
            })}
          </div>

          <div className="panel-foot">
            <div className="count-note">
              已选 <b>{enabled.length}</b> / {ASSOCIABLE.length} 种格式
              {enabled.length === 0 ? " · 至少选 1 项" : ""}
            </div>
            <div className="foot-actions">
              <button className="btn btn-ghost" type="button" onClick={() => setStep(1)}>
                上一步
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={enabled.length === 0}
                onClick={() => setStep(3)}
              >
                下一步：设为默认
                <ArrowIcon />
              </button>
            </div>
          </div>
        </div>

        {/* ============ 03 设为默认 ============ */}
        <div className={panelClass(3)}>
          <div className="eyebrow">Step 03 / 04</div>
          <h2>
            最后一步，需要你<em>亲手点一下</em>。
          </h2>
          <p className="lede">
            Windows 不允许任何应用替用户改默认应用。所以我们在系统「默认应用」里为你开好了门，你只需点一下「设为默认」。
          </p>

          <div className="setup-grid">
            <div className="mock-settings" aria-label="默认应用页面示意">
              <div className="ms-title">
                <WinLogo />
                <span>设置 — 应用 › 默认应用 › Quire（页面示意）</span>
              </div>
              <div className="ms-head">
                <div className="ms-app-icon">Q</div>
                <div>
                  <div className="ms-app-name">Quire</div>
                  <div className="ms-app-sub">
                    文档查看器 · 已选 {enabled.length} 个文件类型
                  </div>
                </div>
              </div>
              <div className="ms-list">
                {enabled.map((ext) => {
                  const meta = kindMeta(ext);
                  const done = !!statusByExt[ext]?.isQuire;
                  return (
                    <div key={ext} className={`ms-row ${done ? "done" : "pending"}`}>
                      <span className="ext" style={{ background: meta.color }}>
                        {meta.label}
                      </span>
                      <span>
                        <div className="nm">
                          .{ext}　{meta.cn}
                        </div>
                        <div className="sb">Quire 文档查看器</div>
                      </span>
                      <button
                        className="pill"
                        type="button"
                        disabled={done}
                        onClick={() => setOne(ext)}
                      >
                        {done ? "✓ 已默认" : "设为默认"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="guide">
              <div className="guide-steps">
                <div className="g-step">
                  <span className="g-num">1</span>
                  <div className="g-text">
                    点下面的 <b>打开 Windows 设置</b>，会拉起系统设置里 Quire 的专属页面：
                    <br />
                    <span className="mono">ms-settings:defaultapps?registeredAppUser=Quire</span>
                  </div>
                </div>
                <div className="g-step">
                  <span className="g-num">2</span>
                  <div className="g-text">
                    在系统页面里点一下 <b>设为默认值</b>。这一步只能由你本人确认——这是 Windows 的安全设计。
                  </div>
                </div>
                <div className="g-step">
                  <span className="g-num">3</span>
                  <div className="g-text">
                    回到 Quire，左边每一行会<b>自动打勾</b>。想单独改某一个类型，就点那一行的「设为默认」。
                  </div>
                </div>
              </div>

              <div className="guide-actions">
                <button className="btn btn-primary" type="button" onClick={openSettings}>
                  <WinLogo />
                  打开 Windows 设置
                </button>
                <div className={`detect ${waiting && !allDone ? "waiting" : ""} ${allDone ? "ok" : ""}`}>
                  {waiting && !allDone ? <span className="spinner" /> : null}
                  <span>
                    {allDone
                      ? `已检测到 ${doneCount} / ${enabled.length} 项已设为默认`
                      : doneCount === 0
                        ? "尚未设置为默认"
                        : `已设置 ${doneCount} / ${enabled.length} 项，还差 ${enabled.length - doneCount} 项`}
                  </span>
                </div>
              </div>

              <div className="guide-note">
                {isTauri
                  ? "设置完成后回到 Quire，这里会自动检测：后台每 1.5 秒查询一次 UserChoice\\ProgId，一旦变成 Quire.Document 就打勾。"
                  : "浏览器预览模式下，点击会弹出一个模拟的 Windows 11 设置窗口；桌面端会直接拉起你电脑上的 Windows 设置。"}
              </div>
            </div>
          </div>

          <div className="panel-foot">
            <div className="count-note">
              {allDone ? (
                <>
                  已接管 <b>{enabled.length}</b> 个文件类型
                </>
              ) : (
                <>
                  已设置 <b>{doneCount}</b> / {enabled.length} 项
                </>
              )}
            </div>
            <div className="foot-actions">
              <button className="btn btn-text" type="button" onClick={() => setStep(4)}>
                稍后再说，在设置里改
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={!allDone}
                onClick={() => setStep(4)}
              >
                下一步：完成
                <ArrowIcon />
              </button>
            </div>
          </div>
        </div>

        {/* ============ 04 完成 ============ */}
        <div className={panelClass(4)}>
          <div className="eyebrow">Step 04 / 04</div>
          <h2>都准备好了。</h2>
          <p className="lede">
            以后双击这些文件，就是 Quire。把一个文件拖进窗口试试——或者直接点「完成」。
          </p>

          <div className="ready-grid">
            <div className="card">
              <div className="card-k">Quire 已接管</div>
              <div className="adopted">
                {enabled.filter((e) => statusByExt[e]?.isQuire).length === 0 ? (
                  <div className="adopted-none">
                    还没有接管任何类型。可以回到上一步，或在 Windows 设置 › 应用 › 默认应用 › Quire 里随时设置。
                  </div>
                ) : (
                  enabled
                    .filter((e) => statusByExt[e]?.isQuire)
                    .map((ext) => {
                      const meta = kindMeta(ext);
                      return (
                        <span key={ext} className="adopted-chip">
                          <i>✓</i>.{ext} · {meta.cn}
                        </span>
                      );
                    })
                )}
              </div>
              <div className="card-note">
                想改回来？Windows 设置 › 应用 › 默认应用 › Quire，随时可以调整；也可以在首页点「引导」重开这份向导。
              </div>
            </div>

            <div className="dropzone">
              <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
                <rect
                  x="7"
                  y="3"
                  width="20"
                  height="26"
                  rx="3"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  opacity=".55"
                />
                <path
                  d="M17 21V11M12.5 15.5L17 11l4.5 4.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <div className="dz-t">把文件拖进窗口试试</div>
              <div className="dz-s">
                或者点右上角「完成」后，用「打开文件」挑一份文档
              </div>
            </div>
          </div>

          <div className="panel-foot">
            <div className="count-note">只读打开 · 不会修改原文件</div>
            <div className="foot-actions">
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => {
                  setStep(1);
                }}
              >
                重新走一遍
              </button>
              <button className="btn btn-primary" type="button" onClick={() => onFinish([...enabled])}>
                完成
              </button>
            </div>
          </div>
        </div>
      </section>

      {sheetOpen ? (
        <DemoSettingsSheet
          exts={[...enabled]}
          onApply={() => demoApply([...enabled])}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 小组件                                                              */
/* ------------------------------------------------------------------ */

function ArrowIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M2 7h9M7.5 3.5L11 7l-3.5 3.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="5" stroke="currentColor" />
      <path d="M6 5.2V8.4M6 3.4v.2" stroke="currentColor" strokeLinecap="round" />
    </svg>
  );
}

function WinLogo() {
  return (
    <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true">
      <rect width="5.4" height="5.4" fill="currentColor" />
      <rect x="6.6" width="5.4" height="5.4" fill="currentColor" />
      <rect y="6.6" width="5.4" height="5.4" fill="currentColor" />
      <rect x="6.6" y="6.6" width="5.4" height="5.4" fill="currentColor" />
    </svg>
  );
}

/** 浏览器预览模式专用：模拟 Windows 11 的「默认应用 › Quire」页面。 */
function DemoSettingsSheet({
  exts,
  onApply,
  onClose,
}: {
  exts: string[];
  onApply: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className="win-sheet open"
      role="dialog"
      aria-modal="true"
      aria-label="模拟 Windows 设置 - Quire 默认应用页"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="win-dialog">
        <div className="wd-bar">
          <span className="wd-logo">
            <WinLogo />
          </span>
          <span>设置</span>
          <span className="grow" />
          <button className="wd-x" type="button" aria-label="关闭" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="wd-body">
          <div className="wd-nav" aria-hidden="true">
            <span>系统</span>
            <span>蓝牙和其他设备</span>
            <span>网络和 Internet</span>
            <span>个性化</span>
            <span className="on">应用</span>
            <span>账户</span>
            <span>时间和语言</span>
            <span>辅助功能</span>
          </div>
          <div className="wd-main">
            <div className="wd-crumb">设置 › 应用 › 默认应用 › Quire</div>
            <div className="wd-app">
              <div className="wd-app-icon">Q</div>
              <div>
                <div className="wd-app-name">Quire</div>
                <div className="wd-app-sub">文档查看器 · 已注册 {exts.length} 个文件类型</div>
              </div>
              <button className="wd-set" type="button" onClick={onApply}>
                设为默认值
              </button>
            </div>
            <div className="wd-hint">让 Quire 成为下列文件类型的默认应用：</div>
            <div className="wd-list">
              {exts.map((ext) => {
                const meta = kindMeta(ext);
                return (
                  <div key={ext} className="wd-row">
                    <span className="ext" style={{ background: meta.color }}>
                      {meta.label}
                    </span>
                    <span>
                      .{ext} — {meta.cn}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="wd-foot">
              （这是浏览器预览里的模拟窗口；桌面客户端会直接拉起你电脑上的 Windows 设置）
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}