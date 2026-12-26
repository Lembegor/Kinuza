import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { AcceptedPlugin, Rule } from "postcss";

/**
 * A finger leaves :hover on what it tapped until the next tap elsewhere, so buttons would stay lit. Every rule with
 * :hover therefore moves into a media query for screens that something can really hover over.
 */
const hoverNeedsMouse: AcceptedPlugin = {
  postcssPlugin: "hover-needs-mouse",
  Once(root, { AtRule }) {
    // Collected first: the walk would also visit the copies made here, without end.
    const rules: Rule[] = [];
    root.walkRules(/:hover/, (rule) => void rules.push(rule));
    for (const rule of rules) {
      const hovering = rule.selectors.filter((selector) => selector.includes(":hover"));
      const others = rule.selectors.filter((selector) => !selector.includes(":hover"));
      const media = new AtRule({ name: "media", params: "not all and (hover: none)" });
      media.append(rule.clone({ selectors: hovering }));
      rule.after(media);
      if (others.length > 0) rule.selectors = others;
      else rule.remove();
    }
  },
};

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  css: { postcss: { plugins: [hoverNeedsMouse] } },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    target: "chrome120",
    sourcemap: false,
  },
});
