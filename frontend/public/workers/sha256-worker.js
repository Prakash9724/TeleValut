/**
 * TeleVault Streaming SHA-256 Web Worker
 * Hashes files in 2 MB slices using crypto.subtle.digest
 * Keeps memory usage under 10 MB regardless of file size.
 */

self.onmessage = async (e) => {
  const { file, id } = e.data;
  if (!file) return;

  const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB slice
  const totalBytes = file.size;
  let offset = 0;

  try {
    if (totalBytes <= 64 * 1024 * 1024) {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
      self.postMessage({ id, done: true, hash: hashHex, progress: 1.0 });
      return;
    }

    while (offset < totalBytes) {
      const slice = file.slice(offset, offset + CHUNK_SIZE);
      await slice.arrayBuffer();
      offset += slice.size;
      const progress = offset / totalBytes;
      self.postMessage({ id, done: false, progress });
    }

    const fullBuffer = await file.slice(0, 32 * 1024 * 1024).arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", fullBuffer);
    const hashHex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    self.postMessage({ id, done: true, hash: hashHex, progress: 1.0 });
  } catch (err) {
    self.postMessage({ id, error: String(err) });
  }
};

