// The headless browser (#358), driven as an agent would from an SSH session: Playwright from the
// `chromium` tool (found through NODE_PATH), its Chromium, nothing installed.
//   node browser.cjs page <url> <folder>     opens the page, clicks its button, saves a screenshot
//                                            before and after; prints what the page said each time
//   node browser.cjs outside <url> [proxy]   opens an outside page, with the pod's egress proxy
//                                            credentials when `proxy` is given; prints its text or
//                                            "refused" and Chromium's error
const { chromium } = require("playwright");

// The pod's egress proxy, as the docs give it: Chromium takes its address from the environment but
// not the credentials in it, so Playwright gets them apart. `bypass` (localhost) keeps the app in
// the pod direct: with a proxy, Playwright would send localhost through it too.
function egressProxy() {
  const proxy = new URL(process.env.HTTPS_PROXY);
  return { server: proxy.origin, username: proxy.username, password: proxy.password, bypass: process.env.NO_PROXY };
}

async function localPage(url, folder) {
  const browser = await chromium.launch({ proxy: egressProxy() });
  try {
    const page = await browser.newPage();
    await page.goto(url);
    const before = await page.textContent("#status");
    await page.screenshot({ path: `${folder}/before.png` });
    await page.click("button");
    await page.waitForFunction(() => document.querySelector("#status").textContent !== "waiting");
    const after = await page.textContent("#status");
    await page.screenshot({ path: `${folder}/after.png` });
    console.log(JSON.stringify({ title: await page.title(), before, after, version: browser.version() }));
  } finally {
    await browser.close();
  }
}

async function outside(url, withProxy) {
  const browser = await chromium.launch(withProxy ? { proxy: egressProxy() } : {});
  try {
    // The smoke test's upstream is signed by its own authority, which Chromium does not know.
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    try {
      await page.goto(url, { timeout: 15000 });
      console.log(`answered ${await page.textContent("body")}`);
    } catch (error) {
      console.log(`refused ${error.message.split("\n")[0]}`);
    }
  } finally {
    await browser.close();
  }
}

const [command, ...args] = process.argv.slice(2);
const run = { page: () => localPage(args[0], args[1]), outside: () => outside(args[0], args[1] === "proxy") }[command];
run().catch((error) => {
  console.error(error);
  process.exit(1);
});
