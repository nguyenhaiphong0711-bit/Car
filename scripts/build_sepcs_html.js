"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const FE_DIR = path.join(ROOT, "web_app", "front_end");
const BE_DIR = path.join(ROOT, "web_app", "back_end");

const indexHtmlPath = path.join(FE_DIR, "index.html");
const stylesCssPath = path.join(FE_DIR, "styles.css");
const outHtmlPath = path.join(FE_DIR, "sepcs.html");

const jsOrder = [
  path.join(BE_DIR, "config_state.js"),
  path.join(BE_DIR, "telemetry_camera.js"),
  path.join(BE_DIR, "network_mqtt_supabase.js"),
  path.join(BE_DIR, "auth_notify_safety.js"),
  path.join(FE_DIR, "js", "charts_nav.js"),
  path.join(FE_DIR, "js", "pages_render.js"),
  path.join(FE_DIR, "js", "events_boot.js"),
];

const indexHtml = fs.readFileSync(indexHtmlPath, "utf8").replace(/\r\n/g, "\n");
const stylesCss = fs.readFileSync(stylesCssPath, "utf8").replace(/\r\n/g, "\n").trimEnd();

const jsChunks = jsOrder.map((filePath) => {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, "/");
  let src = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  src = src.replace(/^\s*["']use strict["'];\s*\n+/, "");
  src = src.replace(/<\/script>/gi, "<\\/script>");
  return `// --- ${rel} ---\n${src.trimEnd()}`;
});

const bundledJs = `(function () {\n  "use strict";\n\n${jsChunks.join("\n\n")}\n})();`;

// Validate bundled JavaScript syntax before writing HTML
new vm.Script(bundledJs, { filename: "sepcs.inline.js" });

const cssLinkRe = /^[ \t]*<link\s+rel="stylesheet"\s+href="\.\/styles\.css">\s*$/m;
if (!cssLinkRe.test(indexHtml)) {
  throw new Error("Could not find <link rel=\"stylesheet\" href=\"./styles.css\"> in index.html");
}

const scriptsBlockRe =
  /[ \t]*<!-- Back-End Layer:[\s\S]*?<script\s+src="\.\/js\/events_boot\.js"\s+defer><\/script>/m;
if (!scriptsBlockRe.test(indexHtml)) {
  throw new Error("Could not find modular <script ... defer> block in index.html");
}

let outputHtml = indexHtml.replace(cssLinkRe, `  <style>\n${stylesCss}\n  </style>`);
outputHtml = outputHtml.replace(scriptsBlockRe, () => `  <script>\n${bundledJs}\n  </script>`);

fs.writeFileSync(outHtmlPath, outputHtml, "utf8");
console.log(`Built ${path.relative(ROOT, outHtmlPath)} (${Buffer.byteLength(outputHtml, "utf8")} bytes)`);
