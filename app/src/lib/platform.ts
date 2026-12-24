export type RuntimePlatform = "windows" | "linux" | "macos" | "unknown";

export interface PlatformCapabilities {
  automaticAppUpdates: boolean;
  automaticToolUpdates: boolean;
  sourceCompare: boolean;
}

export function normalizePlatform(value: string | null | undefined): RuntimePlatform {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "windows" || normalized === "win32" || normalized === "win") {
    return "windows";
  }
  if (normalized === "linux") return "linux";
  if (normalized === "macos" || normalized === "darwin" || normalized === "mac") {
    return "macos";
  }
  return "unknown";
}

export function platformFromUserAgent(userAgent: string): RuntimePlatform {
  if (/android/i.test(userAgent)) return "unknown";
  if (/windows/i.test(userAgent)) return "windows";
  if (/linux|x11/i.test(userAgent)) return "linux";
  if (/mac os x|macintosh/i.test(userAgent)) return "macos";
  return "unknown";
}

export function detectBrowserPlatform(): RuntimePlatform {
  return typeof navigator === "undefined" ? "unknown" : platformFromUserAgent(navigator.userAgent);
}

export function platformLabel(platform: RuntimePlatform): string {
  switch (platform) {
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "macos":
      return "macOS";
    default:
      return "Unknown";
  }
}

/**
 * Runtime capabilities that depend on OS integration not yet ported to every
 * platform. The Rust commands enforce the same restrictions server-side.
 */
export function getPlatformCapabilities(platform: RuntimePlatform): PlatformCapabilities {
  const windows = platform === "windows";
  return {
    automaticAppUpdates: windows,
    automaticToolUpdates: windows,
    sourceCompare: windows || platform === "linux",
  };
}

export function automaticUpdateUnavailableReason(
  platform: RuntimePlatform,
): string | null {
  if (platform === "windows") return null;
  return "Automatic installation is not available on this platform yet. Open the release page and install the package for your system.";
}

/** True when a path string comes from a Windows-style engine value. */
export function isWindowsStylePath(path: string): boolean {
  return /^[A-Za-z]:/.test(path) || path.startsWith("\\\\") || path.includes("\\");
}

function pathSeparator(path: string): "\\" | "/" {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")) return "\\";
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

/**
 * Join a base path and relative pieces using the separator style of the base.
 * Engine paths arrive in the host OS style, so we must not hardcode `\`.
 */
export function joinPath(base: string, ...parts: string[]): string {
  const separator = pathSeparator(base);
  const root = base.replace(/[\\/]+$/, "");
  const tail = parts
    .flatMap((part) => part.split(/[\\/]+/))
    .filter(Boolean);
  if (!root) {
    const prefix = base.trim() && /^[\\/]+$/.test(base.trim()) ? separator : "";
    return prefix + tail.join(separator);
  }
  return [root, ...tail].join(separator);
}
