# TeleVault Backend Gaps & API Contracts (Phase F5)

This document tracks all backend features that are not yet implemented on the FastAPI server.
In accordance with Phase F5 requirements, the frontend provides full, production-ready UI for each feature, controlled by feature flags in `src/lib/features.js`. No fake or mockup data is fabricated; where endpoints are unavailable, explicit notifications and client-side fallbacks are activated.

---

## 1. Global & Subtree Search API

### Endpoint: `GET /api/search`
Performs server-side full-text, filename, and metadata search across all stored files and folders for the authenticated user.

- **Method:** `GET`
- **Path:** `/api/search`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Request Query Parameters:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `q` | string | Yes | Search query keyword or substring |
| `type` | string | No | Enum: `all`, `image`, `video`, `audio`, `document`, `archive`, `other` |
| `from` | string | No | ISO-8601 date string (filter items created on or after) |
| `to` | string | No | ISO-8601 date string (filter items created on or before) |
| `min_size`| integer| No | Minimum file size in bytes |
| `max_size`| integer| No | Maximum file size in bytes |
| `folder_id`| string | No | Restrict search to this folder ID and its descendants |
| `skip` | integer| No | Pagination offset (default: 0) |
| `limit` | integer| No | Pagination limit (default: 50, max: 200) |

#### Success Response (`200 OK`):
```json
{
  "query": "invoice",
  "results": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "type": "file",
      "name": "invoice_nov_2026.pdf",
      "size": 184520,
      "mime_type": "application/pdf",
      "folder_id": "9bc31a47-...",
      "folder_path": "Finance / Invoices",
      "created_at": "2026-11-15T08:30:00Z",
      "updated_at": "2026-11-15T08:30:00Z"
    },
    {
      "id": "7aa93b12-...",
      "type": "folder",
      "name": "Invoice Scans",
      "size": null,
      "mime_type": null,
      "folder_id": null,
      "folder_path": "Home",
      "created_at": "2026-10-01T12:00:00Z",
      "updated_at": "2026-10-01T12:00:00Z"
    }
  ],
  "total": 2
}
```

#### Error Codes:
- `400 Bad Request`: Query term missing or invalid date/size formats.
- `401 Unauthorized`: Missing or invalid JWT Bearer token.
- `500 Internal Server Error`: Telegram channel or database index failure.

#### Frontend Fallback Mode:
When `FEATURES.ENABLE_SERVER_SEARCH === false`, the frontend filters the currently loaded folder items client-side, highlights matching substrings using safe string splitting (without `innerHTML`), and displays a prominent notice that server-side global search is pending.

---

## 2. Favorites (Starred Items) API

### Endpoint: `POST /api/files/{id}/favorite` & `POST /api/folders/{id}/favorite`
Toggles or updates the favorite (starred) state of a file or folder.

- **Method:** `POST`
- **Path:** `/api/files/{id}/favorite` or `/api/folders/{id}/favorite`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Request Body:
```json
{
  "is_favorite": true
}
```

#### Success Response (`200 OK`):
```json
{
  "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "is_favorite": true,
  "updated_at": "2026-11-20T11:00:00Z"
}
```

---

### Endpoint: `GET /api/favorites`
Lists all files and folders marked as favorite by the authenticated user.

- **Method:** `GET`
- **Path:** `/api/favorites`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "files": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "name": "contracts_signed.pdf",
      "size": 524288,
      "mime_type": "application/pdf",
      "folder_id": null,
      "is_favorite": true,
      "created_at": "2026-11-10T14:20:00Z"
    }
  ],
  "folders": [
    {
      "id": "folder-fav-1",
      "name": "Important Documents",
      "parent_id": null,
      "is_favorite": true,
      "created_at": "2026-11-01T09:00:00Z"
    }
  ],
  "total": 2
}
```

#### Error Codes:
- `401 Unauthorized`: Not authenticated.
- `404 Not Found`: File or folder does not exist or is in trash.

#### Frontend Fallback Mode:
When `FEATURES.ENABLE_BACKEND_FAVORITES === false`, favorites are stored in `localStorage` under `televault_favorites`, supporting instantaneous optimistic star toggles in list rows, grid cards, context menus, details panel, and `/favorites` view.

---

## 3. Share Links API

### Endpoint: `POST /api/share`
Creates an authenticated public share link for a specific file or folder.

- **Method:** `POST`
- **Path:** `/api/share`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Request Body:
```json
{
  "file_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "folder_id": null,
  "expires_at": "2026-11-27T23:59:59Z",
  "password": "SecretPassword123!",
  "allow_download": true
}
```

#### Success Response (`201 Created`):
```json
{
  "id": "share-uuid-9912",
  "token": "a1b2c3d4e5f67890abcdef1234567890",
  "file_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "folder_id": null,
  "item_name": "quarterly_presentation.mp4",
  "item_size": 45000000,
  "is_folder": false,
  "has_password": true,
  "allow_download": true,
  "expires_at": "2026-11-27T23:59:59Z",
  "views_count": 0,
  "created_at": "2026-11-20T11:00:00Z"
}
```

---

### Endpoint: `GET /api/share`
Retrieves all active share links created by the current user.

- **Method:** `GET`
- **Path:** `/api/share`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "links": [
    {
      "id": "share-uuid-9912",
      "token": "a1b2c3d4e5f67890abcdef1234567890",
      "file_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "folder_id": null,
      "item_name": "quarterly_presentation.mp4",
      "item_size": 45000000,
      "is_folder": false,
      "has_password": true,
      "allow_download": true,
      "expires_at": "2026-11-27T23:59:59Z",
      "views_count": 5,
      "created_at": "2026-11-20T11:00:00Z"
    }
  ],
  "total": 1
}
```

---

### Endpoint: `DELETE /api/share/{share_id}`
Immediately revokes an active share link.

- **Method:** `DELETE`
- **Path:** `/api/share/{share_id}`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response:
`204 No Content`

---

### Endpoint: `GET /api/s/{token}`
Public endpoint accessed by external users via `/s/:token`. Does not require TeleVault login.

- **Method:** `GET` or `POST` (when supplying password)
- **Path:** `/api/s/{token}`
- **Headers:** `X-Share-Password: <optional_password>` or JSON Body `{"password": "..."}`

#### Success Response (`200 OK`):
```json
{
  "item": {
    "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "name": "quarterly_presentation.mp4",
    "size": 45000000,
    "mime_type": "video/mp4",
    "is_folder": false
  },
  "allow_download": true,
  "expires_at": "2026-11-27T23:59:59Z",
  "download_url": "/api/s/a1b2c3d4e5f67890abcdef1234567890/download",
  "stream_url": "/api/s/a1b2c3d4e5f67890abcdef1234567890/stream"
}
```

#### Error Codes:
- `401 Unauthorized` `{ "detail": "Password required" }` (or `"Incorrect password"`)
- `404 Not Found` `{ "detail": "Share link does not exist" }`
- `410 Gone` `{ "detail": "Share link has expired or was revoked" }`
- `429 Too Many Requests` `{ "detail": "Too many failed attempts. Try again in 60s" }`

#### Frontend Fallback Mode:
When `FEATURES.ENABLE_BACKEND_SHARE === false`, share links generated in the UI are saved into client storage (`televault_local_share_links`), rendering the `/shared` dashboard and `/s/:token` preview flow with realistic password checks and expiration countdowns.

---

## 4. Storage Statistics & Breakdown API

### Endpoint: `GET /api/stats/storage`
Returns authoritative storage metrics and category breakdowns computed on the server.

- **Method:** `GET`
- **Path:** `/api/stats/storage`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "total_bytes": 10737418240,
  "files_count": 1420,
  "folders_count": 48,
  "categories": {
    "images": { "bytes": 4294967296, "count": 800 },
    "videos": { "bytes": 3221225472, "count": 120 },
    "audio": { "bytes": 1073741824, "count": 250 },
    "documents": { "bytes": 1073741824, "count": 150 },
    "archives": { "bytes": 805306368, "count": 40 },
    "other": { "bytes": 268437056, "count": 60 }
  },
  "updated_at": "2026-11-20T12:00:00Z"
}
```

#### Frontend Fallback Mode:
When `FEATURES.ENABLE_STORAGE_STATS_ENDPOINT === false`, the frontend calculates the categorized storage breakdown, top 20 largest files, hash duplicates, and old items client-side using `calculateStorageBreakdown()`, labelling the UI with an "Estimate" badge.

---

## 5. Active Sessions Management API

### Endpoint: `GET /api/auth/sessions`
Returns all active client authorizations across web and mobile.

- **Method:** `GET`
- **Path:** `/api/auth/sessions`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "sessions": [
    {
      "id": "sess-web-1",
      "device": "Chrome / Windows 11",
      "ip_address": "192.168.1.100",
      "is_current": true,
      "created_at": "2026-11-20T08:00:00Z",
      "last_active": "2026-11-20T12:30:00Z"
    },
    {
      "id": "sess-mobile-2",
      "device": "TeleVault Android (Pixel 8)",
      "ip_address": "10.0.0.45",
      "is_current": false,
      "created_at": "2026-11-10T14:20:00Z",
      "last_active": "2026-11-19T22:15:00Z"
    }
  ]
}
```

### Endpoint: `DELETE /api/auth/sessions/{id}` & `DELETE /api/auth/sessions/other`
Terminates a specific session or revokes all sessions other than the current one.

- **Method:** `DELETE`
- **Path:** `/api/auth/sessions/{id}` or `/api/auth/sessions/other`
- **Response:** `204 No Content`

---

## 6. Catalog Backup & Restore API

### Endpoint: `GET /api/backup/status`
Returns metadata about scheduled and on-demand database catalog backups.

- **Method:** `GET`
- **Path:** `/api/backup/status`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "last_backup_at": "2026-11-19T03:00:00Z",
  "snapshot_size_bytes": 2516582,
  "next_scheduled_run": "2026-11-21T03:00:00Z",
  "storage_channel_id": -1001234567890
}
```

### Endpoint: `POST /api/backup/now`
Triggers an immediate snapshot dispatch to the user's private Telegram storage channel.

- **Method:** `POST`
- **Path:** `/api/backup/now`
- **Response:** `200 OK` `{"message": "Backup dispatched to Telegram channel"}`

### Endpoint: `POST /api/backup/restore`
Restores the database catalog from a specified backup snapshot.

- **Method:** `POST`
- **Path:** `/api/backup/restore`
- **Request Body:** `{"snapshot_id": "snap-2026-11-19"}`
- **Response:** `200 OK` `{"message": "Catalog restored successfully"}`

---

## 7. Connected Mobile Devices Sync API

### Endpoint: `GET /api/devices`
Lists companion Android devices configured for automated camera roll synchronization.

- **Method:** `GET`
- **Path:** `/api/devices`
- **Authentication:** `Authorization: Bearer <jwt_token>`

#### Success Response (`200 OK`):
```json
{
  "devices": [
    {
      "id": "dev-android-01",
      "name": "Pixel 8 Pro",
      "model": "Google Pixel 8 Pro",
      "last_sync_at": "2026-11-20T11:45:00Z",
      "auto_backup_enabled": true,
      "pending_sync_count": 0
    }
  ]
}
```


