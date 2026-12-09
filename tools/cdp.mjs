#!/usr/bin/env node
/**
 * 最小 CDP 客户端：连 Electron 的 --remote-debugging-port=9333。
 * 用法：
 *   node cdp.mjs targets
 *   node cdp.mjs eval "<js>"            # 在第一个页面执行并打印 JSON 结果
 *   node cdp.mjs nav "<url>"            # 导航并等待
 *   node cdp.mjs shot "<out.png>"       # 截图
 *   node cdp.mjs console <ms>           # 采集指定毫秒内的 console 事件
 */
import fs from "node:fs";

const PORT = Number(process.env.CDP_PORT || 9333);
const BASE = `http://127.0.0.1:${PORT}`;

async function listTargets() {
  const res = await fetch(`${BASE}/json/list`);
  return res.json();
}

function pickPage(targets) {
  const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error("no page target");
  return pages.find((p) => /chaoxing/.test(p.url)) || pages[0];
}

class Client {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.waiting = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(new Error("ws error: " + (e.message || e.type))));
    });
    this.ws.addEventListener("message", (msg) => {
      let data;
      try {
        data = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (data.id && this.waiting.has(data.id)) {
        const { resolve, reject } = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error) reject(new Error(JSON.stringify(data.error)));
        else resolve(data.result);
      } else if (data.method) {
        this.events.push(data);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.waiting.has(id)) {
          this.waiting.delete(id);
          reject(new Error("timeout: " + method));
        }
      }, 30000);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const targets = await listTargets();

  if (cmd === "targets") {
    console.log(JSON.stringify(targets.map((t) => ({ type: t.type, title: t.title, url: t.url })), null, 2));
    return;
  }

  const page = pickPage(targets);
  const c = new Client(page.webSocketDebuggerUrl);
  await c.ready;
  await c.send("Runtime.enable");
  await c.send("Page.enable");
  await c.send("Log.enable");

  if (cmd === "eval" || cmd === "evalfile") {
    const expression = cmd === "eval" ? rest.join(" ") : fs.readFileSync(rest[0], "utf8");
    const r = await c.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      console.log("EXCEPTION: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    } else {
      console.log(JSON.stringify(r.result?.value ?? r.result, null, 2));
    }
  } else if (cmd === "nav") {
    await c.send("Page.navigate", { url: rest[0] });
    await sleep(4500);
    const r = await c.send("Runtime.evaluate", {
      expression: "({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,300),childCount:document.body?.children.length})",
      returnByValue: true,
    });
    console.log(JSON.stringify(r.result?.value, null, 2));
  } else if (cmd === "shot") {
    const r = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(rest[0], Buffer.from(r.data, "base64"));
    console.log("saved " + rest[0]);
  } else if (cmd === "click") {
    const x = Number(rest[0]);
    const y = Number(rest[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      console.log("usage: click <x> <y>");
      process.exit(1);
    }
    await c.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
      buttons: 0,
      clickCount: 0,
    });
    await c.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await c.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await sleep(250);
    const after = await c.send("Runtime.evaluate", {
      expression:
        "(()=>{const s=document.getElementById('ds-study-assistant-host');const root=s&&s.shadowRoot;const ae=(root&&root.activeElement)||document.activeElement;return {tag:(ae&&ae.tagName)||'none',id:(ae&&ae.id)||'',hostActive:(document.activeElement&&document.activeElement.id)||''};})()",
      returnByValue: true,
    });
    console.log("clicked " + x + "," + y + " -> " + JSON.stringify(after.result?.value));
  } else if (cmd === "cmd") {
    const KNOWN = {
      copy: { key: "c", code: "KeyC", vk: 67, cmd: "copy" },
      cut: { key: "x", code: "KeyX", vk: 88, cmd: "cut" },
      paste: { key: "v", code: "KeyV", vk: 86, cmd: "paste" },
      selectall: { key: "a", code: "KeyA", vk: 65, cmd: "selectAll" },
      undo: { key: "z", code: "KeyZ", vk: 90, cmd: "undo" },
      redo: { key: "y", code: "KeyY", vk: 89, cmd: "redo" },
    };
    const name = String(rest[0] || "").toLowerCase();
    const spec = KNOWN[name];
    if (!spec) {
      console.log("unknown command; use: " + Object.keys(KNOWN).join(", "));
      process.exit(1);
    }
    const base = {
      modifiers: 2,
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
      commands: [spec.cmd],
    };
    await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...base, commands: [] });
    console.log("sent edit command: " + spec.cmd);
    await sleep(250);
    const after = await c.send("Runtime.evaluate", {
      expression: "({activeTag:(document.activeElement&&document.activeElement.tagName)||'none',activeId:(document.activeElement&&document.activeElement.id)||''})",
      returnByValue: true,
    });
    console.log(JSON.stringify(after.result?.value, null, 2));
  } else if (cmd === "console") {
    const ms = Number(rest[0] || 4000);
    await sleep(ms);
    const lines = c.events
      .filter((e) => e.method === "Runtime.consoleAPICalled" || e.method === "Log.entryAdded" || e.method === "Runtime.exceptionThrown")
      .map((e) => {
        if (e.method === "Runtime.consoleAPICalled") {
          const args = (e.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ");
          return `[${e.params.type}] ${args}`;
        }
        if (e.method === "Log.entryAdded") {
          const en = e.params.entry;
          return `[log:${en.level}] ${en.text} ${en.url ? "@" + en.url : ""}`;
        }
        const ex = e.params.exceptionDetails;
        return `[exception] ${ex.text} ${ex.exception?.description || ""}`;
      });
    console.log(lines.join("\n") || "(no console output)");
  }

  c.close();
}

main().catch((e) => {
  console.error("ERR: " + e.message);
  process.exit(1);
});
