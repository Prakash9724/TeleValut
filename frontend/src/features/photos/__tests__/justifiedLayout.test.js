import { describe, it, expect } from "vitest";
import { calculateJustifiedLayout } from "../justifiedLayout";

describe("calculateJustifiedLayout", () => {
  it("handles empty or null input gracefully", () => {
    expect(calculateJustifiedLayout([], 1000)).toEqual([]);
    expect(calculateJustifiedLayout(null, 1000)).toEqual([]);
    expect(calculateJustifiedLayout([{ id: "1" }], 0)).toEqual([]);
  });

  it("calculates justified layout and fits rows to container width with 2px gap", () => {
    const items = [
      { id: "1", aspectRatio: 1.5 },
      { id: "2", aspectRatio: 1.0 },
      { id: "3", aspectRatio: 1.2 },
      { id: "4", aspectRatio: 2.0 },
      { id: "5", aspectRatio: 0.8 },
      { id: "6", aspectRatio: 1.6 },
    ];

    const containerWidth = 1000;
    const targetHeight = 200;
    const gap = 2;

    const rows = calculateJustifiedLayout(items, containerWidth, targetHeight, gap);

    expect(rows.length).toBeGreaterThan(0);

    // Verify first row width equals containerWidth exactly
    const firstRow = rows[0];
    const totalRowWidth =
      firstRow.items.reduce((sum, it) => sum + it.width, 0) +
      (firstRow.items.length - 1) * gap;

    expect(totalRowWidth).toBe(containerWidth);

    // Verify all items in first row share the row height
    firstRow.items.forEach((it) => {
      expect(it.height).toBe(firstRow.rowHeight);
    });
  });

  it("does not over-stretch the last incomplete row", () => {
    const items = [
      { id: "1", aspectRatio: 1.0 },
      { id: "2", aspectRatio: 1.0 },
    ];

    const containerWidth = 1200;
    const targetHeight = 200;
    const gap = 2;

    const rows = calculateJustifiedLayout(items, containerWidth, targetHeight, gap);

    expect(rows.length).toBe(1);
    const lastRow = rows[0];
    expect(lastRow.isLastRow).toBe(true);
    expect(lastRow.rowHeight).toBe(targetHeight);
    // 2 square items at 200px height should be ~200px wide, not stretched across 1200px
    expect(lastRow.items[0].width).toBe(200);
    expect(lastRow.items[1].width).toBe(200);
  });
});

