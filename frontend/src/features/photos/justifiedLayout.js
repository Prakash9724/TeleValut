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

  // Special case: Group with exactly 1 item
  // Max width is capped at 2 * targetRowHeight, preserving aspect ratio, left-aligned
  if (items.length === 1) {
    const item = items[0];
    let ratio = item.aspectRatio || item.aspect_ratio;
    if (!ratio) {
      if (item.width && item.height && item.height > 0) {
        ratio = item.width / item.height;
      } else {
        ratio = aspectRatioCache.get(item.id);
      }
    }
    ratio = Math.max(0.4, Math.min(3.0, ratio));
    const maxWidth = 2 * targetRowHeight;
    const naturalWidth = Math.round(targetRowHeight * ratio);
    const itemWidth = Math.min(containerWidth, Math.min(maxWidth, naturalWidth));

    return [
      {
        rowHeight: targetRowHeight,
        items: [
          {
            ...item,
            computedRatio: ratio,
            width: itemWidth,
            height: targetRowHeight,
          },
        ],
        isLastRow: true,
      },
    ];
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

/**
 * Calculates a masonry / waterfall layout for a set of items within a container.
 * Uses shortest-column-first placement, preserves each item's aspect ratio,
 * and maintains stable positioning as new pages append.
 *
 * @param {Array} items List of file objects
 * @param {number} containerWidth Container width in px
 * @param {number} targetColWidth Target width per column in px
 * @param {number} gap Gap in px (default 2)
 * @returns {Object} { columns, colWidth, totalHeight, items: [ { ...item, x, y, width, height, column } ] }
 */
export function calculateMasonryLayout(
  items = [],
  containerWidth = 1000,
  targetColWidth = 220,
  gap = 2
) {
  if (!items || items.length === 0 || containerWidth <= 0) {
    return { columns: 0, colWidth: 0, totalHeight: 0, items: [] };
  }

  // 2 to 6 columns based on viewport and targetColWidth
  let numCols = Math.max(2, Math.min(6, Math.round((containerWidth + gap) / (targetColWidth + gap))));
  if (containerWidth < 500) numCols = 2;
  else if (containerWidth < 768 && numCols > 3) numCols = 3;
  else if (containerWidth < 1024 && numCols > 4) numCols = 4;
  else if (containerWidth < 1440 && numCols > 5) numCols = 5;

  const totalGaps = (numCols - 1) * gap;
  const colWidth = Math.max(40, Math.floor((containerWidth - totalGaps) / numCols));
  const colHeights = new Array(numCols).fill(0);

  const placedItems = items.map((item) => {
    let ratio = item.aspectRatio || item.aspect_ratio;
    if (!ratio) {
      if (item.width && item.height && item.height > 0) {
        ratio = item.width / item.height;
      } else {
        ratio = aspectRatioCache.get(item.id);
      }
    }
    // Clamp aspect ratio between 0.4 and 2.5
    ratio = Math.max(0.4, Math.min(2.5, ratio || 1.0));

    // Find shortest column
    let minCol = 0;
    for (let c = 1; c < numCols; c++) {
      if (colHeights[c] < colHeights[minCol]) {
        minCol = c;
      }
    }

    const itemHeight = Math.max(40, Math.round(colWidth / ratio));
    const x = minCol * (colWidth + gap);
    const y = colHeights[minCol];

    colHeights[minCol] += itemHeight + gap;

    return {
      ...item,
      x,
      y,
      width: colWidth,
      height: itemHeight,
      column: minCol,
    };
  });

  const totalHeight = Math.max(...colHeights);

  return {
    columns: numCols,
    colWidth,
    totalHeight,
    items: placedItems,
  };
}

/**
 * Calculates a uniform 1:1 square grid layout.
 *
 * @param {Array} items List of file objects
 * @param {number} containerWidth Container width in px
 * @param {number} targetSize Desired tile size in px
 * @param {number} gap Gap in px (default 2)
 * @returns {Object} { columns, size, totalHeight, items: [ { ...item, x, y, width, height, row, column } ] }
 */
export function calculateSquareLayout(
  items = [],
  containerWidth = 1000,
  targetSize = 160,
  gap = 2
) {
  if (!items || items.length === 0 || containerWidth <= 0) {
    return { columns: 0, size: 0, totalHeight: 0, items: [] };
  }

  const numCols = Math.max(2, Math.min(12, Math.floor((containerWidth + gap) / (targetSize + gap))));
  const totalGaps = (numCols - 1) * gap;
  const size = Math.max(30, Math.floor((containerWidth - totalGaps) / numCols));

  const placedItems = items.map((item, index) => {
    const col = index % numCols;
    const row = Math.floor(index / numCols);
    return {
      ...item,
      x: col * (size + gap),
      y: row * (size + gap),
      width: size,
      height: size,
      row,
      column: col,
    };
  });

  const numRows = Math.ceil(items.length / numCols);
  const totalHeight = numRows * size + Math.max(0, numRows - 1) * gap;

  return {
    columns: numCols,
    size,
    totalHeight,
    items: placedItems,
  };
}

/**
 * Finds the active visible date anchor key based on current scroll position.
 * Used when switching density or layout to keep the scroll position anchored to the same date.
 *
 * @param {Array} groupOffsets Array of { key, top, bottom }
 * @param {number} scrollTop Current scroll offset in pixels
 * @returns {string|null} The key of the active group
 */
export function findVisibleDateAnchor(groupOffsets = [], scrollTop = 0) {
  if (!groupOffsets || groupOffsets.length === 0) return null;
  // Find the first group whose bottom is past scrollTop + threshold
  for (const group of groupOffsets) {
    if (group.bottom > scrollTop + 60) {
      return group.key;
    }
  }
  return groupOffsets[groupOffsets.length - 1]?.key || null;
}


