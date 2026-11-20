/**
 * In-memory and localStorage cache for file aspect ratios (width / height).
 * When images/videos load their natural dimensions, this cache remembers them
 * so subsequent justified-row calculations know the exact aspect ratio instantly.
 */
class AspectRatioCache {
  constructor() {
    this.memory = new Map();
    try {
      const saved = localStorage.getItem("televault_aspect_ratios");
      if (saved) {
        const parsed = JSON.parse(saved);
        Object.entries(parsed).forEach(([k, v]) => this.memory.set(k, v));
      }
    } catch {
      // ignore
    }
  }

  get(fileId) {
    return this.memory.get(fileId) || 1.0; // fallback to 1:1 square
  }

  has(fileId) {
    return this.memory.has(fileId);
  }

  set(fileId, ratio) {
    if (!fileId || typeof ratio !== "number" || isNaN(ratio) || ratio <= 0) return;
    this.memory.set(fileId, ratio);
    this.persist();
  }

  persist() {
    try {
      const obj = {};
      // save up to 1000 items
      let count = 0;
      for (const [k, v] of this.memory.entries()) {
        obj[k] = v;
        count++;
        if (count >= 1000) break;
      }
      localStorage.setItem("televault_aspect_ratios", JSON.stringify(obj));
    } catch {
      // ignore
    }
  }
}

export const aspectRatioCache = new AspectRatioCache();

/**
 * Calculates justified rows of items given a container width.
 * Preserves each item's aspect ratio, strictly adhering to a 2px gap.
 *
 * @param {Array} items List of file objects
 * @param {number} containerWidth Width of the container in pixels
 * @param {number} targetRowHeight Target height of each row (e.g. 200px)
 * @param {number} gap Gap between items in pixels (default 2)
 * @returns {Array} Array of rows: [ { rowHeight, items: [ { ...item, width, height } ] } ]
 */
export function calculateJustifiedLayout(
  items = [],
  containerWidth = 1000,
  targetRowHeight = 200,
  gap = 2
) {
  if (!items || items.length === 0 || containerWidth <= 0) {
    return [];
  }

  const rows = [];
  let currentRow = [];
  let currentAspectRatioSum = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let ratio = item.aspectRatio || item.aspect_ratio;

    if (!ratio) {
      if (item.width && item.height && item.height > 0) {
        ratio = item.width / item.height;
      } else {
        ratio = aspectRatioCache.get(item.id);
      }
    }

    // Clamp ratio to sane bounds (e.g. 0.4 to 3.0)
    ratio = Math.max(0.4, Math.min(3.0, ratio));

    currentRow.push({ ...item, computedRatio: ratio });
    currentAspectRatioSum += ratio;

    // Check if current row reaches target width
    const totalGaps = (currentRow.length - 1) * gap;
    const estimatedWidth = currentAspectRatioSum * targetRowHeight + totalGaps;

    if (estimatedWidth >= containerWidth) {
      // Complete row: scale to fit container width exactly
      const availableWidth = containerWidth - totalGaps;
      const rowHeight = Math.max(80, Math.round(availableWidth / currentAspectRatioSum));

      let allocatedWidth = 0;
      const layoutItems = currentRow.map((rItem, idx) => {
        let itemWidth;
        if (idx === currentRow.length - 1) {
          // Assign remaining pixels to last item to prevent rounding gaps
          itemWidth = Math.max(20, availableWidth - allocatedWidth);
        } else {
          itemWidth = Math.max(20, Math.round(rowHeight * rItem.computedRatio));
          allocatedWidth += itemWidth;
        }

        return {
          ...rItem,
          width: itemWidth,
          height: rowHeight,
        };
      });

      rows.push({
        rowHeight,
        items: layoutItems,
      });

      currentRow = [];
      currentAspectRatioSum = 0;
    }
  }

  // Handle final incomplete row: keep targetRowHeight, don't stretch
  if (currentRow.length > 0) {
    const layoutItems = currentRow.map((rItem) => {
      const itemWidth = Math.max(20, Math.round(targetRowHeight * rItem.computedRatio));
      return {
        ...rItem,
        width: itemWidth,
        height: targetRowHeight,
      };
    });

    rows.push({
      rowHeight: targetRowHeight,
      items: layoutItems,
      isLastRow: true,
    });
  }

  return rows;
}

