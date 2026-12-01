# TeleVault Motion System Specification & Guide

> **Rule:** Motion in TeleVault must be purposeful, fast, and consistent. Nothing decorative, nothing looping.

This document describes the design tokens, component patterns, implementation architecture, and guidelines for the TeleVault motion system.

---

## 1. Foundation & Design Tokens

All animations across the application strictly adhere to the following tokens. **No magic numbers are permitted.**

### Duration Tokens
| Token | Value | Intended Usage |
|---|---|---|
| `instant` | `80ms` | Micro-press feedback, checkbox toggle, dropdown exit |
| `fast` | `140ms` | Row hover/tone transitions, chevron rotation, breadcrumb slide, context menu enter |
| `base` | `200ms` | Route page shifts, dialog modals, toast notifications, active pill transitions |
| `slow` | `320ms` | Complex drawers, upload tray entrance |

### Easing Tokens
| Token | Value (Cubic-Bezier) | Intended Usage |
|---|---|---|
| `standard` | `cubic-bezier(0.2, 0, 0, 1)` | In-place state transitions, page fades, general motion |
| `enter` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | Incoming elements (dialogs, toasts, trays, menus) |
| `exit` | `cubic-bezier(0.3, 0, 0.8, 0.15)` | Outgoing elements (closing drawers, modals, dismissals) |

### Spring Token (Shared-Elements & Layout Transitions)
| Property | Value | Description |
|---|---|---|
| `stiffness` | `420` | Responsive and crisp response |
| `damping` | `42` | Critically damped: strictly zero overshoot, zero bounce |
| `mass` | `1` | Natural physical weight |

---

## 2. Architecture & File Structure

```
frontend/
├── src/
│   ├── styles/
│   │   └── motion.css         # CSS custom properties, button press, shimmer, shake, check-draw
│   ├── lib/
│   │   └── motion.js          # Re-exports Framer Motion primitives (LazyMotion, domAnimation, m),
│   │                          # token constants, spring configurations, transition helpers,
│   │                          # and useMotionPreference hook
│   ├── App.jsx                # Wraps application root in <LazyMotion features={domAnimation} strict>
│   └── components/
│       ├── app-shell.jsx       # Route transitions (<m.main>) & theme view transitions
│       ├── folder-tree.jsx     # Sidebar folder expand/collapse and chevron rotation
│       ├── item-row.jsx        # First-load row stagger, tone transitions, checkbox scale
│       ├── item-grid-tile.jsx  # Grid tile selection scale (94%), checkbox scale
│       ├── selection-bar.jsx   # Top/bottom slide-in contextual action bar
│       ├── upload-tray.jsx     # Upload tray 320ms slide-up & segmented progress
│       ├── undo-toast.jsx      # Swipe-to-dismiss toast notification
│       ├── move-dialog.jsx     # Scale + fade 200ms modal dialog
│       └── share-dialog.jsx    # Scale + fade 200ms share dialog
```

### Bundle Size Optimization
To keep bundle overhead minimal, TeleVault utilizes `motion/react` with `<LazyMotion features={domAnimation} strict>`. This ensures the full motion engine is dynamically tree-shaken and loaded asynchronously, keeping `AnimatePresence` and core animation helpers under 6 kB gzipped.

---

## 3. When to Use CSS vs. Motion

| Scenario | Preferred Technology | Implementation Pattern |
|---|---|---|
| Simple hover, focus, button clicks | **CSS Transitions** | `.btn-press:active { transform: scale(0.98); }`<br>`transition: background-color 140ms;` |
| Low-contrast skeleton loading | **CSS Keyframes** | `.skeleton-shimmer` with 1.4s linear gradient cycle |
| Error feedback & stroke checkmarks | **CSS Keyframes** | `.animate-shake` (120ms 2px), `.animate-check-draw` (300ms) |
| Theme change color cross-fade | **View Transitions API** | `document.startViewTransition()` with 200ms CSS fallback |
| Active segmented control indicator | **Motion (`m.div`)** | `<m.div layoutId="..." transition={motionSpring} />` |
| Route changes & Folder travel | **Motion (`m.div`)** | `<m.div key={route} {...getRouteTransition()} />` |
| Modal dialogs, Drawers & Trays | **Motion + AnimatePresence** | `<AnimatePresence><m.div {...getDialogTransition()} /></AnimatePresence>` |
| Lightbox neighbour cross-slide | **Motion (`m.div`)** | `<AnimatePresence mode="popLayout" custom={direction}>` |

---

## 4. Complete Motion Inventory

### Navigation & Routing
- **Route Changes**: 180ms cross-fade with an 8px vertical shift on the incoming page (`y: 8 -> 0`). Header and sidebar remain fixed and never animate.
- **Folder Navigation Travel**: Content slides 12px in the direction of travel (forward deeper = from right; back = from left) with a fade.
- **Breadcrumb Segments**: Newly revealed path segments enter with a 140ms fade and 6px horizontal slide.
- **Sidebar & Folder Tree**: Subfolders expand with height and opacity (180ms, standard easing). Chevron rotates from 0° to 90° in 140ms.
- **Tabs & Segmented Controls**: The active pill slides smoothly between options using `layoutId` and `motionSpring` (Drive view modes, Photos media filters, Settings left sub-navigation).

### Lists and Files
- **First Load Stagger**: On initial folder mount, the first ~12 visible rows fade/slide in with a 20ms stagger (`index * 20ms`). Subsequent visits, page re-fetches, and scrolling do not re-animate.
- **Inline New Folder Row**: The new folder row expands smoothly from 0 height to auto (180ms standard easing) and collapses on save or cancel.
- **Row Selection**:
  - Circular checkbox scales in over 80ms (`scale(0.9) -> scale(1)`).
  - Row background tone transitions over 140ms (`transition-colors duration-[140ms]`).
  - Selected grid tiles scale to 94% with a 140ms transition.
  - The selection action bar slides down from the top on desktop or up from the bottom on mobile.
- **Drag and Drop**: Dragged items lift with soft shadow and `scale(1.02)`. Drop targets show a tinted outline (`border-marigold bg-marigold/10`).
- **Context Menus**: Scale from 0.96 at click origin with fade in 120ms; closing exits faster in 80ms.

### Media & Photos
- **Image Decode**: Decoded thumbnails fade in smoothly with a 200ms opacity transition from their BlurHash/dominant-color placeholder.
- **Photos Tiles**: Strict **no hover lift**. The checkbox and favorite star top scrim fade in smoothly at 100ms.
- **Photos Layout/Density Switch**: All mounted visible tiles animate to their new positions using `layout="position"` with `motionSpring`. Unmounted virtual elements jump directly into place when scrolled into view without lag.
- **Lightbox**:
  - Backdrop fades in over 200ms.
  - Neighbour navigation switches with a 180ms cross-slide in direction of travel (`x: ±40px`).
  - Info panel expands 280px with image content shifting smoothly without layout jump.
  - Video and audio playback controls automatically fade out after 2.5s of user inactivity.

### Upload & Progress
- **Upload Tray**: Slides up from the bottom right over 320ms. When collapsed, morphs into a compact pill.
- **Segmented Progress**: Upload chunks fill with a smoothed 200ms eased width transition. The active segment renders in Marigold; completed chunks settle to Ink. Speeds and remaining times use monospace tabular figures to eliminate text flicker.
- **Completion Checkmark**: Successful uploads play a single 300ms stroke-draw (`.animate-check-draw`) without bounce or confetti.
- **Error Shake**: Failed items trigger a single 120ms 2px horizontal shake (`.animate-shake`) with the error badge fading in.

### Feedback & System
- **Toast Notifications**: Slide and fade in from the bottom center (200ms). Supports swipe-down to dismiss.
- **Dialogs**: Modal cards scale in from 0.98 to 1 with 200ms fade and backdrop blur.
- **Buttons**: Micro-press feedback with 80ms `scale(0.98)` and border/background tone transition.
- **Theme Switch**: Seamless 200ms cross-fade using native View Transitions API (`document.startViewTransition`) with CSS fallback.
- **Top Loading Bar**: Subtle 2px Marigold progress line during asynchronous data transitions.
- **Login Step Transitions**: Step changes (phone -> code -> 2FA password -> QR) slide horizontally 16px with a 180ms fade. Code input boxes tick scale on digit entry; invalid code inputs trigger a 120ms horizontal shake.

---

## 5. Accessibility & Reduced Motion

TeleVault respects the user's OS preference (`prefers-reduced-motion: reduce`) as well as the explicit in-app setting in **Settings > Appearance > Reduce motion** (`System`, `Always Reduced`, `Animations Enabled`).

When reduced motion is active:
1. CSS durations collapse to `0.001ms`.
2. Movement and transform shifts (e.g. 8px vertical shifts, 12px folder slides) are converted into instant or short opacity fades.
3. Heavy spring transitions and shared-element layout morphing are disabled.
4. Skeleton shimmer animations are paused, rendering as static neutral tone (`--tv-fog`).
5. Progress indication remains clear and legible with instant updates.
6. Playwright automated end-to-end tests run under `contextOptions: { reducedMotion: "reduce" }` to ensure rock-solid determinism and zero flaky test runs.

---

## 6. Review & Debugging (5x Slow-Motion)

To verify easing curves, origin alignments, and frame pacing during development:
- Open **Settings > Appearance > Slow motion (5x)** (visible in dev mode).
- Alternatively, toggle `slowMotionStore.toggle()` in console or add `html.tv-motion-slow`.
- All CSS variables (`--tv-duration-*`) and Framer Motion transitions will scale by 5x (e.g., base 200ms becomes 1000ms), allowing visual inspection of transitions and spring dampening.

---

## 7. AI-Slop Checklist (Strictly Forbidden Patterns)

The following patterns are forbidden in the codebase:
- ❌ **No bounce or overshoot springs** (all springs must be critically damped: `stiffness: 420, damping: 42, mass: 1`).
- ❌ **No decorative looping animations** (no floating blobs, pulsing badges, looping icons).
- ❌ **No card hover-lift** (`hover:-translate-y-*` or `hover:scale-*` on cards/tiles).
- ❌ **No confetti, celebratory bursts, or fireworks**.
- ❌ **No animated color gradients** or flashing borders.
- ❌ **No scroll-triggered reveals** or section fly-ins on browse.
- ❌ **No typewriter text effects**.
- ❌ **No full-list animation**: Never animate every item in a large or virtualized list; only the first ~12 visible rows are staggered once.

