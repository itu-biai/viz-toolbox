export function sourceVersion() {
  return globalThis.document?.querySelector('meta[name="source-revision"]')
    ?.content || "unversioned";
}

export async function sha256(blob) {
  const bytes = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}
