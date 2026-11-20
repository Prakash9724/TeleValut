/**
 * TeleVault Global & Media Keyboard Shortcuts Map
 * Documented and ready for the Shortcuts Dialog in Phase F6.
 */

export const KEYBOARD_SHORTCUTS = {
  PREVIEW: [
    { key: "Esc", description: "Close preview overlay" },
    { key: "ArrowLeft", description: "Previous item in list" },
    { key: "ArrowRight", description: "Next item in list" },
    { key: "D", description: "Download currently previewed file" },
    { key: "I", description: "Toggle details slide-over panel" },
  ],
  IMAGE_VIEWER: [
    { key: "MouseWheel", description: "Zoom in / zoom out" },
    { key: "DoubleClick", description: "Toggle fit / 100% zoom" },
    { key: "MouseDrag", description: "Pan zoomed image" },
    { key: "R", description: "Rotate view 90 degrees clockwise" },
  ],
  VIDEO_VIEWER: [
    { key: "Space", description: "Play / pause playback" },
    { key: "J", description: "Seek backward 10 seconds" },
    { key: "L", description: "Seek forward 10 seconds" },
    { key: "ArrowLeft", description: "Seek backward 5 seconds" },
    { key: "ArrowRight", description: "Seek forward 5 seconds" },
    { key: "ArrowUp", description: "Increase volume 10%" },
    { key: "ArrowDown", description: "Decrease volume 10%" },
    { key: "M", description: "Toggle audio mute" },
    { key: "F", description: "Toggle fullscreen" },
  ],
  AUDIO_VIEWER: [
    { key: "Space", description: "Play / pause audio" },
    { key: "ArrowLeft", description: "Seek backward 5 seconds" },
    { key: "ArrowRight", description: "Seek forward 5 seconds" },
    { key: "M", description: "Toggle mute" },
  ],
  DRIVE_EXPLORER: [
    { key: "F2", description: "Inline rename selected item" },
    { key: "Delete / Backspace", description: "Move selected items to trash" },
    { key: "Ctrl/Cmd + A", description: "Select all items in folder" },
    { key: "Enter / DoubleClick", description: "Open folder or preview file" },
  ],
};

