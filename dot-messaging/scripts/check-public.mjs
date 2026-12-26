// Check only the caller's verified local installation. No cookies, secrets or peer data.
import { origin as platformOrigin } from "../assets/site/src/security.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

// The edge can append its own challenge loader immediately before </body>.
// Never run it. Match the reviewed template exactly except for narrow opaque
// request fields. A template change fails closed until independently reviewed.
function applicationMarkup(html) {
  const match=html.match(/<script>([^<]{900,1400})<\/script>(?=<\/body>)/);
  if(!match) return html;
  const fixed=match[1]
    .replace(/params=\{r:'[a-f0-9]{16,24}',t:'[A-Za-z0-9+/=_-]{12,64}'\}/,"params={}")
    .replace(/main\.js\?[a-zA-Z0-9=_-]{1,80}'/,"main.js'");
  if(createHash("sha256").update(fixed).digest("hex") !==
    "e2df26c45087252bc7ef1bc7391718ddae23bd2a87c7ccb18d7dc16266b6a9c3") return html;
  return html.replace(match[0],"");
}

export async function checkPublic(site, send = fetch) {
  const base = platformOrigin(site);
  let ownerCatalogRequired = false;
  async function check(path, data, expected, reason) {
    const res = await send(base + path, {
      method: data ? "POST" : "GET",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(30000),
      ...(data ? {
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(data)
      } : {})
    });
    if (path === "/mcp" && data?.method === "tools/list" && res.status === 401 && !res.redirected) {
      // Sites can require authenticated plugin access even for the catalog.
      if ((res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !== "text/plain" ||
          (await res.text()).trim() !== "Unauthorized") throw Error("/mcp returned an unexpected error.");
      ownerCatalogRequired = true;
      return;
    }
    if (res.status !== expected || res.redirected) {
      await res.body?.cancel();
      throw Error(path + " returned " + res.status + ", expected " + expected);
    }
    if (reason) {
      const response = await res.json();
      if (response.error !== reason || Object.keys(response).length !== 1)
        throw Error("Unexpected response at " + path);
    } else if (path === "/") {
      const page = applicationMarkup(await res.text());
      // A named invitation may load exactly one local, reviewed clipboard
      // helper. Check the SRI tag and its actual bytes without executing it.
      const tag='<script defer src="/copy-invitation.js" integrity="sha384-nVJV755ODdASkUqBSmJu5u+QQBOCL56UnUSHRF38kQM20SBLcKT+9sIy880O42lP"></script>';
      const html=page.replace(tag,"");
      if(html!==page) {
        const script=await send(base+"/copy-invitation.js", {method:"GET",redirect:"error",
          credentials:"omit",signal:AbortSignal.timeout(30000)});
        if(!html.includes('id="copy-invitation"') || !html.includes('class="address-hero"') ||
            script.status!==200 || script.redirected ||
            !script.headers.get("content-type")?.startsWith("text/javascript") ||
            !tag.includes("sha384-"+createHash("sha384").update(await script.text()).digest("base64")))
          throw Error("Sign-in link missing or unsafe home page.");
      }
      if (!html.includes('/signin-with-chatgpt?return_to=%2Fadmin') ||
          /<script|\bon\w+\s*=|\/client\.js|\/styles\.css|\/api\b|invite_link|conversation_history|protocol_detail/i.test(html))
        throw Error("Sign-in link missing or unsafe home page.");
    } else if (data?.method === "tools/list") {
      const catalog = (await res.json())?.result?.tools;
      if (!Array.isArray(catalog) || !catalog.some(x=>x?.name==="room_status") || catalog.some(x=>x?.name==="bind_owner"))
        throw Error("/mcp is missing the expected tools or still allows enrollment.");
    } else {
      await res.body?.cancel();
    }
  }
  await check("/", null, 200);
  await check("/api", {op:"session"}, 401, "sign_in");
  await check("/api", {op:"room_status"}, 401, "sign_in");
  await check("/api", {op:"messages"}, 401, "sign_in");
  await check("/mcp", {jsonrpc:"2.0", id:1, method:"tools/call", params:{name:"room_status", arguments:{}}}, 401);
  await check("/mcp",{jsonrpc:"2.0",id:2,method:"tools/list",params:{}},200);
  await check("/room/v1", {}, 403, "invalid_proof");
  for(const path of ["/admin","/styles.css","/client.js"]) await check(path,null,401,"sign_in");
  await check("/invite",null,200);
  await check("/invite",{op:"resolve",token:"invalid",fingerprint:"invalid"},404,"invite_unavailable");
  for(const op of ["activity","conversation_history","protocol_detail","invite_create","invite_link","profile_clear","sync_dot_profile","profile_status"])
    await check("/api",{op},401,"sign_in");
  await check("/profile",{op:"dot_profile"},401,"sign_in");
  return {ownerCatalogRequired};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error("Provide the verified local Site origin");
    const {ownerCatalogRequired} = await checkPublic(process.argv[2]);
    if (ownerCatalogRequired) console.log("MCP requires sign-in. Verify the authenticated owner catalog and closed enrollment separately before pairing.");
    console.log("Public page and sign-in link available. Anonymous reads, owner calls and unsigned packets rejected. No pairing attempted.");
  } catch (err) {
    console.error("Site readiness not verified.", /^\/|^Sign-in link missing/.test(err.message) ? err.message : "Check the origin, access setting and connection.");
    process.exitCode = 1;
  }
}
