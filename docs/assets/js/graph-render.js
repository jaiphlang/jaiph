// Renders the `jaiph graph` examples on docs/execution-flow.md and beside the
// samples on the landing page (docs/index.html). Docs pages load it only when
// their front matter sets `mermaid: true` (see _layouts/docs.html).
// Each `[data-graph-mermaid]` block holds real command output; its rendered SVG
// goes into the `.graph-render` element that follows it. main.js keeps the
// original block text in `data-copy-source` before it re-renders the listing.
//
// In dark mode (`data-theme="dark"` on <html>) the charts render with Mermaid's
// dark theme, and each colour that `jaiph graph` writes (the classDef, subgraph
// and linkStyle colours in src/graph/mermaid.ts) is swapped for a dark
// counterpart of the same hue. The charts re-render when the theme toggles.
import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs";

/** Light colour from src/graph/mermaid.ts → its dark-mode counterpart. */
const DARK_COLOURS = {
  // fills
  "#ffffff": "#1f2628", // term
  "#fde2e2": "#3d1714", // fail
  "#fff3d1": "#3b2f0f", // input
  "#dce7fb": "#18284a", // def
  "#e2f1e7": "#14301f", // script
  "#eee2fd": "#2a1d4a", // prompt
  "#d8f1ee": "#0f312d", // send, channel
  "#f1f2f1": "#262b29", // decision, loop
  "#f6f7f6": "#171c1a", // def subgraph
  // strokes and edges
  "#b42318": "#f0786b", // fail stroke, fail edge
  "#b7871a": "#d9a72e", // input
  "#3563c9": "#6d94e8", // def
  "#3a8657": "#56b37a", // script
  "#7646d6": "#9d7bf0", // prompt
  "#22857b": "#3fb5a8", // send, channel, comm edge
  "#5f6762": "#8f9893", // decision, loop
  "#b9c0bb": "#4a524e", // def subgraph
  // text (#1d2420 is also the fork bar, which must turn light)
  "#1d2420": "#e2e6e4",
  "#7a1a12": "#ffd9d4",
  "#4d3600": "#ffe8a8",
  "#132f66": "#d6e3ff",
  "#163b25": "#cdeed9",
  "#381a72": "#e6dcff",
  "#0d3a35": "#c9f1ec",
};

function isDark() {
  return document.documentElement.getAttribute("data-theme") === "dark";
}

function darken(text) {
  return text.replace(/#[0-9a-fA-F]{6}\b/g, (hex) => DARK_COLOURS[hex.toLowerCase()] ?? hex);
}

const blocks = Array.from(document.querySelectorAll("[data-graph-mermaid]"));
let generation = 0;

async function renderAll() {
  const mine = ++generation;
  const dark = isDark();
  mermaid.initialize({
    startOnLoad: false,
    theme: dark ? "dark" : "default",
    // Mermaid's dark theme puts edge labels on a mid-grey box; use the chart's own dark grey.
    themeVariables: dark ? { edgeLabelBackground: "#262b29" } : {},
    securityLevel: "strict",
  });
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const target = block.closest("[data-graph-sample]")?.querySelector(".graph-render");
    if (!target) continue;
    const source = (block.dataset.copySource ?? block.textContent).trim();
    const text = dark ? darken(source) : source;
    try {
      const { svg } = await mermaid.render(`graph-sample-${i}`, text);
      // A theme toggle during this loop started a newer pass; let it win.
      if (mine !== generation) return;
      target.innerHTML = svg;
    } catch (err) {
      if (mine !== generation) return;
      target.textContent = `Could not render this chart: ${err?.message ?? err}`;
    }
  }
}

if (blocks.length > 0) {
  await renderAll();
  let lastDark = isDark();
  new MutationObserver(() => {
    if (isDark() === lastDark) return;
    lastDark = isDark();
    renderAll();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
