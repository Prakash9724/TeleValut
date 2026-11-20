import { describe, it, expect, vi, beforeEach } from "vitest";
import { LruBlobCache } from "../useThumbnail";

describe("LruBlobCache", () => {
  let cache;
  let revokeSpy;

  beforeEach(() => {
    revokeSpy = vi.fn();
    global.URL.revokeObjectURL = revokeSpy;
    cache = new LruBlobCache(3);
  });

  it("stores and retrieves items", () => {
    cache.set("f1", "blob:http://localhost/1");
    cache.set("f2", "blob:http://localhost/2");

    expect(cache.get("f1")).toBe("blob:http://localhost/1");
    expect(cache.get("f2")).toBe("blob:http://localhost/2");
    expect(cache.size()).toBe(2);
  });

  it("evicts the least recently used item when capacity is exceeded", () => {
    cache.set("f1", "blob:http://localhost/1");
    cache.set("f2", "blob:http://localhost/2");
    cache.set("f3", "blob:http://localhost/3");

    // Access f1 to mark it as recently used
    cache.get("f1");

    // Adding 4th item should evict f2 (since f1 was refreshed and f3 is newer than f2)
    cache.set("f4", "blob:http://localhost/4");

    expect(cache.size()).toBe(3);
    expect(cache.has("f2")).toBe(false);
    expect(cache.has("f1")).toBe(true);
    expect(cache.has("f3")).toBe(true);
    expect(cache.has("f4")).toBe(true);

    // Ensure revoked URL was called on evicted item
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/2");
  });

  it("revokes object URL on delete", () => {
    cache.set("f1", "blob:http://localhost/1");
    cache.delete("f1");

    expect(cache.has("f1")).toBe(false);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/1");
  });

  it("revokes all URLs on clear", () => {
    cache.set("f1", "blob:http://localhost/1");
    cache.set("f2", "blob:http://localhost/2");
    cache.clear();

    expect(cache.size()).toBe(0);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/1");
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/2");
  });
});

