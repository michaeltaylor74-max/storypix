// Small platform differences between Windows and macOS (shortcut names, file manager, fonts).
export const IS_MAC = /Mac/i.test(navigator.platform || "") || /Macintosh|Mac OS X/.test(navigator.userAgent || "");
/** Shortcut prefix as people expect to read it: "Ctrl+S" on Windows, "⌘S" on a Mac. */
export const key = (k) => (IS_MAC ? `⌘${k}` : `Ctrl+${k}`);
export const MOD_NAME = IS_MAC ? "⌘" : "Ctrl";
export const FILE_MANAGER = IS_MAC ? "Finder" : "Explorer";
/** Fallback chain used whenever a chosen font isn't installed (e.g. Segoe UI on a Mac). */
export const FONT_FALLBACK = `"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`;

/**
 * Can this webview colour a canvas drawing with an SVG filter? Chromium (Windows) can. WebKit (Mac,
 * Linux) either has no canvas filter or ignores it on off-screen canvases, so this is tested by
 * actually drawing a red square through a "swap red and blue" filter and looking at what comes out.
 */
let filterOk = null;
export function canvasFilterWorks() {
  if (filterOk !== null) return filterOk;
  if (typeof window !== "undefined" && window.__NO_CANVAS_FILTER__) return (filterOk = false); // for testing the fallback
  filterOk = false;
  let svg = null;
  try {
    if (!("filter" in CanvasRenderingContext2D.prototype)) return false;
    const NS = "http://www.w3.org/2000/svg";
    svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", "0"); svg.setAttribute("height", "0");
    svg.style.position = "absolute";
    svg.innerHTML = `<filter id="spg-probe" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 1 0 0  0 1 0 0 0  1 0 0 0 0  0 0 0 1 0"/></filter>`;
    document.body.append(svg);
    const red = document.createElement("canvas");
    red.width = red.height = 4;
    const rx = red.getContext("2d");
    rx.fillStyle = "#ff0000"; rx.fillRect(0, 0, 4, 4);
    const out = document.createElement("canvas");
    out.width = out.height = 4;
    const ox = out.getContext("2d");
    ox.filter = "url(#spg-probe)";
    ox.drawImage(red, 0, 0);
    const p = ox.getImageData(1, 1, 1, 1).data;
    filterOk = p[0] < 60 && p[2] > 195;
  } catch { filterOk = false; }
  svg?.remove();
  return filterOk;
}
