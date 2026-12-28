// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import ErrorBoundary from "../../app/ErrorBoundary";
import CommandPalette from "./CommandPalette";
import { closePalette, openPalette } from "../../stores/commandPaletteStore";

beforeEach(() => {
  // jsdom does not implement scrollIntoView (used by the palette active-row effect).
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  act(() => closePalette());
  cleanup();
});

describe("CommandPalette", () => {
  it("mounts via Ctrl+K / library search and accepts Chinese queries without crashing", () => {
    const { container } = render(
      <ErrorBoundary>
        <CommandPalette onOpenSettings={() => undefined} />
      </ErrorBoundary>,
    );

    // Closed -> open transition must not violate the Rules of Hooks.
    act(() => openPalette());
    expect(container.querySelector(".app-crash")).toBeNull();
    expect(screen.getByRole("dialog", { name: "命令面板" })).toBeTruthy();

    const input = container.querySelector(".wb-cmd-input") as HTMLInputElement;
    expect(input).not.toBeNull();

    for (const keyword of ["预算", "漫步"]) {
      fireEvent.change(input, { target: { value: keyword } });
      expect(input.value).toBe(keyword);
      expect(container.querySelector(".app-crash")).toBeNull();
      expect(screen.queryByText("界面遇到问题")).toBeNull();
      expect(screen.getByRole("dialog", { name: "命令面板" })).toBeTruthy();
    }

    expect(screen.getByText("没有匹配的文档、全文命中或命令")).toBeTruthy();
  });
});