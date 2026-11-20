import React from "react";
import { Link } from "react-router-dom";
import { Folder, ArrowLeft } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-screen bg-tv-fog flex flex-col items-center justify-center p-6 text-center select-none">
      <div className="w-full max-w-md bg-tv-sheet border border-tv-rule rounded p-8 shadow-sm">
        <div className="w-12 h-12 mx-auto mb-4 rounded-full bg-tv-fog border border-tv-rule flex items-center justify-center text-tv-slate">
          <Folder className="w-5 h-5 text-tv-slate" />
        </div>

        <span className="inline-block px-2 py-0.5 mb-2 text-[11px] font-mono font-medium text-tv-slate bg-tv-fog border border-tv-rule rounded">
          404 Not Found
        </span>

        <h1 className="text-lg font-semibold text-tv-ink mb-2">Item or Page Not Found</h1>
        <p className="text-xs text-tv-slate mb-6 leading-relaxed">
          The file, folder, or page you are looking for has been moved, deleted, or does not exist.
        </p>

        <div className="flex justify-center">
          <Link
            to="/drive"
            className="inline-flex items-center gap-2 px-4 h-9 bg-tv-ink text-tv-sheet text-xs font-medium rounded hover:opacity-90 transition-opacity"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to My Files</span>
          </Link>
        </div>
      </div>
    </div>
  );
}

