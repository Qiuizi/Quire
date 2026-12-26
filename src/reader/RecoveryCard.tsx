import { useEffect, useRef } from "react";
import { kindMeta, formatSize } from "../platform";
import { IconAlert, IconOpenFile, IconRefresh, IconArrowLeft } from "../components/icons";

export interface FailedSibling {
  name: string;
  path: string;
  message: string;
}

export interface FailureInfo {
  path: string;
  name: string;
  kind?: string;
  message: string;
  detail?: string;
  at: number;
  /** 同一批打开里其余没能打开的文件（全部列出，不只给数量）。 */
  others?: FailedSibling[];
}

type Props = {
  failure: FailureInfo;
  canGoBack: boolean;
  canRetry: boolean;
  busy: boolean;
  onRetry: () => void;
  onPickAnother: () => void;
  onBack: () => void;
};

/** Q06 错误恢复卡：说明原因，提供重试 / 另选 / 返回，诊断信息默认折叠。 */
export default function RecoveryCard({
  failure,
  canGoBack,
  canRetry,
  busy,
  onRetry,
  onPickAnother,
  onBack,
}: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [failure.path, failure.at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  const kindLabel = failure.kind ? kindMeta(failure.kind).cn : "无法识别类型";
  const timeText = new Date(failure.at).toLocaleString("zh-CN", { hour12: false });

  return (
    <div className="recovery-view" data-testid="recovery-card" role="alert" aria-live="assertive">
      <div className="recovery-card">
        <div className="recovery-icon" aria-hidden="true">
          <IconAlert size={26} />
        </div>
        <h1 className="recovery-title" tabIndex={-1} ref={headingRef}>
          「{failure.name}」打不开
        </h1>
        <p className="recovery-reason">{failure.message}</p>
        {failure.others && failure.others.length > 0 ? (
          <div className="recovery-others" role="group" aria-label="同一批未能打开的文件">
            <p className="recovery-extra">同一批里还有 {failure.others.length} 个文件也没能打开：</p>
            <ul>
              {failure.others.map((o) => (
                <li key={`${o.path}-${o.name}`}>
                  <span className="ro-name">{o.name}</span>
                  <span className="ro-msg">{o.message}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="recovery-actions">
          {canRetry ? (
            <button className="btn btn-primary" type="button" onClick={onRetry} disabled={busy}>
              <IconRefresh size={15} />
              {busy ? "正在重试…" : "重试"}
            </button>
          ) : null}
          <button className="btn" type="button" onClick={onPickAnother} disabled={busy}>
            <IconOpenFile size={15} />
            另选文件
          </button>
          <button className="btn btn-quiet" type="button" onClick={onBack} disabled={busy}>
            <IconArrowLeft size={15} />
            {canGoBack ? "返回上一个文档" : "返回首页"}
          </button>
        </div>

        <p className="recovery-note">
          Quire 只读打开文件，不会修改或删除原件。如果文件还在原位置，可以重试；也可以先确认文件是否被移动、改名或损坏。
        </p>

        <details className="recovery-diag">
          <summary>诊断信息</summary>
          <dl>
            <dt>路径</dt>
            <dd>{failure.path || "（未知）"}</dd>
            <dt>识别类型</dt>
            <dd>{kindLabel}</dd>
            <dt>时间</dt>
            <dd>{timeText}</dd>
            <dt>错误详情</dt>
            <dd className="diag-raw">{failure.detail || failure.message}</dd>
          </dl>
        </details>
      </div>
    </div>
  );
}