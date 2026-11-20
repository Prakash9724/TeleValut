import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, HardDrive, Trash2 } from "lucide-react";
import { AppShell } from "../components/app-shell";
import { UploadTray } from "../components/upload-tray";
import { uploadManager } from "../lib/upload-manager";

export default function Uploads() {
  const [uploads, setUploads] = useState([]);

  useEffect(() => {
    return uploadManager.subscribe((items) => {
      setUploads(items);
    });
  }, []);

  const activeCount = uploads.filter(
    (u) => u.status === "uploading_server" || u.status === "saving_telegram"
  ).length;

  return (
    <AppShell activeUploadsCount={activeCount}>
      <div className="flex-1 flex flex-col bg-sheet overflow-y-auto">
        {/* Top Header */}
        <div className="h-12 border-b border-rule px-4 flex items-center justify-between bg-sheet sticky top-0 z-10">
          <div className="flex items-center gap-3">
            <Link to="/drive" className="p-1 rounded hover:bg-fog text-slate hover:text-ink">
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <h1 className="text-sm font-semibold text-ink">Active Uploads</h1>
          </div>

          {uploads.some((u) => u.status === "done") && (
            <button
              type="button"
              onClick={() => uploadManager.clearDone()}
              className="text-xs text-slate hover:text-ink flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear completed</span>
            </button>
          )}
        </div>

        {/* Uploads List */}
        <div className="flex-1 p-4">
          {uploads.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-slate text-xs space-y-2 text-center">
              <HardDrive className="w-8 h-8 stroke-1 text-slate/40" />
              <p>No active or pending uploads</p>
              <Link to="/drive" className="text-ink underline font-medium">
                Return to My files
              </Link>
            </div>
          ) : (
            <UploadTray
              uploads={uploads}
              onClearDone={() => uploadManager.clearDone()}
              isFullPage={true}
            />
          )}
        </div>
      </div>
    </AppShell>
  );
}

