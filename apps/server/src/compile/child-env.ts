/**
 * Environment of the typst / tinymist child processes. They used to inherit the server's whole environment (S3 keys, the admin password,
 * anything an operator exported). A child has no use for it, so it gets an allowlist: the basics a process needs to run and find its
 * files, locale, and the proxy / CA settings that package downloads (`@preview`) honour. Everything else is dropped.
 */
const ALLOWED = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TEMP", "TMP", "LANG", "LANGUAGE", "TZ", "TERM",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "RUST_BACKTRACE", "RUST_LOG",
];
const ALLOWED_PREFIXES = ["LC_", "TYPST_", "TINYMIST_"];

/** `env`: the process environment (injectable for tests). `extra` is added on top (package paths, NO_COLOR, ...). */
export function childEnv(extra: Record<string, string> = {}, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (ALLOWED.includes(k) || ALLOWED_PREFIXES.some((p) => k.startsWith(p))) out[k] = v;
  }
  // TYPST_* may legitimately point typst at fonts/packages, but never at the server's own secrets: nothing server-specific uses that prefix.
  return { ...out, ...extra };
}
