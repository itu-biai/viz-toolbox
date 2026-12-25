const root = new URL("../", import.meta.url);
const html = new URL("benchmark.html", import.meta.url);
const metrics = new URL("assets/js/metrics.js", root);

Deno.serve({ hostname: "127.0.0.1", port: 8765 }, async (request) => {
  const path = new URL(request.url).pathname;
  if (path === "/") {
    return new Response(await Deno.readFile(html), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (path === "/metrics.js") {
    return new Response(await Deno.readFile(metrics), {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
  return new Response("Not found", { status: 404 });
});
