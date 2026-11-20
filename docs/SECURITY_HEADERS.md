# TeleVault Production Security Headers & Defense-in-Depth Specification

This document defines the strict HTTP response headers required for deploying TeleVault in production (via Nginx, Caddy, Cloudflare, or FastAPI reverse proxies).

---

## 1. Content Security Policy (CSP)

TeleVault serves private personal documents, user photos, and media streams. The CSP must prevent cross-site scripting (XSS), token extraction, and unauthorized iframe framing.

```http
Content-Security-Policy: default-src 'self'; \
  script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; \
  style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; \
  font-src 'self' https://fonts.gstatic.com data:; \
  img-src 'self' blob: data:; \
  media-src 'self' blob:; \
  connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com; \
  frame-src 'self' blob: data:; \
  object-src 'none'; \
  base-uri 'self'; \
  form-action 'self'; \
  frame-ancestors 'none';
```

### Directives Rationale:
- **`default-src 'self'`**: Enforces that all assets originate from the local origin unless explicitly allowed.
- **`img-src 'self' blob: data:`**: Required for thumbnail rendering via `URL.createObjectURL(blob)` from the authenticated thumbnail LRU cache (`useThumbnail.js`).
- **`media-src 'self' blob:`**: Required for HTML5 `<video>` and `<audio>` Range streaming (`/api/files/{id}/stream`).
- **`frame-src 'self' blob: data:`**: Required for PDF document rendering within sandboxed iframes in `PreviewOverlay.jsx`.
- **`object-src 'none'`**: Disables legacy browser plugins (Flash, Java, Silverlight).
- **`frame-ancestors 'none'`**: Completely blocks framing by third parties, preventing clickjacking attacks on vault contents.

---

## 2. Hardening Headers

### `Strict-Transport-Security` (HSTS)
Enforces secure HTTPS transport for two years, including subdomains and preloading:
```http
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
```

### `X-Content-Type-Options`
Prevents MIME-sniffing vulnerabilities when streaming binary or text payloads:
```http
X-Content-Type-Options: nosniff
```

### `X-Frame-Options`
Denies framing for legacy user agents that do not support CSP `frame-ancestors`:
```http
X-Frame-Options: DENY
```

### `Referrer-Policy`
Prevents sensitive file names or token identifiers from leaking in HTTP Referer headers when navigating external links:
```http
Referrer-Policy: strict-origin-when-cross-origin
```

### `Cross-Origin-Opener-Policy` (COOP)
Isolates browsing contexts so that opened links cannot access TeleVault's window object:
```http
Cross-Origin-Opener-Policy: same-origin
```

### `Permissions-Policy`
Disables unused browser hardware capabilities and sensors:
```http
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()
```

---

## 3. Token Protection & Authentication Guardrails

1. **No URL Token Exposure:**
   Tokens are stored strictly in `localStorage` under `tv_token` and passed via the HTTP `Authorization: Bearer <token>` header on standard API requests.
2. **Range Media Streaming:**
   Range requests initiated by HTML `<video>` / `<audio>` elements do not allow custom headers. They pass a short-lived, media-scoped query token (`/api/files/{id}/stream?token=...`) which expires after 60 seconds and cannot be used for vault management or file mutations.
3. **Markdown & HTML Sanitization:**
   Any markdown or text rendered in previews is sanitized using **DOMPurify** before insertion, preventing stored XSS from malicious files.
4. **Auto-Lock Isolation:**
   When the user is idle past the configured auto-lock threshold (5, 15, 30, 60 minutes), the screen is covered by an opaque overlay (`LockScreen.jsx`) requiring re-authentication before sensitive file listings or previews can be viewed.

