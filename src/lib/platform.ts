export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const isWindows = isDesktop && navigator.userAgent.includes("Windows");
export const isMac = isDesktop && navigator.userAgent.includes("Macintosh");
export const isAndroid = isDesktop && navigator.userAgent.includes("Android");
// Android names Linux in its user agent too.
export const isLinux = isDesktop && !isWindows && !isAndroid && /Linux|X11/.test(navigator.userAgent);
