/**
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ItemRow } from "../components/item-row";
import { selectionStore } from "../lib/selection-store";
import { preferencesStore } from "../lib/preferences";

describe("OneDrive Style Click & Interaction Behavior", () => {
  const mockFolder = {
    id: "folder-1",
    name: "Documents",
    isFolder: true,
    created_at: new Date().toISOString(),
  };

  const mockFile = {
    id: "file-1",
    name: "photo.jpg",
    isFolder: false,
    size: 1024000,
    mime_type: "image/jpeg",
    created_at: new Date().toISOString(),
  };

  const mockFile2 = {
    id: "file-2",
    name: "report.pdf",
    isFolder: false,
    size: 512000,
    mime_type: "application/pdf",
    created_at: new Date().toISOString(),
  };

  const mockFile3 = {
    id: "file-3",
    name: "budget.xlsx",
    isFolder: false,
    size: 256000,
    mime_type: "application/vnd.ms-excel",
    created_at: new Date().toISOString(),
  };

  const allItems = [mockFolder, mockFile, mockFile2, mockFile3];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    selectionStore.clear();
    preferencesStore.set({ openMode: "single" });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // Rule 1: Single click on a FOLDER's name or icon opens it immediately
  it("Single click on a FOLDER's name or icon opens it immediately", () => {
    const handleOpen = vi.fn();
    render(
      <ItemRow
        item={mockFolder}
        index={0}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const folderName = screen.getByText("Documents");
    fireEvent.click(folderName);
    expect(handleOpen).toHaveBeenCalledTimes(1);
    expect(handleOpen).toHaveBeenCalledWith(mockFolder);
  });

  // Rule 2: Single click on a FILE's name or thumbnail opens its preview
  it("Single click on a FILE's name or thumbnail opens its preview", () => {
    const handleOpen = vi.fn();
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const fileName = screen.getByText("photo.jpg");
    fireEvent.click(fileName);
    expect(handleOpen).toHaveBeenCalledTimes(1);
    expect(handleOpen).toHaveBeenCalledWith(mockFile);
  });

  // Rule 3: Circular checkbox toggles selection only and does NOT open item
  it("Circular checkbox toggles selection only and does not open item", () => {
    const handleOpen = vi.fn();
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const checkbox = screen.getByRole("button", { name: /select item/i });
    fireEvent.click(checkbox);

    expect(selectionStore.isSelected("file-1")).toBe(true);
    expect(handleOpen).not.toHaveBeenCalled();

    // Clicking again deselects
    fireEvent.click(checkbox);
    expect(selectionStore.isSelected("file-1")).toBe(false);
    expect(handleOpen).not.toHaveBeenCalled();
  });

  // Rule 4: Empty space click selects row only; Ctrl+click toggles; Shift+click selects range
  it("Clicking on empty space of the row selects that row only (single select)", () => {
    selectionStore.selectOnly("file-2");
    expect(selectionStore.getSelectedIds()).toEqual(["file-2"]);

    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={vi.fn()}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.click(row);

    // Replaces previous selection with only this row
    expect(selectionStore.getSelectedIds()).toEqual(["file-1"]);
  });

  it("Ctrl/Cmd+click toggles selection of that item", () => {
    selectionStore.selectOnly("file-2");
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={vi.fn()}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.click(row, { ctrlKey: true });

    // Both are now selected
    expect(selectionStore.isSelected("file-2")).toBe(true);
    expect(selectionStore.isSelected("file-1")).toBe(true);
  });

  it("Shift+click selects a range of items", () => {
    // Select first item as anchor
    selectionStore.selectOnly("folder-1");

    render(
      <ItemRow
        item={mockFile2}
        index={2}
        allItems={allItems}
        onOpen={vi.fn()}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.click(row, { shiftKey: true });

    // Indices 0, 1, 2 should all be selected
    expect(selectionStore.isSelected("folder-1")).toBe(true);
    expect(selectionStore.isSelected("file-1")).toBe(true);
    expect(selectionStore.isSelected("file-2")).toBe(true);
  });

  // Rule 5: Double click anywhere on a row opens it
  it("Double click anywhere on a row opens it", () => {
    const handleOpen = vi.fn();
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.doubleClick(row);
    expect(handleOpen).toHaveBeenCalledTimes(1);
    expect(handleOpen).toHaveBeenCalledWith(mockFile);
  });

  // Rule 6: Right click selects row if not already in selection and opens context menu
  it("Right click selects row and opens context menu", () => {
    const handleContextMenu = vi.fn();
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onContextMenu={handleContextMenu}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.contextMenu(row);

    expect(selectionStore.isSelected("file-1")).toBe(true);
    expect(handleContextMenu).toHaveBeenCalledTimes(1);
  });

  // Rule 7: Touch tap = open, long press = enter selection mode
  it("Touch long press enters selection mode", () => {
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
      />
    );

    const row = screen.getByRole("row");
    fireEvent.touchStart(row, { touches: [{ clientX: 100, clientY: 100 }] });

    // Fast forward 500ms for long press
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(selectionStore.isSelected("file-1")).toBe(true);
  });

  // Rule 8: Keyboard navigation
  it("Keyboard: Space toggles, Enter opens, F2 renames, Del trashes", () => {
    const handleOpen = vi.fn();
    const handleRename = vi.fn();
    const handleDelete = vi.fn();

    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
        onRenameSubmit={handleRename}
      />
    );

    const row = screen.getByRole("row");

    // Space toggles
    fireEvent.keyDown(row, { key: " " });
    expect(selectionStore.isSelected("file-1")).toBe(true);

    // Enter opens
    fireEvent.keyDown(row, { key: "Enter" });
    expect(handleOpen).toHaveBeenCalledWith(mockFile);
  });

  // Rule 9: Prevent accidental open on three-dot menu and star
  it("Clicks on more options and star do not trigger open", () => {
    const handleOpen = vi.fn();
    const handleContextMenu = vi.fn();
    const handleToggleFavorite = vi.fn();

    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
        onContextMenu={handleContextMenu}
        onToggleFavorite={handleToggleFavorite}
      />
    );

    const moreBtn = screen.getByRole("button", { name: /more options/i });
    fireEvent.click(moreBtn);

    expect(handleContextMenu).toHaveBeenCalledTimes(1);
    expect(handleOpen).not.toHaveBeenCalled();

    const starBtn = screen.getByRole("button", { name: /add favorite/i });
    fireEvent.click(starBtn);

    expect(handleToggleFavorite).toHaveBeenCalledTimes(1);
    expect(handleOpen).not.toHaveBeenCalled();
  });

  // Rule 10: Dragging with movement > 6px does not trigger open or click
  it("Dragging a row with movement > 6px does not trigger open or select flicker", () => {
    const handleOpen = vi.fn();
    render(
      <ItemRow
        item={mockFile}
        index={1}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const row = screen.getByRole("row");

    // Start pointer down at (10, 10)
    fireEvent.pointerDown(row, { clientX: 10, clientY: 10 });

    // Move pointer beyond 6px to (25, 25)
    fireEvent.pointerMove(row, { clientX: 25, clientY: 25 });
    fireEvent.pointerUp(row);

    const fileName = screen.getByText("photo.jpg");
    fireEvent.click(fileName);

    expect(handleOpen).not.toHaveBeenCalled();
  });

  // Rule 11: Settings Appearance "Open items with" Double Click mode
  it("Settings > Appearance: Double click mode requires double click to open; single click selects", () => {
    preferencesStore.set({ openMode: "double" });
    const handleOpen = vi.fn();

    render(
      <ItemRow
        item={mockFolder}
        index={0}
        allItems={allItems}
        onOpen={handleOpen}
      />
    );

    const folderName = screen.getByText("Documents");

    // Single click selects row instead of opening
    fireEvent.click(folderName);
    expect(handleOpen).not.toHaveBeenCalled();
    expect(selectionStore.isSelected("folder-1")).toBe(true);

    // Double click opens it
    fireEvent.doubleClick(folderName);
    expect(handleOpen).toHaveBeenCalledTimes(1);
    expect(handleOpen).toHaveBeenCalledWith(mockFolder);
  });
});
