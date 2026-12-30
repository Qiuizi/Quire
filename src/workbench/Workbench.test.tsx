// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import ErrorBoundary from "../app/ErrorBoundary";
import Workbench from "./Workbench";
import {
  createNativeExportTask,
  removeNativeExportTask,
  resetNativeExportTasks,
  updateNativeExportTask,
} from "../stores/nativePdfTaskStore";

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = window.matchMedia || ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
  resetNativeExportTasks();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  act(() => resetNativeExportTasks());
  consoleError.mockRestore();
  cleanup();
});

function renderedText() {
  return consoleError.mock.calls.map((args: unknown[]) => args.map(String).join(" ")).join("\n");
}

describe("Workbench with PdfNativeExportToast", () => {
  it("mounts the full workbench without throwing or triggering maximum update depth", async () => {
    const { container } = render(
      <ErrorBoundary>
        <Workbench />
      </ErrorBoundary>,
    );
    await act(async () => { await Promise.resolve(); });

    expect(container.querySelector(".app-crash")).toBeNull();
    expect(screen.queryByText("界面遇到问题")).toBeNull();
    expect(container.querySelector(".wb")).not.toBeNull();
    expect(renderedText()).not.toMatch(/Maximum update depth/i);
    expect(renderedText()).not.toMatch(/getSnapshot should be cached/i);
  });

  it("updates the native export toast when tasks are added, updated and removed", async () => {
    const { container } = render(
      <ErrorBoundary>
        <Workbench />
      </ErrorBoundary>,
    );
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector(".pdf-export-toast")).toBeNull();

    let idA = "";
    act(() => {
      idA = createNativeExportTask("报告.pdf");
      createNativeExportTask("笔记.md");
    });
    expect(screen.getByText(/正在导出 报告\.pdf/)).toBeTruthy();
    expect(screen.getByText(/正在导出 笔记\.md/)).toBeTruthy();

    act(() => {
      updateNativeExportTask(idA, { percent: 100, status: "done", targetPath: "C:\\tmp\\报告.pdf", pageCount: 3 });
    });
    expect(screen.getByText("已导出 报告.pdf · 3 页")).toBeTruthy();

    const closeButtons = withinToastButtons();
    expect(closeButtons.length).toBeGreaterThanOrEqual(1);
    act(() => {
      removeNativeExportTask(idA);
    });
    expect(screen.queryByText("已导出 报告.pdf · 3 页")).toBeNull();
    expect(screen.getByText(/正在导出 笔记\.md/)).toBeTruthy();

    expect(container.querySelector(".app-crash")).toBeNull();
    expect(renderedText()).not.toMatch(/Maximum update depth/i);
    expect(renderedText()).not.toMatch(/getSnapshot should be cached/i);
  });
});

function withinToastButtons(): HTMLButtonElement[] {
  const toast = document.querySelector(".pdf-export-toast");
  if (!toast) return [];
  return Array.from(toast.querySelectorAll("button")).filter((b) => b.textContent === "关闭") as HTMLButtonElement[];
}