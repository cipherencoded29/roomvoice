const { chromium } = require("playwright"); const path = require("path");
(async () => { const b = await chromium.launch(); for (const s of [192, 512]) { const p = await b.newPage({ viewport: { width: s, height: s } });
await p.setContent(`<style>body{margin:0}</style><svg width="${s}" height="${s}" viewBox="0 0 100 100" style="display:block"><rect width="100" height="100" fill="#0b6b57"/><g fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"><rect x="41" y="26" width="18" height="30" rx="9" fill="#fff" stroke="none"/><path d="M32 48a18 18 0 0 0 36 0M50 66v9M24 38v16M76 38v16"/></g></svg>`);
await p.screenshot({ path: path.join(__dirname, `../docs/icon-${s}.png`) }); } await b.close(); })();
