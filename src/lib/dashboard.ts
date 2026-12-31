import { createServer, type Server } from "node:http";
import { dailyBudgetUsd } from "./env.js";
import { openBrowser } from "./open.js";
import { aggregate, readUsage } from "./usage.js";

// A single self-contained page — no framework, no build step, no CDN. Bars are
// plain divs; it polls /api/stats every 5s so the view stays live.
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>multimodal-mcp · usage</title>
<style>
:root{--bg:#0e1116;--card:#171c24;--fg:#e6edf3;--mut:#8b949e;--bar:#2f81f7}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.wrap{max-width:880px;margin:0 auto;padding:24px}
h1{font-size:18px;margin:0 0 4px}
.sub{color:var(--mut);margin-bottom:20px}
.tot{display:flex;gap:28px;flex-wrap:wrap;margin-bottom:20px}
.tot div b{display:block;font-size:22px}
.tot div span{color:var(--mut);font-size:12px}
.card{background:var(--card);border:1px solid #222b36;border-radius:10px;padding:16px;margin-bottom:16px}
.card h2{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--mut);margin:0 0 12px}
.row{display:grid;grid-template-columns:170px 1fr 120px;align-items:center;gap:10px;margin:6px 0}
.row .k{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar{height:14px;background:var(--bar);border-radius:3px;min-width:2px}
.row .v{text-align:right;color:var(--mut);font-size:12px}
.muted{color:var(--mut)}
.budget{color:#d29922;border-color:#3d3320}
button{background:#21262d;color:var(--fg);border:1px solid #30363d;border-radius:6px;padding:6px 12px;cursor:pointer}
</style></head>
<body><div class="wrap">
<h1>multimodal-mcp · usage</h1>
<div class="sub" id="range">loading…</div>
<div class="tot" id="tot"></div>
<div id="budget"></div>
<div class="card"><h2>By day</h2><div id="byDay"></div></div>
<div class="card"><h2>By model</h2><div id="byModel"></div></div>
<div class="card"><h2>By tool</h2><div id="byTool"></div></div>
<div class="card"><h2>By backend</h2><div id="byBackend"></div></div>
<button onclick="load()">Refresh</button> <span class="muted" id="auto"></span>
</div>
<script>
const $=id=>document.getElementById(id);
const usd=n=>n>0&&n<1e-4?'<$0.0001':(n>=1?'$'+n.toFixed(2):'$'+n.toFixed(4));
const int=n=>n.toLocaleString('en-US');
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function bars(el,obj,byKey){
  const rows=Object.entries(obj||{});
  if(!rows.length){$(el).innerHTML='<span class="muted">no data</span>';return}
  rows.sort(byKey?(a,b)=>a[0]<b[0]?-1:1:(a,b)=>b[1].calls-a[1].calls);
  const max=Math.max(...rows.map(([,g])=>g.calls))||1;
  $(el).innerHTML=rows.map(([k,g])=>'<div class="row"><div class="k" title="'+esc(k)+'">'+esc(k)+
    '</div><div class="bar" style="width:'+(g.calls/max*100).toFixed(1)+'%"></div>'+
    '<div class="v">'+g.calls+' · '+usd(g.costUsd)+'</div></div>').join('');
}
async function load(){
  let s; try{ s=await fetch('/api/stats').then(r=>r.json()); }catch(e){ return; }
  if(!s.totalCalls){$('range').textContent='No usage logged yet.';return}
  $('range').textContent=(s.since||'').slice(0,10)+' → '+(s.until||'').slice(0,10);
  const tok=s.totalPromptTokens+s.totalCompletionTokens;
  $('tot').innerHTML='<div><b>'+int(s.totalCalls)+'</b><span>calls</span></div>'+
    '<div><b>'+int(tok)+'</b><span>tokens</span></div>'+
    '<div><b>~'+usd(s.totalCostUsd)+'</b><span>est. cost (paid-tier)</span></div>';
  $('budget').innerHTML=s.budget!=null?'<div class="card budget">Daily budget: '+usd(s.budget)+'</div>':'';
  bars('byDay',s.byDay,true);bars('byModel',s.byModel);bars('byTool',s.byTool);bars('byBackend',s.byBackend);
}
load();setInterval(load,5000);$('auto').textContent='· auto-refreshes every 5s';
</script></body></html>`;

export interface DashboardOptions {
  port?: number;
  open?: boolean;
}

// Serves the usage dashboard on 127.0.0.1 (localhost only — the log is local,
// non-secret data, but there's no reason to expose it on the network).
export async function startDashboard(
  opts: DashboardOptions = {},
): Promise<Server> {
  const server = createServer(async (req, res) => {
    // A web page can point its own domain name at 127.0.0.1 and read the answer.
    const host = req.headers.host?.replace(/:\d+$/, "").toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost") {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Open the dashboard at 127.0.0.1 or localhost.");
      return;
    }
    if (req.url?.startsWith("/api/stats")) {
      try {
        const summary = aggregate(await readUsage());
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ ...summary, budget: dailyBudgetUsd() ?? null }),
        );
      } catch (error) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(error) }));
      }
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject); // e.g. the port is already in use
    server.listen(opts.port ?? 7777, "127.0.0.1", resolve);
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;
  const url = `http://127.0.0.1:${port}/`;
  console.log(`multimodal-mcp dashboard → ${url}  (Ctrl+C to stop)`);
  if (opts.open) openBrowser(url);
  return server;
}
