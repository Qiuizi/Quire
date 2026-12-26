import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ASSOCIABLE,
  type ExtensionStatus,
  api,
  isTauri,
  kindMeta,
  onDemoStatusChange,
  demoAdopt,
} from "../platform";
import TypeBadge from "../components/TypeBadge";
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconWin,
} from "../components/icons";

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
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2400);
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
    void refresh();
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
        toast(`登记失败：${e}`);
      }
      if (alive) await refresh();
    })();
    const id = window.setInterval(() => {
      if (alive) void refresh();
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

  const adopted = useMemo(
    () => enabled.filter((e) => statusByExt[e]?.isQuire),
    [enabled, statusByExt],
  );
  const doneCount = adopted.length;
  const allDone = enabled.length > 0 && doneCount === enabled.length;

  useEffect(() => {
    if (allDone) setWaiting(false);
  }, [allDone]);

  const toggle = (ext: string) => {
    if (selected[ext] && enabled.length === 1) {
      toast("至少保留一种类型");
      return;
    }
    setSelected((prev) => ({ ...prev, [ext]: !prev[ext] }));
  };

  const openSettings = async () => {
    if (!isTauri) {
      demoAdopt([...enabled]);
      toast(`已接管 ${enabled.length} 种类型`);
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

  const demoAdoptAll = () => {
    if (isTauri || allDone) return;
    demoAdopt([...enabled]);
    toast(`已接管 ${enabled.length} 种类型`);
  };

  return (
    <div className="ob">
      <div className="ob-glow a" aria-hidden="true" />
      <div className="ob-glow b" aria-hidden="true" />

      <div className="ob-card">
        <div className="ob-top">
          <div className="ob-progress" aria-label={`第 ${step} 步，共 4 步`}>
            {[1, 2, 3, 4].map((n) => (
              <span
                key={n}
                className={`ob-seg ${step === n ? "on" : step > n ? "done" : ""}`}
              />
            ))}
            <span className="ob-count">{step} / 4</span>
          </div>
          {step < 4 ? (
            <button className="ob-skip" type="button" onClick={onSkip}>
              跳过
            </button>
          ) : (
            <span />
          )}
        </div>

        <div className="ob-stage">
          {/* ---------------- 01 欢迎 ---------------- */}
          <section className={`ob-step ${step === 1 ? "active" : ""}`}>
            <div className="ob-split">
              <div className="ob-copy">
                <span className="ob-kicker">QUIRE</span>
                <h1>
                  把散落的纸页，
                  <br />
                  收成一册。
                </h1>
                <p className="ob-sub">
                  一个窗口，读完 PDF、Word、PPT、Excel 与 Markdown。
                </p>
                <div className="ob-cta">
                  <button
                    className="btn btn-accent"
                    type="button"
                    onClick={() => setStep(2)}
                  >
                    开始设置
                    <IconArrowRight size={15} />
                  </button>
                  <button className="btn btn-quiet" type="button" onClick={onSkip}>
                    先逛逛
                  </button>
                </div>
              </div>

              <div className="ob-art" aria-hidden="true">
                <div className="art-win">
                  <div className="art-bar">
                    <span className="art-dot" />
                    <span className="art-dot" />
                    <span className="art-dot" />
                    <span className="art-pill" />
                    <span className="art-tab">
                      <i />
                      读书摘记.md
                    </span>
                  </div>
                  <div className="art-body">
                    <div className="art-side">
                      <span className="art-ico on" />
                      <span className="art-ico" />
                      <span className="art-ico" />
                      <div className="art-side-list">
                        <i style={{ width: "82%" }} />
                        <i style={{ width: "60%" }} />
                        <i style={{ width: "74%" }} />
                        <i style={{ width: "50%" }} />
                        <i style={{ width: "68%" }} />
                      </div>
                    </div>
                    <div className="art-main">
                      <div className="art-page">
                        <div className="art-h" />
                        <div className="art-l w92" />
                        <div className="art-l w78" />
                        <div className="art-l w86" />
                        <div className="art-quote" />
                        <div className="art-l w88" />
                        <div className="art-l w64" />
                      </div>
                    </div>
                  </div>
                </div>
                <div className="art-badge">
                  <span className="art-badge-ico">Q</span>
                  <span>
                    <b>Quire</b>
                    <i>只读 · 离线</i>
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* ---------------- 02 文件类型 ---------------- */}
          <section className={`ob-step ${step === 2 ? "active" : ""}`}>
            <div className="ob-head">
              <h2>交给 Quire 打开</h2>
              <p>点选类型，也会显示它们现在的默认应用</p>
            </div>

            <div className="tt-grid" role="group" aria-label="选择要接管的文件类型">
              {ASSOCIABLE.map((ext) => {
                const meta = kindMeta(ext);
                const on = !!selected[ext];
                const st = statusByExt[ext];
                return (
                  <button
                    key={ext}
                    type="button"
                    className={`tt ${on ? "on" : ""}`}
                    role="switch"
                    aria-checked={on}
                    onClick={() => toggle(ext)}
                  >
                    <TypeBadge kind={ext} size={40} />
                    <span className="tt-info">
                      <span className="tt-name">{meta.cn}</span>
                      <span className="tt-now">{st ? st.current : "…"}</span>
                    </span>
                    <span className="tt-tick" aria-hidden="true">
                      <IconCheck size={12} />
                    </span>
                  </button>
                );
              })}
            </div>

            <Foot>
              <span className="ob-hint">
                已选 <b>{enabled.length}</b> 项
              </span>
              <div className="ob-nav">
                <button className="btn btn-quiet" type="button" onClick={() => setStep(1)}>
                  <IconArrowLeft size={15} />
                  返回
                </button>
                <button
                  className="btn btn-accent"
                  type="button"
                  disabled={enabled.length === 0}
                  onClick={() => setStep(3)}
                >
                  继续
                  <IconArrowRight size={15} />
                </button>
              </div>
            </Foot>
          </section>

          {/* ---------------- 03 设为默认 ---------------- */}
          <section className={`ob-step ${step === 3 ? "active" : ""}`}>
            <div className="ob-head center">
              <h2>设为默认打开方式</h2>
              <p>Windows 需要你亲手点一次确认</p>
            </div>

            <div className="win-mock" aria-label="Windows 默认应用页面示意">
              <div className="wm-bar">
                <span className="wm-dots">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="wm-crumb">设置 › 应用 › 默认应用</span>
              </div>
              <div className="wm-app">
                <span className="wm-logo">Q</span>
                <span className="wm-title">
                  <b>Quire</b>
                  <i>文档查看器</i>
                </span>
                <button
                  className="wm-btn"
                  type="button"
                  disabled={isTauri || allDone}
                  title={isTauri ? "示意图：请点下方「打开 Windows 设置」" : "点一下模拟设为默认"}
                  onClick={demoAdoptAll}
                >
                  {allDone ? "已设为默认" : "设为默认值"}
                </button>
              </div>
              <div className="wm-list">
                {enabled.map((ext) => {
                  const meta = kindMeta(ext);
                  const done = !!statusByExt[ext]?.isQuire;
                  return (
                    <div key={ext} className={`wm-row ${done ? "done" : ""}`}>
                      <TypeBadge kind={ext} size={26} />
                      <span className="wm-ext">.{ext}</span>
                      <span className="wm-name">{meta.cn}</span>
                      <span className="wm-state">
                        {done ? (
                          <>
                            <IconCheck size={12} />
                            已默认
                          </>
                        ) : (
                          <span className="wm-dot" />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="ob-defaults-cta">
              <button className="btn btn-accent" type="button" onClick={() => void openSettings()}>
                <IconWin size={13} />
                打开 Windows 设置
              </button>
              <span
                className={`status-pill ${allDone ? "ok" : waiting ? "waiting" : ""}`}
                role="status"
              >
                {allDone ? (
                  <>
                    <IconCheck size={13} />
                    已接管 {doneCount} 项
                  </>
                ) : waiting ? (
                  <>
                    <span className="spinner sm" />
                    在设置里点「设为默认值」…
                  </>
                ) : (
                  "尚未设置"
                )}
              </span>
            </div>

            <Foot>
              <span className="ob-hint">
                {isTauri ? "" : "浏览器预览：点上方蓝色「设为默认值」即可模拟"}
              </span>
              <div className="ob-nav">
                <button className="btn btn-quiet" type="button" onClick={() => setStep(4)}>
                  稍后再说
                </button>
                <button
                  className="btn btn-accent"
                  type="button"
                  disabled={!allDone}
                  onClick={() => setStep(4)}
                >
                  继续
                  <IconArrowRight size={15} />
                </button>
              </div>
            </Foot>
          </section>

          {/* ---------------- 04 完成 ---------------- */}
          <section className={`ob-step ${step === 4 ? "active" : ""}`}>
            <div className="ob-done">
              <div className={`done-ring ${adopted.length > 0 || !allDone ? "ok" : ""}`}>
                <IconCheck size={30} />
              </div>
              <h2>{adopted.length > 0 ? "一切就绪" : "准备就绪"}</h2>
              <p>
                {adopted.length > 0
                  ? "双击这些文件，现在就会用 Quire 打开"
                  : "随时可以在 Windows 设置里把它们交给 Quire"}
              </p>

              {adopted.length > 0 ? (
                <div className="done-chips">
                  {adopted.map((ext) => (
                    <span key={ext} className="done-chip">
                      <TypeBadge kind={ext} size={22} />
                      {kindMeta(ext).cn}
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="done-actions">
                <button
                  className="btn btn-accent big"
                  type="button"
                  onClick={() => onFinish([...enabled])}
                >
                  完成
                </button>
                <button className="btn btn-quiet" type="button" onClick={() => setStep(1)}>
                  重新看一遍
                </button>
              </div>
              <span className="ob-hint">把文件拖进窗口也可以 · 只读打开，不改原文件</span>
            </div>
          </section>
        </div>
      </div>

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}

function Foot({ children }: { children: ReactNode }) {
  return <div className="ob-foot">{children}</div>;
}