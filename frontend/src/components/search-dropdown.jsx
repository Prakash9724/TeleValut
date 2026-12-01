import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search, Folder, Clock, X, ArrowRight } from "lucide-react";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { splitMatch } from "../lib/search-utils";
import { authApi } from "../lib/api";
import { FEATURES } from "../lib/features";

const RECENT_SEARCHES_KEY = "televault_recent_searches";

function getRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(query) {
  if (!query || !query.trim()) return;
  try {
    const q = query.trim();
    let recents = getRecentSearches().filter((s) => s.toLowerCase() !== q.toLowerCase());
    recents.unshift(q);
    recents = recents.slice(0, 8); // max 8
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(recents));
  } catch {
    // ignore
  }
}

function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // ignore
  }
}

export function SearchDropdown({ onOpenPalette }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [results, setResults] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [recentSearches, setRecentSearches] = useState(getRecentSearches);

  const containerRef = useRef(null);
  const inputRef = useRef(null);
  const abortControllerRef = useRef(null);

  // Close on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Debounced search with request cancellation
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      setIsLoading(false);
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    const { signal } = abortControllerRef.current;

    setIsLoading(true);
    const handler = setTimeout(async () => {
      try {
        const token = authApi.getToken();
        if (FEATURES.ENABLE_SERVER_SEARCH) {
          const res = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}&limit=6`, {
            signal,
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          if (!res.ok) throw new Error("Search failed");
          const data = await res.json();
          setResults((data.results || data.files || []).slice(0, 6));
          setSelectedIndex(-1);
          return;
        }

        // Fallback: Client filter for autocomplete suggestion dropdown
        const res = await fetch("/api/files?limit=100", {
          signal,
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error("Search failed");
        const data = await res.json();
        const allFiles = data.files || [];

        const qLower = query.trim().toLowerCase();
        const matches = allFiles
          .filter((f) => f.name.toLowerCase().includes(qLower))
          .slice(0, 6);

        setResults(matches);
        setSelectedIndex(-1);
      } catch (err) {
        if (err.name !== "AbortError") {
          setResults([]);
        }
      } finally {
        setIsLoading(false);
      }
    }, 250);

    return () => {
      clearTimeout(handler);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [query]);

  const handleSelectQuery = (q) => {
    saveRecentSearch(q);
    setRecentSearches(getRecentSearches());
    setIsOpen(false);
    navigate(`/search?q=${encodeURIComponent(q)}`);
  };

  const handleSelectFile = (item) => {
    saveRecentSearch(item.name);
    setRecentSearches(getRecentSearches());
    setIsOpen(false);
    if (item.is_folder) {
      navigate(`/drive?folder=${item.id}`);
    } else {
      navigate(`/drive?preview=${item.id}`);
    }
  };

  // Keyboard navigation
  const handleKeyDown = (e) => {
    if (e.key === "Escape") {
      setIsOpen(false);
      inputRef.current?.blur();
      return;
    }

    if (!isOpen) {
      if (e.key === "ArrowDown") {
        setIsOpen(true);
      }
      return;
    }

    const totalCount = results.length + (query.trim() ? 1 : recentSearches.length);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % totalCount);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev <= 0 ? totalCount - 1 : prev - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (selectedIndex === -1 || selectedIndex >= results.length) {
        if (query.trim()) {
          handleSelectQuery(query);
        }
      } else if (results[selectedIndex]) {
        handleSelectFile(results[selectedIndex]);
      }
    }
  };

  return (
    <div ref={containerRef} className="relative w-full max-w-md">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate/50 absolute left-2.5 top-2.5" />
        <input
          ref={inputRef}
          type="text"
          placeholder="Search in Vault... (/)"
          value={query}
          onFocus={() => {
            setIsOpen(true);
            setRecentSearches(getRecentSearches());
          }}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          className="w-full h-8 pl-8 pr-8 text-xs bg-fog border border-rule rounded-input text-ink placeholder:text-slate/40 focus:outline-none focus:border-ink transition-colors"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setResults([]);
            }}
            className="absolute right-2 top-2 p-0.5 text-slate/50 hover:text-ink"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Autocomplete / Recent Suggestions Dropdown */}
      {isOpen && (
        <div className="absolute left-0 right-0 mt-1 bg-sheet border border-rule rounded-panel shadow-lg py-1.5 z-50 text-xs text-ink max-h-80 overflow-y-auto">
          {/* Quick "Search for ..." entry */}
          {query.trim() && (
            <div
              onClick={() => handleSelectQuery(query)}
              className="px-3 py-2 flex items-center justify-between hover:bg-fog cursor-pointer border-b border-rule/50 text-ink font-medium"
            >
              <div className="flex items-center gap-2 truncate">
                <Search className="w-3.5 h-3.5 text-slate" />
                <span>Search for "{query.trim()}"</span>
              </div>
              <ArrowRight className="w-3 h-3 text-slate shrink-0" />
            </div>
          )}

          {/* Autocomplete Matched Files */}
          {results.length > 0 && (
            <div className="py-1">
              <div className="px-3 py-1 text-[11px] font-semibold text-slate uppercase tracking-wider">
                Files
              </div>
              {results.map((file, idx) => {
                const isSelected = selectedIndex === idx;
                const segments = splitMatch(file.name, query);

                return (
                  <div
                    key={file.id}
                    onClick={() => handleSelectFile(file)}
                    className={`px-3 py-1.5 flex items-center justify-between cursor-pointer ${
                      isSelected ? "bg-fog font-medium" : "hover:bg-fog/60"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 truncate">
                      <FileTypeIcon mimeType={file.mime_type} fileName={file.name} size={15} />
                      <span className="truncate">
                        {segments.map((s, sIdx) =>
                          s.isMatch ? (
                            <strong key={sIdx} className="text-ink font-bold bg-marigold/20 px-0.5 rounded">
                              {s.text}
                            </strong>
                          ) : (
                            <span key={sIdx}>{s.text}</span>
                          )
                        )}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate shrink-0 tabular-nums ml-2">
                      {file.size ? `${(file.size / 1024).toFixed(0)} KB` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Recent Searches (when query is empty) */}
          {!query.trim() && recentSearches.length > 0 && (
            <div className="py-1">
              <div className="px-3 py-1 flex items-center justify-between text-[11px] font-semibold text-slate uppercase tracking-wider">
                <span>Recent Searches</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    clearRecentSearches();
                    setRecentSearches([]);
                  }}
                  className="hover:text-ink normal-case font-normal text-[11px]"
                >
                  Clear all
                </button>
              </div>
              {recentSearches.map((rec, rIdx) => (
                <div
                  key={rIdx}
                  onClick={() => handleSelectQuery(rec)}
                  className="px-3 py-1.5 flex items-center gap-2.5 hover:bg-fog cursor-pointer text-slate hover:text-ink"
                >
                  <Clock className="w-3.5 h-3.5 text-slate/50" />
                  <span className="truncate">{rec}</span>
                </div>
              ))}
            </div>
          )}

          {!query.trim() && recentSearches.length === 0 && (
            <div className="px-4 py-4 text-center text-slate text-xs">
              Type to search files and folders
            </div>
          )}
        </div>
      )}
    </div>
  );
}

