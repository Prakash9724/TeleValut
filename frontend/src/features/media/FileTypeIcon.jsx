import React from "react";
import {
  FileText,
  Image as ImageIcon,
  Video,
  Music,
  FileCode,
  FileArchive,
  Sheet,
  Presentation,
  Folder,
  FileQuestion,
  File,
} from "lucide-react";

/**
 * Returns a file category given a filename or MIME type.
 * Categories: 'image' | 'video' | 'audio' | 'pdf' | 'document' |
 *             'spreadsheet' | 'presentation' | 'archive' | 'code' |
 *             'text' | 'folder' | 'generic'
 */
export function getFileCategory(mimeType = "", fileName = "") {
  const mime = (mimeType || "").toLowerCase();
  const ext = (fileName || "").split(".").pop()?.toLowerCase() || "";

  if (mime.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp", "ico", "heic", "heif", "avif"].includes(ext)) {
    return "image";
  }
  if (mime.startsWith("video/") || ["mp4", "webm", "mkv", "mov", "avi", "wmv", "flv", "m4v"].includes(ext)) {
    return "video";
  }
  if (mime.startsWith("audio/") || ["mp3", "wav", "ogg", "flac", "aac", "m4a", "wma"].includes(ext)) {
    return "audio";
  }
  if (mime === "application/pdf" || ext === "pdf") {
    return "pdf";
  }
  if (
    ["application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.oasis.opendocument.text"].includes(mime) ||
    ["doc", "docx", "odt", "rtf"].includes(ext)
  ) {
    return "document";
  }
  if (
    ["application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.oasis.opendocument.spreadsheet", "text/csv"].includes(mime) ||
    ["xls", "xlsx", "ods", "csv", "tsv"].includes(ext)
  ) {
    return "spreadsheet";
  }
  if (
    ["application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.oasis.opendocument.presentation"].includes(mime) ||
    ["ppt", "pptx", "odp"].includes(ext)
  ) {
    return "presentation";
  }
  if (
    ["application/zip", "application/x-tar", "application/gzip", "application/x-7z-compressed", "application/x-rar-compressed"].includes(mime) ||
    ["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"].includes(ext)
  ) {
    return "archive";
  }
  if (
    mime.includes("javascript") ||
    mime.includes("typescript") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("html") ||
    ["js", "jsx", "ts", "tsx", "py", "html", "htm", "css", "scss", "json", "xml", "sql", "sh", "rs", "go", "c", "cpp", "h", "java", "php"].includes(ext)
  ) {
    return "code";
  }
  if (mime.startsWith("text/") || ["txt", "log", "md", "markdown", "env", "ini", "conf", "yaml", "yml"].includes(ext)) {
    return "text";
  }
  return "generic";
}

/**
 * FileTypeIcon
 * Flat glyph set using TeleVault palette colours only (Slate, Ink, Marigold).
 * Strict 1.5 stroke width, no random gradients.
 */
export function FileTypeIcon({
  mimeType = "",
  fileName = "",
  category = null,
  size = 20,
  className = "",
}) {
  const cat = category || getFileCategory(mimeType, fileName);

  const iconProps = {
    size,
    strokeWidth: 1.5,
    className: className || "text-slate",
  };

  switch (cat) {
    case "folder":
      return <Folder {...iconProps} className={className || "text-slate fill-slate/10"} />;
    case "image":
      return <ImageIcon {...iconProps} />;
    case "video":
      return <Video {...iconProps} />;
    case "audio":
      return <Music {...iconProps} />;
    case "pdf":
      return <FileText {...iconProps} className={className || "text-fault"} />;
    case "document":
      return <FileText {...iconProps} />;
    case "spreadsheet":
      return <Sheet {...iconProps} />;
    case "presentation":
      return <Presentation {...iconProps} />;
    case "archive":
      return <FileArchive {...iconProps} />;
    case "code":
      return <FileCode {...iconProps} />;
    case "text":
      return <FileText {...iconProps} />;
    default:
      return <File {...iconProps} />;
  }
}

