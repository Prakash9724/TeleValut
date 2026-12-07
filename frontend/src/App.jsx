import React, { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domAnimation } from "./lib/motion";
import { queryClient } from "./lib/query-client";
import { AuthProvider, useAuth } from "./lib/auth-context";
import { ErrorBoundary } from "./components/error-boundary";
import { PerfOverlay } from "./components/perf-overlay";

// Route-level lazy loading for performance and code-splitting
const Login = lazy(() => import("./pages/Login"));
const Drive = lazy(() => import("./pages/Drive"));
const Photos = lazy(() => import("./pages/Photos"));
const Documents = lazy(() => import("./pages/Documents"));
const Sync = lazy(() => import("./pages/Sync"));
const Uploads = lazy(() => import("./pages/Uploads"));
const Search = lazy(() => import("./pages/Search"));
const Recent = lazy(() => import("./pages/Recent"));
const Favorites = lazy(() => import("./pages/Favorites"));
const Trash = lazy(() => import("./pages/Trash"));
const Shared = lazy(() => import("./pages/Shared"));
const PublicShare = lazy(() => import("./pages/PublicShare"));
const Settings = lazy(() => import("./pages/Settings"));
const LockedDrive = lazy(() => import("./pages/LockedDrive"));
const NotFound = lazy(() => import("./pages/NotFound"));

function PageSkeleton() {
  return (
    <div className="min-h-screen bg-tv-fog p-6 animate-pulse select-none" role="status" aria-label="Loading page">
      <div className="h-8 w-48 bg-tv-rule/60 rounded mb-6" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="h-24 bg-tv-sheet border border-tv-rule rounded" />
        <div className="h-24 bg-tv-sheet border border-tv-rule rounded" />
        <div className="h-24 bg-tv-sheet border border-tv-rule rounded" />
      </div>
      <div className="h-64 bg-tv-sheet border border-tv-rule rounded" />
    </div>
  );
}

function ProtectedRoute({ children }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <PageSkeleton />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <LazyMotion features={domAnimation} strict>
            <BrowserRouter>
              <Suspense fallback={<PageSkeleton />}>
                <Routes>
              <Route path="/login" element={<Login />} />
              <Route
                path="/drive"
                element={
                  <ProtectedRoute>
                    <Drive />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/drive/:folderId"
                element={
                  <ProtectedRoute>
                    <Drive />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/photos"
                element={
                  <ProtectedRoute>
                    <Photos />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/documents"
                element={
                  <ProtectedRoute>
                    <Documents />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/sync"
                element={
                  <ProtectedRoute>
                    <Sync />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/sync/runs/:runId"
                element={
                  <ProtectedRoute>
                    <Sync />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/recent"
                element={
                  <ProtectedRoute>
                    <Recent />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/favorites"
                element={
                  <ProtectedRoute>
                    <Favorites />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/search"
                element={
                  <ProtectedRoute>
                    <Search />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/trash"
                element={
                  <ProtectedRoute>
                    <Trash />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/shared"
                element={
                  <ProtectedRoute>
                    <Shared />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute>
                    <Settings />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/settings/:tab"
                element={
                  <ProtectedRoute>
                    <Settings />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/uploads"
                element={
                  <ProtectedRoute>
                    <Uploads />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/locked"
                element={
                  <ProtectedRoute>
                    <LockedDrive />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/locked/:folderId"
                element={
                  <ProtectedRoute>
                    <LockedDrive />
                  </ProtectedRoute>
                }
              />

              {/* Public Share Route (No login required) */}
              <Route path="/s/:token" element={<PublicShare />} />

              {/* 404 Route */}
              <Route path="/404" element={<NotFound />} />
              <Route path="/" element={<Navigate to="/drive" replace />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          <PerfOverlay />
        </BrowserRouter>
      </LazyMotion>
    </AuthProvider>
    </QueryClientProvider>
  </ErrorBoundary>
  );
}
