import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ASSOCIABLE,
  ASSOCIABLE_GROUPS,
  CODE_ASSOCIABLE_EXTENSIONS,
  groupSelectionState,
  loadAssociableSelected,
  type ExtensionStatus,
  api,
  demoAdopt,
  errorMessage,
  isTauri,
  kindMeta,
  onDemoStatusChange,
  preview,
} from "../services/system";
import TypeBadge from "../components/TypeBadge";
import {
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconRefresh,
  IconWin,
} from "../components/icons";

const TOTAL_STEPS = 4;

type Props = {
  onFinish: (exts: string[]) => void;
  onSkip: () => void;
  /** 嵌入设置页：不挂全屏遮罩容器，卡片融入设置页，Esc 回调 onSkip，焦点不外泄。 */
  embedded?: boolean;
};

type QueryState =
  | { status: "idle" | "loading" | "ok" }
  | { status: "error"; error: string };

/** 单个扩展名的展示四态：已是 Quire 默认 / 已登记待设为默认 / 由其他应用打开 / 未设置默认应用。 */
type ExtDisplay = "quire" | "registered" | "other" | "unset";

function displayStateOf(st: ExtensionStatus | undefined): ExtDisplay {
  if (!st) return "unset";
  if (st.isQuire) return "quire";
  if (st.registered) return "registered";
  if (st.progId) return "other";
  return "unset";
}

const DISPLAY_LABEL: Record<ExtDisplay, string> = {
  quire: "已设为默认",
  registered: "已登记 · 待设为默认",
  other: "由其他应用打开",
  unset: "未设置默认应用",
};

function loadSelected(): Record<string, boolean> {
  return loadAssociableSelected();
}

function saveSelected(enabled: string[]): void {
  try {
    localStorage.setItem("quire.types.v1", JSON.stringify(enabled));
  } catch {
    /* ignore */
  }
}

/**
 * 首次设置 / 默认应用引导（Q07）。
 * - 只挂载当前步骤：隐藏步骤不在 DOM 里，也不会进入 Tab 顺序或可访问性树；
 * - 每次切步把焦点放到该步可见标题上（tabIndex=-1），Tab 顺序从正文开始；
 * - Esc 退出（跳过设置）；Enter 激活焦点所在按钮；
 * - 进入第 3 步不会自动登记，必须用户点「登记到 Windows」才调用注册命令；
 * - 浏览器预览模式全程标注「模拟」，不会触碰系统。
 */
export default function Onboarding({ onFinish, onSkip, embedded = false }: Props) {
  const [step, setStep] = useState(1);
  const [selected, setSelected] = useState<Record<string, boolean>>(loadSelected);
  const [codeOpen, setCodeOpen] = useState(false);
  const [statuses, setStatuses] = useState<ExtensionStatus[]>([]);
  const [query, setQuery] = useState<QueryState>({ status: "idle" });
  const [registeredKey, setRegisteredKey] = useState<string | null>(null);
  const [demoRegisteredKey, setDemoRegisteredKey] = useState<string | null>(null);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const enabled = useMemo(() => ASSOCIABLE.filter((e) => selected[e]), [selected]);
  const enabledKey = enabled.join(",");

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMsg(null), 2600);
  }, []);

  const refresh = useCallback(async () => {
    setQuery((prev) => (prev.status === "ok" ? prev : { status: "loading" }));
    try {
      const list = await api.defaultsStatus([...ASSOCIABLE]);
      setStatuses(list);
      setQuery({ status: "ok" });
    } catch (e) {
      setQuery({ status: "error", error: errorMessage(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
    return onDemoStatusChange(() => void refresh());
  }, [refresh]);

  useEffect(() => {
    saveSelected(enabled);
  }, [enabled]);

  // 切步：焦点到当前步骤的可见标题；离开第 3 步停止等待提示
  useEffect(() => {
    headingRef.current?.focus();
    if (step !== 3) setWaiting(false);
  }, [step]);

  // Esc 退出设置（跳过）；输入法组合期间不抢按键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onSkip();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSkip]);

  // 第 3 步：只读轮询系统默认应用状态（不会自动登记）
  useEffect(() => {
    if (step !== 3) return;
    void refresh();
    const id = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(id);
  }, [step, refresh]);

  const statusByExt = useMemo(() => {
    const m: Record<string, ExtensionStatus> = {};
    statuses.forEach((s) => (m[s.ext] = s));
    return m;
  }, [statuses]);
  const statusForKey = useCallback((key: string): ExtensionStatus | undefined => {
    if (statusByExt[key]) return statusByExt[key];
    const alias: Record<string, string[]> = {
      html: ["html", "htm"], csv: ["csv", "tsv"], md: ["md", "markdown"], code: CODE_ASSOCIABLE_EXTENSIONS,
    };
    const members = (alias[key] ?? [key]).map((e) => statusByExt[e]).filter(Boolean) as ExtensionStatus[];
    if (members.length === 0) return undefined;
    return {
      ext: key,
      registered: members.some((s) => s.registered),
      isQuire: members.every((s) => s.isQuire),
      progId: members.find((s) => s.progId)?.progId ?? "",
      current: members.find((s) => s.current)?.current ?? "",
    };
  }, [statusByExt]);

  const adopted = useMemo(
    () => enabled.filter((e) => statusForKey(e)?.isQuire),
    [enabled, statusForKey],
  );
  const doneCount = adopted.length;
  const allDone = enabled.length > 0 && doneCount === enabled.length;
  const partial = doneCount > 0 && doneCount < enabled.length;

  useEffect(() => {
    if (allDone) setWaiting(false);
  }, [allDone]);

  const systemRegisteredAll =
    enabled.length > 0 && enabled.every((e) => !!statusForKey(e)?.registered);
  const isRegisteredForCurrent =
    isTauri ? registeredKey === enabledKey || systemRegisteredAll : demoRegisteredKey === enabledKey;

  const toggle = (ext: string) => {
    if (selected[ext] && enabled.length === 1) {
      toast("至少保留一种类型；不想设置可以点「跳过设置」");
      return;
    }
    setRegisterError(null);
    setSelected((prev) => ({ ...prev, [ext]: !prev[ext] }));
  };

  const doRegister = async () => {
    if (enabled.length === 0 || registerBusy) return;
    setRegisterBusy(true);
    setRegisterError(null);
    try {
      await api.registerAssociations([...enabled]);
      if (isTauri) setRegisteredKey(enabledKey);
      else setDemoRegisteredKey(enabledKey);
      await refresh();
      toast(
        isTauri
          ? `已登记 ${enabled.length} 项类型到当前用户`
          : `已模拟登记 ${enabled.length} 项（仅预览，不会写注册表）`,
      );
    } catch (e) {
      setRegisterError(errorMessage(e));
    } finally {
      setRegisterBusy(false);
    }
  };

  const openSettings = async () => {
    if (!isTauri) return;
    if (!isRegisteredForCurrent) {
      toast("请先点第 1 步的「登记到 Windows」，再打开系统设置");
      return;
    }
    setWaiting(true);
    try {
      await api.openDefaultAppsSettings();
    } catch (e) {
      setWaiting(false);
      toast(`打不开 Windows 设置：${errorMessage(e)}`);
    }
  };

  const simulateAdopt = () => {
    if (isTauri) return;
    demoAdopt([...enabled]);
    toast(`已模拟设为默认 ${enabled.length} 项（仅预览）`);
  };

  const rerunQuery = () => {
    void refresh();
  };

  /* ---------------- 各步骤的正文（只挂载当前一步） ---------------- */

  let stepBody: React.ReactNode = null;

  if (step === 1) {
    stepBody = (
      <section className="ob-step">
        <span className="ob-kicker">首次设置 · 1 / {TOTAL_STEPS}</span>
        <h1 id="ob-title" ref={headingRef} tabIndex={-1} className="ob-h1">
          欢迎使用 Quire
        </h1>
        <p className="ob-lead">
          把散落的纸页，收成一册。一个窗口读完 PDF、Word、PPT、Excel、Markdown 和纯文本——只读、离线，不改原件。
        </p>
        <ul className="ob-points">
          <li>只读、离线打开，不会修改或上传你的文件</li>
          <li>多标签页工作区，切换时保留页码、缩放与目录状态</li>
          <li>可选：把常用类型交给 Quire 作为默认打开方式</li>
        </ul>
        <div className="ob-actions">
          <button className="btn btn-primary btn-lg" type="button" onClick={() => setStep(2)}>
            开始设置
            <IconArrowRight size={15} />
          </button>
          <button className="btn" type="button" onClick={onSkip}>
            先逛逛（跳过设置）
          </button>
        </div>
        <p className="ob-hint">
          只有点「开始设置」才会进入下一步；随时可以按 <kbd className="kbd">Esc</kbd> 退出。
        </p>
      </section>
    );
  } else if (step === 2) {
    stepBody = (
      <section className="ob-step">
        <span className="ob-kicker">文件类型 · 2 / {TOTAL_STEPS}</span>
        <h2 id="ob-title" ref={headingRef} tabIndex={-1} className="ob-h2">
          选择交给 Quire 打开的类型
        </h2>
        <p className="ob-lead">
          点选类型，下面会显示它们现在的默认应用。只是选择范围，不会立刻改动系统。
        </p>
        {preview ? <div className="preview-badge">浏览器预览 · 以下默认应用名是模拟数据</div> : null}
        {query.status === "error" ? (
          <div className="notice notice-warn" role="alert">
            <span>无法查询当前默认应用：{query.error}</span>
            <button className="btn btn-sm" type="button" onClick={rerunQuery}>
              <IconRefresh size={13} />
              重试查询
            </button>
          </div>
        ) : null}
        <div className="ob-groups" role="group" aria-label="选择要交给 Quire 打开的文件类型">
          {ASSOCIABLE_GROUPS.map((group) => {
            const gs = groupSelectionState(group, selected);
            const toggleGroup = () => {
              const nextOn = gs !== "checked";
              setSelected((prev) => {
                const out = { ...prev };
                group.items.forEach((it) => { out[it.key] = nextOn; });
                return out;
              });
            };
            return (
              <section key={group.id} className="ob-group" data-group={group.id}>
                <div className="ob-group-head">
                  <input
                    type="checkbox"
                    aria-label={`${group.label}：全选`}
                    aria-checked={gs === "indeterminate" ? "mixed" : gs === "checked"}
                    checked={gs === "checked"}
                    ref={(el) => { if (el) el.indeterminate = gs === "indeterminate"; }}
                    onChange={toggleGroup}
                  />
                  <span className="ob-group-title">{group.label}</span>
                  {group.expandable ? (
                    <button type="button" className="btn btn-sm ob-group-expand" aria-expanded={codeOpen} onClick={() => setCodeOpen((v) => !v)}>
                      {codeOpen ? "收起扩展名明细" : "展开扩展名明细"}
                    </button>
                  ) : null}
                </div>
                <div className="tt-grid">
                  {group.items.map((it) => {
                    const key = it.key;
                    const meta = kindMeta(it.ext ?? key);
                    const on = !!selected[key];
                    const st = statusForKey(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`tt ${on ? "on" : ""}`}
                        role="switch"
                        aria-checked={on}
                        data-state={displayStateOf(st)}
                        onClick={() => toggle(key)}
                      >
                        <TypeBadge kind={it.ext ?? key} size={34} />
                        <span className="tt-info">
                          <span className="tt-name">
                            {it.label}
                            <span className="tt-ext">{it.ext ? `.${it.ext}` : key === "html" ? ".html/.htm" : key === "csv" ? ".csv/.tsv" : ""}</span>
                          </span>
                          <span className="tt-now">
                            {st
                              ? `${preview ? "模拟当前：" : "当前："}${st.current} · ${DISPLAY_LABEL[displayStateOf(st)]}`
                              : query.status === "error"
                                ? "查询失败"
                                : "正在查询…"}
                          </span>
                        </span>
                        <span className="tt-tick" aria-hidden="true">
                          {on ? <IconCheck size={12} /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {group.id === "code" && codeOpen ? (
                  <div className="ob-code-exts" aria-label="代码扩展名明细">
                    {CODE_ASSOCIABLE_EXTENSIONS.map((e) => <span key={e} className="ob-code-ext">.{e}</span>)}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
        <div className="ob-actions">
          <button className="btn" type="button" onClick={() => setStep(1)}>
            <IconArrowLeft size={15} />
            返回
          </button>
          <button
            className="btn btn-primary"
            type="button"
            disabled={enabled.length === 0}
            onClick={() => setStep(3)}
          >
            继续
            <IconArrowRight size={15} />
          </button>
        </div>
      </section>
    );
  } else if (step === 3) {
    const overall: "error" | "done" | "partial" | "unset" =
      query.status === "error" ? "error" : allDone ? "done" : partial ? "partial" : "unset";
    stepBody = (
      <section className="ob-step ob-step-defaults">
        <span className="ob-kicker">默认打开方式 · 3 / {TOTAL_STEPS}</span>
        <h2 id="ob-title" ref={headingRef} tabIndex={-1} className="ob-h2">
          设为默认打开方式
        </h2>
        <p className="ob-lead">
          Windows 只允许你本人在系统设置里确认默认应用。Quire 不会偷偷修改默认程序，也不会覆盖其他程序的关联。
        </p>
        {preview ? (
          <div className="preview-badge">浏览器预览 · 模拟流程，不会登记或修改任何系统设置</div>
        ) : null}

        <div className="ob-register-box">
          <div className="ob-box-step">
            <span className="ob-box-no">1</span>
            <div className="ob-box-text">
              <b>登记 Quire 为可选打开方式</b>
              <span>
                {isTauri
                  ? "只写入当前用户的 HKCU（Software\\Quire 与 OpenWithProgids），不需要管理员权限。"
                  : "模拟登记：只在预览里记录状态，不会写注册表。"}
              </span>
            </div>
            <button
              className="btn"
              type="button"
              disabled={registerBusy || isRegisteredForCurrent}
              onClick={() => void doRegister()}
            >
              {isRegisteredForCurrent
                ? preview
                  ? "已模拟登记"
                  : "已登记"
                : registerBusy
                  ? "正在登记…"
                  : preview
                    ? "模拟登记（仅预览）"
                    : "登记到 Windows"}
            </button>
          </div>

          <div className="ob-box-step">
            <span className="ob-box-no">2</span>
            <div className="ob-box-text">
              <b>在系统设置里确认</b>
              <span>
                {isTauri
                  ? "打开「设置 › 应用 › 默认应用」中 Quire 的页面，在对应类型旁把开关打开。"
                  : "点右侧按钮模拟：把上面选中的类型都设为 Quire。"}
              </span>
            </div>
            {isTauri ? (
              <button
                className="btn btn-primary"
                type="button"
                disabled={!isRegisteredForCurrent || allDone}
                onClick={() => void openSettings()}
              >
                <IconWin size={13} />
                {allDone ? "已全部设为默认" : "打开 Windows 设置"}
              </button>
            ) : (
              <button
                className="btn btn-primary"
                type="button"
                disabled={!isRegisteredForCurrent || allDone}
                onClick={simulateAdopt}
              >
                模拟设为默认（仅预览）
              </button>
            )}
          </div>
        </div>

        {registerError ? (
          <div className="notice notice-warn" role="alert">
            <span>登记失败：{registerError}</span>
          </div>
        ) : null}

        {query.status === "error" ? (
          <div className="notice notice-warn" role="alert">
            <span>查询失败：无法读取默认应用状态（{query.error}）</span>
            <button className="btn btn-sm" type="button" onClick={rerunQuery}>
              <IconRefresh size={13} />
              重试查询
            </button>
          </div>
        ) : null}

        <ul className="status-list" aria-label="已选类型的默认应用状态">
          {enabled.map((ext) => {
            const st = statusForKey(ext);
            const state = displayStateOf(st);
            return (
              <li key={ext} className={`status-row state-${state}`}>
                <TypeBadge kind={ext} size={24} />
                <span className="status-name">
                  {kindMeta(ext).cn}
                  <i>.{ext}</i>
                </span>
                <span className="status-current">
                  {st
                    ? state === "quire"
                      ? "Quire"
                      : `${preview ? "模拟：" : ""}当前 ${st.current}`
                    : query.status === "error"
                      ? "查询失败"
                      : "……"}
                </span>
                <span className="status-chip">
                  {state === "quire" ? <IconCheck size={12} /> : <span className="status-dot" aria-hidden="true" />}
                  {DISPLAY_LABEL[state]}
                </span>
              </li>
            );
          })}
        </ul>

        <div className="ob-overall" role="status">
          {overall === "error" ? (
            <>
              <span className="pill pill-err">查询失败</span>
              <span>无法读取默认应用状态，请点「重试查询」。</span>
            </>
          ) : overall === "done" ? (
            <>
              <span className="pill pill-ok">
                <IconCheck size={12} />
                已完成
              </span>
              <span>{preview ? "模拟：" : ""}已接管 {doneCount} 项，全部设为 Quire 默认。</span>
            </>
          ) : overall === "partial" ? (
            <>
              <span className="pill pill-partial">部分成功</span>
              <span>
                已接管 {doneCount} / {enabled.length} 项，还有 {enabled.length - doneCount} 项保持原样。
                {waiting ? " 正在等你在设置里确认…" : ""}
              </span>
            </>
          ) : (
            <>
              <span className="pill">未设置</span>
              <span>
                {enabled.length === 0 ? "还没有选择类型。" : `0 / ${enabled.length} 项设为 Quire 默认。`}
                {waiting ? " 正在等你在设置里确认…" : ""}
              </span>
            </>
          )}
        </div>

        <div className="ob-actions">
          <button className="btn" type="button" onClick={() => setStep(2)}>
            <IconArrowLeft size={15} />
            返回
          </button>
          <button className="btn btn-quiet" type="button" onClick={() => setStep(4)}>
            稍后再说
          </button>
          <button className="btn btn-primary" type="button" disabled={!allDone} onClick={() => setStep(4)}>
            继续
            <IconArrowRight size={15} />
          </button>
        </div>
      </section>
    );
  } else {
    const ringOk = allDone;
    stepBody = (
      <section className="ob-step ob-done">
        <span className="ob-kicker">完成 · 4 / {TOTAL_STEPS}</span>
        <div className={`done-ring ${ringOk ? "ok" : ""}`} aria-hidden="true">
          <IconCheck size={28} />
        </div>
        <h2 id="ob-title" ref={headingRef} tabIndex={-1} className="ob-h2">
          {ringOk ? "一切就绪" : "准备就绪"}
        </h2>
        <p className="ob-lead">
          {query.status === "error"
            ? "暂时无法确认默认应用状态，可以稍后在「默认打开方式」里重新查看。"
            : ringOk
              ? `已把 ${enabled.length} 项交给 Quire${preview ? "（模拟）" : ""}：之后双击这些文件会默认用 Quire 打开。`
              : partial
                ? `已接管 ${doneCount} 项，还有 ${enabled.length - doneCount} 项保持原来的默认应用。`
                : "还没有把任何类型设为默认；随时可以在「设置 › 默认打开方式」里设置。"}
        </p>
        {adopted.length > 0 ? (
          <div className="done-chips">
            {adopted.map((ext) => (
              <span key={ext} className="done-chip">
                <TypeBadge kind={ext} size={20} />
                {kindMeta(ext).cn}
              </span>
            ))}
          </div>
        ) : null}
        <div className="ob-actions">
          <button className="btn btn-primary btn-lg" type="button" onClick={() => onFinish([...enabled])}>
            完成，开始使用
          </button>
          <button className="btn btn-quiet" type="button" onClick={() => setStep(3)}>
            返回上一步
          </button>
        </div>
        <p className="ob-hint">把文件拖进窗口也可以打开 · 只读打开，不改原文件</p>
      </section>
    );
  }

  return (
    <div className={embedded ? "ob ob-embedded" : "ob"}>
      <div
        className="ob-card"
        role="dialog"
        aria-modal={embedded ? false : true}
        aria-labelledby="ob-title"
      >
        <div className="ob-stage" key={`step-${step}`}>
          {stepBody}
        </div>

        <footer className="ob-footer">
          <div className="ob-progress" aria-label={`第 ${step} 步，共 ${TOTAL_STEPS} 步`}>
            {Array.from({ length: TOTAL_STEPS }, (_, i) => i + 1).map((n) => (
              <span
                key={n}
                className={`ob-seg ${step === n ? "on" : step > n ? "done" : ""}`}
                aria-hidden="true"
              />
            ))}
            <span className="ob-count">
              步骤 {step} / {TOTAL_STEPS}
            </span>
          </div>
          <span className="ob-keys" aria-hidden="true">
            <kbd className="kbd">Tab</kbd> 切换 · <kbd className="kbd">Enter</kbd> 确认 ·{" "}
            <kbd className="kbd">Esc</kbd> 退出
          </span>
          {step < TOTAL_STEPS ? (
            <button className="btn btn-quiet btn-sm" type="button" onClick={onSkip}>
              跳过设置
            </button>
          ) : (
            <span />
          )}
        </footer>
      </div>

      <div className={`toast ${toastMsg ? "show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}

