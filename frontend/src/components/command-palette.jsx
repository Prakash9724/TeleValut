import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Search,
  HardDrive,
  Image as ImageIcon,
  Clock,
  Star,
  Share2,
  Trash2,
  FolderPlus,
  Upload,
  Sun,
  Moon,
  Info,
  LogOut,
  Folder,
  FileText,
  X,
} from "lucide-react";
import { useAuth } from "../lib/auth-context";

export function CommandPalette({
  isOpen,
  onClose,
  onNewFolder,
  onUploadFiles,
  onUploadFolder,
  onToggleTheme,
  isDarkMode,
  onToggleDetails,
  folders = [],
}) {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  // Static commands list
  const commands = [
    {
      id: "new-folder",
      title: "New folder",
      category: "Actions",
      icon: FolderPlus,
      action: () => onNewFolder?.(),
    },
    {
      id: "upload-files",
      title: "Upload files",
      category: "Actions",
      icon: Upload,
      action: () => onUploadFiles?.(),
    },
    {
      id: "upload-folder",
      title: "Upload folder",
      category: "Actions",
      icon: FolderPlus,
      action: () => onUploadFolder?.(),
    },
    {
      id: "nav-drive",
      title: "Go to My files",
      category: "Navigation",
      icon: HardDrive,
      action: () => navigate("/drive"),
    },
    {
      id: "nav-photos",
      title: "Go to Photos & Videos",
      category: "Navigation",
      icon: ImageIcon,
      action: () => navigate("/photos"),
    },
    {
      id: "nav-recent",
      title: "Go to Recent",
      category: "Navigation",
      icon: Clock,
      action: () => navigate("/recent"),
    },
    {
      id: "nav-favorites",
      title: "Go to Favorites",
      category: "Navigation",
      icon: Star,
      action: () => navigate("/favorites"),
    },
    {
      id: "nav-shared",
      title: "Go to Shared links",
      category: "Navigation",
      icon: Share2,
      action: () => navigate("/shared"),
    },
    {
      id: "nav-trash",
      title: "Go to Trash",
      category: "Navigation",
      icon: Trash2,
      action: () => navigate("/trash"),
    },
    {
      id: "toggle-theme",
      title: isDarkMode ? "Switch to Light Mode" : "Switch to Dark Mode",
      category: "Preferences",
      icon: isDarkMode ? Sun : Moon,
      action: () => onToggleTheme?.(),
    },
    {
      id: "toggle-details",
      title: "Toggle details panel",
      category: "Preferences",
      icon: Info,
      action: () => onToggleDetails?.(),
    },
    {
      id: "sign-out",
      title: "Sign out",
      category: "Account",
      icon: LogOut,
      action: () => logout(),
    },
  ];

  // Dynamic folder jump entries
  const folderCommands = (folders || []).map((f) => ({
    id: `folder-${f.id}`,
    title: `Jump to folder: ${f.name}`,
    category: "Folders",
    icon: Folder,
    action: () => navigate(`/drive/${f.id}`),
  }));

  const allItems = [...commands, ...folderCommands];

  const filteredItems = allItems.filter((item) =>
    item.title.toLowerCase().includes(query.trim().toLowerCase())
  );

  const handleKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredItems.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) =>
        prev <= 0 ? Math.max(0, filteredItems.length - 1) : prev - 1
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (filteredItems[selectedIndex]) {
        filteredItems[selectedIndex].action();
        onClose();
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-start justify-center pt-20 px-4 select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-sheet border border-rule rounded-panel shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div className="h-12 px-4 border-b border-rule flex items-center gap-3 bg-fog/30">
          <Search className="w-4 h-4 text-slate/50" />
          <input
            ref={inputRef}
            type="text"
            placeholder="Type a command or search..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            className="w-full text-xs text-ink bg-transparent focus:outline-none placeholder:text-slate/40"
          />
          <kbd className="text-[10px] font-mono text-slate bg-fog px-1.5 py-0.5 rounded border border-rule">
            ESC
          </kbd>
        </div>

        {/* Results list */}
        <div className="max-h-80 overflow-y-auto p-1.5 text-xs text-ink divide-y divide-rule/30">
          {filteredItems.length === 0 ? (
            <div className="py-8 text-center text-slate text-xs">
              No matching commands found.
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = selectedIndex === idx;
              const Icon = item.icon;

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    item.action();
                    onClose();
                  }}
                  className={`flex items-center justify-between px-3 py-2 rounded-btn cursor-pointer transition-colors ${
                    isSelected ? "bg-fog text-ink font-medium" : "hover:bg-fog/60 text-slate hover:text-ink"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 text-slate" />
                    <span>{item.title}</span>
                  </div>
                  <span className="text-[10px] text-slate/50 uppercase tracking-wider font-semibold">
                    {item.category}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

