// 生成 xiaofany.com 产品页用的图标、截图和封面，官网 website/assets/ 和 README（docs/screenshots/）里的界面截图。
//
// 用法（仓库根目录，先 npm ci）：
//   node docs/brand/xiaofany/capture.mjs
//
// 流程：在 127.0.0.1:4180 启动 Vite 开发服务器（示例数据 src/lib/mock-api.ts 只在开发构建里，正式构建不带），
// 再用无头 Edge（或 Chrome）通过 DevTools 协议打开页面、点击、截图。状态栏的「调试」入口在截图页面里用样式隐藏。
// 浅色，?platform=windows&ffmpeg=ready&tasks=healthy（状态栏显示 FFmpeg 可用，示例数据里没有失败和重试），窗口 1280×800、两倍像素。不依赖额外的 npm 包，需要 Node 22 以上（内置 WebSocket）。
// 浏览器路径可用环境变量 BROWSER 指定。

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const port = 4180;
const debugPort = 9333;
const base = `http://127.0.0.1:${port}/?platform=windows&ffmpeg=ready&tasks=healthy`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowser() {
  const candidates = [
    process.env.BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error("找不到 Edge 或 Chrome，请用 BROWSER 环境变量指定");
  return found;
}

async function waitFor(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // 还没起来
    }
    await sleep(200);
  }
  throw new Error(`等待超时：${url}`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners) listener(message);
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  waitEvent(method) {
    return new Promise((resolve) => {
      const listener = (message) => {
        if (message.method === method) {
          this.listeners.delete(listener);
          resolve(message.params);
        }
      };
      this.listeners.add(listener);
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate 失败");
    return result.result.value;
  }

  close() {
    this.ws.close();
  }
}

async function setViewport(cdp, width, height, scale = 1, transparent = false) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await cdp.send("Emulation.setDefaultBackgroundColorOverride", transparent ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {});
}

async function navigate(cdp, url, settleMs = 1500) {
  const loaded = cdp.waitEvent("Page.loadEventFired");
  await cdp.send("Page.navigate", { url });
  await loaded;
  await cdp.evaluate("document.fonts.ready.then(() => true)");
  await sleep(settleMs);
}

// 页面里的时钟从 2026-11-22 21:37 开始走。示例录像的文件名写死为当晚 20:14 开录、已录 1 小时 23 分，
// 其余时间都按当前时间推算；固定后文件名和修改时间对得上，「今天」的动态条数也不随运行时刻变化。
const fixedClock = `(() => {
  const RealDate = Date;
  const offset = new RealDate(2026, 10, 22, 21, 37, 0).getTime() - RealDate.now();
  window.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
  };
})()`;

// 打开界面：等直播间列表出来，关掉示例数据的「发现新版本」（启动约 10 秒后会弹出），隐藏状态栏的「调试」入口。
// 「调试」和它前面的分隔线排在「下次检测」（状态栏里唯一带 ml-auto 的一项）后面，把那之后的都隐藏。
async function openApp(cdp) {
  await navigate(cdp, base, 0);
  await waitUntil(cdp, `document.querySelector("tbody tr") !== null`, "直播间列表");
  await cdp.evaluate(`(() => {
    window.__lubobaoMock.setUpdate("none");
    const style = document.createElement("style");
    style.textContent = "footer > .ml-auto ~ * { display: none !important; }";
    document.head.append(style);
    return true;
  })()`);
  await sleep(1500);
}

async function waitUntil(cdp, condition, what, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    // 开发服务器首次预构建依赖后会让页面重新加载，这时执行环境会短暂失效，重试即可。
    if (await cdp.evaluate(condition).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`等待超时：${what}`);
}

// 截图前确认页面上没有对话框、弹出菜单、提示框或 toast，也看不到「调试」入口，有就报错退出。
// 不查 role="listbox"：录像库的文件列表本身就是 listbox；下拉框展开时由 popper 外层查到。
const overlayCheck = `(() => {
  const selector = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [data-sonner-toast], [data-radix-popper-content-wrapper]';
  const found = [...document.querySelectorAll(selector)].map((item) => item.getAttribute("role") ?? item.tagName);
  const debug = [...document.querySelectorAll("footer button")].some((item) => item.textContent.includes("调试") && item.checkVisibility());
  return [...found, ...(debug ? ["「调试」入口"] : [])].join(", ");
})()`;

// 产品截图里不出现失败、重试和需处理的记录。「失败」筛选按钮和设置说明里的字不算。
const failureCheck = `(() => (document.body.innerText.match(/需处理|重试中|后重试|失败：/g) ?? []).join(", "))()`;

async function shot(cdp, file, options = {}) {
  const { format = "png", quality } = options;
  const overlays = await cdp.evaluate(overlayCheck);
  if (overlays) throw new Error(`截图 ${file} 时页面上有不该出现的内容：${overlays}`);
  const failures = await cdp.evaluate(failureCheck);
  if (failures) throw new Error(`截图 ${file} 时页面上有失败状态：${failures}`);
  const clip = options.clip ? { ...options.clip, scale: 1 } : undefined;
  const result = await cdp.send("Page.captureScreenshot", { format, quality, clip, captureBeyondViewport: false });
  writeFileSync(file, Buffer.from(result.data, "base64"));
  console.log(`已生成 ${file}`);
}

// 点左侧导航里文字为 label 的按钮。
const clickNav = (label) => `(() => {
  const button = [...document.querySelectorAll('nav[aria-label="主导航"] button')].find((item) => item.textContent.includes(${JSON.stringify(label)}));
  if (!button) throw new Error("找不到导航：" + ${JSON.stringify(label)});
  button.click();
  return true;
})()`;

// 点任务表里状态为「录制中」的第一行，右侧显示详情。
const selectRecordingRow = `(() => {
  const rows = [...document.querySelectorAll('tbody tr')];
  const row = rows.find((item) => item.textContent.includes("录制中")) ?? rows[0];
  if (!row) throw new Error("任务表是空的");
  row.click();
  return row.textContent.slice(0, 40);
})()`;

// 录像库里双击名为 name 的文件夹进入。
const openLibraryFolder = (name) => `(() => {
  const row = [...document.querySelectorAll('[role="option"][data-path]')].find((item) => item.dataset.path.endsWith(${JSON.stringify(name)}));
  if (!row) throw new Error("找不到文件夹：" + ${JSON.stringify(name)});
  row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  return true;
})()`;

// 官网功能区用的局部区域（1280×800 窗口里的 CSS 像素，输出两倍像素）。官网按 CSS 像素原大显示
// （功能区图片最宽约 700px），页面上的字和真实界面差不多大。坐标对应当前界面和示例数据，界面布局变了要重新量。
const websiteCrops = {
  rooms: { x: 466, y: 98, width: 814, height: 499 }, // 状态列和右侧详情
  library: { x: 216, y: 56, width: 544, height: 538 }, // 路径、两组分段和 MP4
  activity: { x: 216, y: 100, width: 664, height: 410 }, // 今天的几条记录
  settings: { x: 380, y: 62, width: 788, height: 361 }, // 录制分组的前几项
};

// 移走鼠标悬停和焦点，免得截图里出现悬停底色或焦点环。
const blur = `(() => { document.activeElement?.blur?.(); return true; })()`;

async function main() {
  const assets = here;
  const website = join(root, "website/assets");
  const readme = join(root, "docs/screenshots");

  // 不监听文件：截图途中改代码不会触发热更新。
  const server = await createServer({
    root,
    configFile: join(root, "vite.config.ts"),
    logLevel: "warn",
    server: { host: "127.0.0.1", port, strictPort: true, watch: null },
  });
  await server.listen();
  const profile = mkdtempSync(join(tmpdir(), "lubobao-capture-"));
  const browser = spawn(
    findBrowser(),
    [
      "--headless=new",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      "--lang=zh-CN",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let cdp;
  try {
    await waitFor(`http://127.0.0.1:${debugPort}/json/version`);
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const page = targets.find((target) => target.type === "page");
    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: fixedClock });

    // 1. 界面图：1280×800，两倍像素，浅色。每页截一张整窗图（排版成 gallery-*.png），
    //    再为官网截局部放大图（website/assets/*.webp，两倍像素，按 CSS 像素区域裁剪）。
    await setViewport(cdp, 1280, 800, 2);
    await openApp(cdp); // 预热：开发服务器在这里编译模块、预构建依赖
    await openApp(cdp);
    const pages = [
      {
        name: "rooms",
        prepare: async () => {
          await cdp.evaluate(selectRecordingRow);
          await sleep(800);
        },
      },
      {
        name: "library",
        prepare: async () => {
          // 录像库进到「抖音 / 一只小羊驼」，显示分段和 MP4 文件。
          await cdp.evaluate(clickNav("录像库"));
          await sleep(1200);
          for (const folder of ["抖音", "一只小羊驼"]) {
            await cdp.evaluate(openLibraryFolder(folder));
            await sleep(1200);
          }
          await sleep(2500);
        },
      },
      { name: "activity", prepare: () => cdp.evaluate(clickNav("动态")).then(() => sleep(1500)) },
      { name: "settings", prepare: () => cdp.evaluate(clickNav("设置")).then(() => sleep(1500)) },
    ];
    const sources = process.env.CAPTURE_SOURCES; // 调试用：把整窗原图另存到这个目录
    for (const [index, item] of pages.entries()) {
      await item.prepare();
      await cdp.evaluate(blur);
      const source = join(profile, `${item.name}.png`);
      await shot(cdp, source);
      if (sources) await shot(cdp, join(sources, `${item.name}.png`));
      item.source = source;
      item.file = `gallery-${index + 1}-${item.name}`;
      const crop = websiteCrops[item.name];
      if (crop) await shot(cdp, join(website, `${item.name}-detail.webp`), { format: "webp", quality: 82, clip: crop });
      if (item.name === "rooms") await shot(cdp, join(website, "rooms.webp"), { format: "webp", quality: 80 });
      // README 的截图：同一画面，一倍像素。
      if (item.name !== "activity") {
        await setViewport(cdp, 1280, 800, 1);
        await sleep(300);
        await shot(cdp, join(readme, `${item.name}.png`));
        await setViewport(cdp, 1280, 800, 2);
        await sleep(300);
      }
    }

    // 2. 产品页截图：gallery.html 把整窗图放在纸色背景上，1600×1000。
    const galleryTemplate = readFileSync(join(assets, "gallery.html"), "utf8");
    await setViewport(cdp, 1600, 1000);
    for (const item of pages) {
      const page = join(profile, `${item.file}.html`);
      writeFileSync(page, galleryTemplate.replace('src="gallery-source.png"', `src="${pathToFileURL(item.source).href}"`));
      await navigate(cdp, pathToFileURL(page).href, 600);
      await shot(cdp, join(assets, `${item.file}.png`));
      await shot(cdp, join(assets, `${item.file}.webp`), { format: "webp", quality: 88 });
    }

    // 3. 封面用的界面图：1280×800 两倍像素，直播间页不选中行。
    await setViewport(cdp, 1280, 800, 2);
    await openApp(cdp);
    await cdp.evaluate(blur);
    const coverSource = join(profile, "cover-source.png");
    await shot(cdp, coverSource);

    // 4. 封面：cover.html 把界面图放在纸色背景上，1600×1000。
    const coverHtml = readFileSync(join(assets, "cover.html"), "utf8")
      .replace('src="cover-source.png"', `src="${pathToFileURL(coverSource).href}"`)
      .replace('src="app-icon.svg"', `src="${pathToFileURL(join(root, "docs/brand/app-icon.svg")).href}"`);
    const coverPage = join(profile, "cover.html");
    writeFileSync(coverPage, coverHtml);
    await setViewport(cdp, 1600, 1000);
    await navigate(cdp, pathToFileURL(coverPage).href, 800);
    await shot(cdp, join(assets, "cover.png"));
    await shot(cdp, join(assets, "cover.webp"), { format: "webp", quality: 90 });

    // 5. 图标：app-icon.svg 渲染成 256×256 透明底 PNG。
    const iconPage = join(profile, "icon.html");
    const svg = pathToFileURL(join(root, "docs/brand/app-icon.svg")).href;
    writeFileSync(
      iconPage,
      `<!doctype html><html><body style="margin:0;background:transparent"><img src="${svg}" width="256" height="256" style="display:block"></body></html>`,
    );
    await setViewport(cdp, 256, 256, 1, true);
    await navigate(cdp, pathToFileURL(iconPage).href, 300);
    await shot(cdp, join(assets, "icon-256.png"));
  } finally {
    cdp?.close();
    browser.kill();
    await server.close();
    await sleep(1000);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      // Edge 可能还没完全退出，临时目录留给系统清理
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
