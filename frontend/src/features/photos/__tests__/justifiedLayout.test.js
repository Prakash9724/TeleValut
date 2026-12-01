import { describe, it, expect } from "vitest";
import {
  calculateJustifiedLayout,
  calculateMasonryLayout,
  calculateSquareLayout,
  findVisibleDateAnchor,
} from "../justifiedLayout";

describe("Photo Gallery Layout Algorithms", () => {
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

    it("caps a single-item group at 2 * targetRowHeight and preserves aspect ratio", () => {
      // 1 item with wide aspect ratio 2.5
      const items = [{ id: "lone-wide", aspectRatio: 2.5 }];
      const containerWidth = 1200;
      const targetHeight = 200;

      const rows = calculateJustifiedLayout(items, containerWidth, targetHeight);
      expect(rows.length).toBe(1);
      const row = rows[0];
      expect(row.rowHeight).toBe(targetHeight);
      // 2 * targetHeight = 400. 200 * 2.5 = 500. So it must be capped at 400px!
      expect(row.items[0].width).toBe(400);
    });
  });

  describe("calculateMasonryLayout (Waterfall)", () => {
    it("handles empty or invalid inputs gracefully", () => {
      expect(calculateMasonryLayout([], 1000).items).toEqual([]);
      expect(calculateMasonryLayout(null, 1000).items).toEqual([]);
      expect(calculateMasonryLayout([{ id: "1" }], 0).items).toEqual([]);
    });

    it("assigns 2 to 6 columns based on container width", () => {
      const sample = [{ id: "1", aspectRatio: 1.5 }, { id: "2", aspectRatio: 1.0 }];

      // Small viewport (< 500px) has 2 columns
      const mobile = calculateMasonryLayout(sample, 375, 200);
      expect(mobile.columns).toBe(2);

      // Tablet (768px) has 3-4 columns
      const tablet = calculateMasonryLayout(sample, 768, 200);
      expect(tablet.columns).toBeGreaterThanOrEqual(3);

      // Desktop (1440px) has up to 6 columns
      const desktop = calculateMasonryLayout(sample, 1440, 200);
      expect(desktop.columns).toBeLessThanOrEqual(6);
      expect(desktop.columns).toBeGreaterThanOrEqual(5);
    });

    it("places items in shortest column first", () => {
      const items = [
        { id: "tall", aspectRatio: 0.5 }, // 200px wide -> 400px high
        { id: "wide", aspectRatio: 2.0 }, // 200px wide -> 100px high
        { id: "third", aspectRatio: 1.0 },
      ];

      const layout = calculateMasonryLayout(items, 600, 200, 2);
      expect(layout.columns).toBe(3);

      // Column 0 got 'tall' (height 400)
      // Column 1 got 'wide' (height 100)
      // Third item must be placed in column 1 or 2 (shortest), not column 0!
      expect(layout.items[2].column).not.toBe(0);
    });

    it("produces stable positions as new pages load (no reshuffling)", () => {
      const initialItems = [
        { id: "1", aspectRatio: 1.0 },
        { id: "2", aspectRatio: 1.5 },
        { id: "3", aspectRatio: 0.8 },
        { id: "4", aspectRatio: 1.2 },
      ];

      const firstPage = calculateMasonryLayout(initialItems, 1000, 220);

      const appendedItems = [
        ...initialItems,
        { id: "5", aspectRatio: 1.8 },
        { id: "6", aspectRatio: 0.9 },
      ];

      const secondPage = calculateMasonryLayout(appendedItems, 1000, 220);

      // First 4 items MUST retain the exact same x, y, width, height and column
      for (let i = 0; i < initialItems.length; i++) {
        expect(secondPage.items[i].x).toBe(firstPage.items[i].x);
        expect(secondPage.items[i].y).toBe(firstPage.items[i].y);
        expect(secondPage.items[i].width).toBe(firstPage.items[i].width);
        expect(secondPage.items[i].height).toBe(firstPage.items[i].height);
        expect(secondPage.items[i].column).toBe(firstPage.items[i].column);
      }
    });
  });

  describe("calculateSquareLayout", () => {
    it("creates uniform 1:1 square tiles", () => {
      const items = [
        { id: "1", aspectRatio: 2.0 },
        { id: "2", aspectRatio: 0.5 },
        { id: "3", aspectRatio: 1.0 },
      ];

      const layout = calculateSquareLayout(items, 600, 150, 2);
      expect(layout.items.length).toBe(3);
      layout.items.forEach((it) => {
        expect(it.width).toBe(layout.size);
        expect(it.height).toBe(layout.size);
      });
    });
  });

  describe("findVisibleDateAnchor (Density & Resize Anchor)", () => {
    it("identifies the visible date group at the current scroll offset", () => {
      const groups = [
        { key: "2026-11-20", top: 0, bottom: 400 },
        { key: "2026-11-19", top: 400, bottom: 950 },
        { key: "2026-11-18", top: 950, bottom: 1500 },
      ];

      // At top of page, anchor is today
      expect(findVisibleDateAnchor(groups, 0)).toBe("2026-11-20");

      // Scrolled to 500px, anchor is yesterday
      expect(findVisibleDateAnchor(groups, 500)).toBe("2026-11-19");

      // Scrolled past 1000px, anchor is Nov 18
      expect(findVisibleDateAnchor(groups, 1100)).toBe("2026-11-18");
    });
  });
});


