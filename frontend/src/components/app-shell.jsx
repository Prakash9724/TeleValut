import React, { useEffect, useState, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  HardDrive,
  Image as ImageIcon,
  Clock,
  Star,
  Share2,
  Trash2,
  Settings as SettingsIcon,
  Plus,
  FolderPlus,
  Upload,
  Search,
  Sun,
  Moon,
  ChevronDown,
  LogOut,
  ShieldCheck,
  Menu,
  X,
  HelpCircle,
} from "lucide-react";
import { useAuth } from "../lib/auth-context";
import { FolderTree } from "./folder-tree";
import { SearchDropdown } from "./search-dropdown";
import { CommandPalette } from "./command-palette";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import { OfflineBanner } from "./offline-banner";
import { LockScreen } from "./lock-screen";

export function AppShell({
  children,
  currentFolderId = null,
  activeNav = null,
  onNewFolderClick,
  onUploadFilesClick,
  onUploadFolderClick,
  onSearchChange,
  activeUploadsCount = 0,
  onToggleUploadTray,
  onDropOnFolder,
}) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const pendingGKeyRef = useRef(false);
  const gKeyTimerRef = useRef(null);

  const [isDarkMode, setIsDarkMode] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("tv_theme") === "dark";
    }
    return false;
  });

  // Global Ctrl+K / Cmd+K listener
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Global shortcut listeners: '?' for dialog, 'G' then key sequence for navigation
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Ignore if user is typing in an input, textarea, or contentEditable
      const tag = e.target.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || e.target.isContentEditable) {
        return;
      }

      // Check '?' (Shift + /)
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
        return;
      }

      // Two-key navigation sequence: 'G' then key
      if (pendingGKeyRef.current) {
        pendingGKeyRef.current = false;
        if (gKeyTimerRef.current) clearTimeout(gKeyTimerRef.current);

        const target = e.key.toLowerCase();
        if (target === "d") {
          e.preventDefault();
          navigate("/drive");
        } else if (target === "p") {
          e.preventDefault();
          navigate("/photos");
        } else if (target === "r") {
          e.preventDefault();
          navigate("/recent");
        } else if (target === "f") {
          e.preventDefault();
          navigate("/favorites");
        } else if (target === "s") {
          e.preventDefault();
          navigate("/shared");
        } else if (target === "t") {
          e.preventDefault();
          navigate("/trash");
        } else if (target === "e") {
          e.preventDefault();
          navigate("/settings");
        }
        return;
      }

      if (e.key.toLowerCase() === "g" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        pendingGKeyRef.current = true;
        if (gKeyTimerRef.current) clearTimeout(gKeyTimerRef.current);
        gKeyTimerRef.current = setTimeout(() => {
          pendingGKeyRef.current = false;
        }, 1200);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (gKeyTimerRef.current) clearTimeout(gKeyTimerRef.current);
    };
  }, [navigate]);

  const toggleTheme = () => {
    const nextDark = !isDarkMode;
    setIsDarkMode(nextDark);
    if (nextDark) {
      document.documentElement.classList.add("dark");
      localStorage.setItem("tv_theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      localStorage.setItem("tv_theme", "light");
    }
  };

  const navItems = [
    { label: "My files", href: "/drive", icon: HardDrive },
    { label: "Photos", href: "/photos", icon: ImageIcon },
    { label: "Recent", href: "/recent", icon: Clock },
    { label: "Favorites", href: "/favorites", icon: Star },
    { label: "Shared", href: "/shared", icon: Share2 },
    { label: "Trash", href: "/trash", icon: Trash2 },
    { label: "Settings", href: "/settings", icon: SettingsIcon },
  ];

  return (
    <div className="min-h-screen bg-fog text-ink flex flex-col font-sans">
      {/* Offline & Connection Alerts */}
      <OfflineBanner />

      {/* Lock Screen Overlay (Auto-Lock) */}
      <LockScreen />

      {/* Top Bar */}
      <header className="h-12 bg-sheet border-b border-rule px-4 flex items-center justify-between gap-4 sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden p-1.5 rounded hover:bg-fog text-slate hover:text-ink"
            aria-label="Toggle navigation menu"
          >
            <Menu className="w-4 h-4" />
          </button>

          <Link to="/drive" className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-tight text-ink">TeleVault</span>
          </Link>

          {/* "+ New" Dropdown */}
          <div className="relative ml-2">
            <button
              type="button"
              onClick={() => setNewMenuOpen(!newMenuOpen)}
              className="h-8 px-3 bg-ink text-sheet rounded-btn text-xs font-medium hover:opacity-90 flex items-center gap-1.5 transition-opacity"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
              <ChevronDown className="w-3 h-3 text-sheet/70" />
            </button>

            {newMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setNewMenuOpen(false)} />
                <div className="absolute left-0 mt-1 w-44 bg-sheet border border-rule rounded-panel shadow-md py-1 z-50 text-xs text-ink">
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onNewFolderClick?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-fog text-left"
                  >
                    <FolderPlus className="w-4 h-4 text-slate" />
                    <span>New folder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onUploadFilesClick?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-fog text-left"
                  >
                    <Upload className="w-4 h-4 text-slate" />
                    <span>Upload files</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onUploadFolderClick?.();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-fog text-left"
                  >
                    <FolderPlus className="w-4 h-4 text-slate" />
                    <span>Upload folder</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Global Search with Suggestions Dropdown */}
        <div className="flex-1 max-w-md hidden sm:flex items-center gap-2">
          <SearchDropdown onOpenPalette={() => setIsPaletteOpen(true)} />
          <button
            type="button"
            onClick={() => setIsPaletteOpen(true)}
            className="hidden lg:flex items-center gap-1 px-1.5 py-1 text-[11px] font-mono text-slate/60 hover:text-ink bg-fog border border-rule rounded-btn shrink-0"
            title="Command Palette (Ctrl+K)"
          >
            <span>⌘K</span>
          </button>
        </div>

        {/* Right Actions: Upload Tray, Theme Toggle, Account Menu */}
        <div className="flex items-center gap-2">
          {activeUploadsCount > 0 && (
            <button
              type="button"
              onClick={onToggleUploadTray}
              className="h-8 px-2.5 rounded-btn bg-marigold/15 border border-marigold/30 text-ink text-xs flex items-center gap-1.5 font-medium"
            >
              <span className="w-2 h-2 rounded-full bg-marigold animate-pulse" />
              <span>{activeUploadsCount} uploading</span>
            </button>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title={isDarkMode ? "Switch to light mode" : "Switch to dark mode"}
            aria-label="Toggle theme"
          >
            {isDarkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setIsShortcutsOpen(true)}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <HelpCircle className="w-4 h-4" />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setAccountMenuOpen(!accountMenuOpen)}
              className="h-8 px-2.5 rounded-btn hover:bg-fog border border-rule text-xs text-ink flex items-center gap-1.5"
            >
              <span className="tabular-nums font-medium">
                {user?.first_name || user?.phone_number || "Vault"}
              </span>
              <ChevronDown className="w-3 h-3 text-slate" />
            </button>

            {accountMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setAccountMenuOpen(false)} />
                <div className="absolute right-0 mt-1 w-56 bg-sheet border border-rule rounded-panel shadow-md py-1.5 z-50 text-xs text-ink">
                  <div className="px-3 py-2 border-b border-rule">
                    <p className="font-semibold text-ink truncate">{user?.first_name || "TeleVault User"}</p>
                    <p className="text-slate text-[11px] tabular-nums truncate">{user?.phone_number || ""}</p>
                    <div className="mt-1 flex items-center gap-1 text-[10px] text-slate">
                      <ShieldCheck className="w-3 h-3 text-ink" />
                      <span>Telegram Storage Active</span>
                    </div>
                  </div>

                  <Link
                    to="/settings"
                    onClick={() => setAccountMenuOpen(false)}
                    className="flex items-center gap-2 px-3 py-1.5 hover:bg-fog text-left"
                  >
                    <SettingsIcon className="w-3.5 h-3.5 text-slate" />
                    <span>Settings</span>
                  </Link>

                  <Link
                    to="/settings/storage"
                    onClick={() => setAccountMenuOpen(false)}
                    className="flex items-center gap-2 px-3 py-1.5 hover:bg-fog text-left"
                  >
                    <HardDrive className="w-3.5 h-3.5 text-slate" />
                    <span>Storage Settings</span>
                  </Link>

                  <button
                    type="button"
                    onClick={() => logout()}
                    className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-fault/10 text-fault text-left"
                  >
                    <LogOut className="w-3.5 h-3.5 text-fault" />
                    <span>Sign out</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Main Layout Area */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Mobile Backdrop */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 bg-black/40 z-40 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        {/* Left Sidebar */}
        <aside
          className={`w-60 bg-sheet border-r border-rule flex flex-col justify-between p-3 transition-transform md:translate-x-0 ${
            mobileMenuOpen
              ? "fixed inset-y-0 left-0 shadow-lg translate-x-0 z-50"
              : "hidden md:flex z-20"
          }`}
        >
          <div className="space-y-4 overflow-y-auto">
            {mobileMenuOpen && (
              <div className="flex md:hidden justify-between items-center px-2 pb-2 border-b border-rule">
                <span className="text-xs font-semibold">Navigation</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1 text-slate hover:text-ink"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <nav className="space-y-0.5">
              {navItems.map((item) => {
                const isActive = activeNav
                  ? activeNav === item.href.slice(1)
                  : location.pathname === item.href;
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    to={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-btn text-xs transition-colors ${
                      isActive
                        ? "bg-fog font-medium text-ink"
                        : "text-slate hover:text-ink hover:bg-fog/50"
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="pt-2 border-t border-rule">
              <FolderTree onDropOnFolder={onDropOnFolder} />
            </div>
          </div>

          {/* Storage Meter */}
          <div className="pt-3 border-t border-rule">
            <Link
              to="/settings/storage"
              onClick={() => setMobileMenuOpen(false)}
              className="block p-2 rounded-panel bg-fog/60 hover:bg-fog border border-rule/50 transition-colors"
            >
              <div className="flex items-center justify-between text-[11px] mb-1.5 text-slate">
                <span>Storage</span>
                <span className="tabular-nums font-medium text-ink">Free & Unlimited</span>
              </div>
              <div className="w-full h-1.5 bg-sheet rounded-full overflow-hidden border border-rule">
                <div className="h-full bg-ink w-1/4 rounded-full" />
              </div>
              <p className="text-[10px] text-slate mt-1.5">Backed by your Telegram channel</p>
            </Link>
          </div>
        </aside>

        {/* Content Area */}
        {children}
      </div>

      {/* Global Command Palette (Ctrl+K / Cmd+K) */}
      <CommandPalette
        isOpen={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        onNewFolder={onNewFolderClick}
        onUploadFiles={onUploadFilesClick}
        onUploadFolder={onUploadFolderClick}
        onToggleTheme={toggleTheme}
        isDarkMode={isDarkMode}
      />

      {/* Global Keyboard Shortcuts Dialog (?) */}
      <KeyboardShortcutsDialog
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />
    </div>
  );
}

