// 列出当前页所有 frame 的 execution context，并在每个 context 里执行同一段 JS。
// 用法: node cx-frames.mjs "(()=>({url:location.href}))()"
const PORT = Number(process.env.CDP_PORT || 9333);
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) {
  console.log('no page target');
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const ctxs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  } else if (m.method === 'Runtime.executionContextCreated') {
    ctxs.push(m.params.context);
  }
};
const send = (method, params) =>
  new Promise((r) => {
    const i = ++seq;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
await new Promise((r) => (ws.onopen = r));
await send('Runtime.enable');
await new Promise((r) => setTimeout(r, 900));
const expr = process.argv[2] || "({url:location.href,t:(document.body?.innerText||'').replace(/\\s+/g,' ').slice(0,300)})";
const frames = ctxs.filter((c) => c.auxData && c.auxData.frameId);
console.log('contexts: ' + frames.length + ' / total ' + ctxs.length);
for (const c of frames) {
  const r = await send('Runtime.evaluate', {
    expression: expr,
    contextId: c.id,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  let v;
  try {
    v = JSON.stringify(r.result?.result?.value ?? (r.result?.exceptionDetails ? 'EX: ' + r.result.exceptionDetails.text : null));
  } catch {
    v = 'unserializable';
  }
  const origin = String(c.origin || '').slice(0, 70);
  console.log(`--- ctx ${c.id} ${origin}\n    ${String(v).slice(0, 700)}`);
}
ws.close();
