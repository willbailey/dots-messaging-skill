// Check only the caller's verified local installation. No cookies, secrets or peer data.
import { origin as platformOrigin } from "../assets/site/src/security.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export async function checkPublic(site, send = fetch) {
  const base = platformOrigin(site);
  async function check(path, data, expected, reason) {
    const res = await send(base + path, {
      method: data ? "POST" : "GET",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(12000),
      ...(data ? {
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(data)
      } : {})
    });
    if (res.status !== expected || res.redirected) {
      await res.body?.cancel();
      throw Error(path + " returned " + res.status + ", expected " + expected);
    }
    if (reason) {
      const response = await res.json();
      if (response.error !== reason || Object.keys(response).length !== 1)
        throw Error("Unexpected response at " + path);
    } else if (path === "/client.js") {
      if (!(await res.text()).includes("/signin-with-chatgpt"))
        throw Error("Sign-in link missing. Review the installed UI before pairing.");
    } else {
      await res.body?.cancel();
    }
  }
  await check("/", null, 200);
  await check("/api", {op:"session"}, 401, "sign_in");
  await check("/api", {op:"room_status"}, 401, "sign_in");
  await check("/api", {op:"messages"}, 401, "sign_in");
  await check("/mcp", {jsonrpc:"2.0", id:1, method:"tools/call", params:{name:"room_status", arguments:{}}}, 401);
  await check("/room/v1", {}, 403, "invalid_proof");
  await check("/client.js", null, 200);
  await check("/invite",null,200);
  await check("/invite",{op:"resolve",token:"invalid",fingerprint:"invalid"},404,"invite_unavailable");
  for(const op of ["activity","conversation_history","protocol_detail","invite_create","invite_link","profile_clear","sync_dot_profile","profile_status"])
    await check("/api",{op},401,"sign_in");
  await check("/profile",{op:"dot_profile"},401,"sign_in");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error("Provide the verified local Site origin");
    await checkPublic(process.argv[2]);
    console.log("Public page and sign-in link available. Anonymous reads, owner calls and unsigned packets rejected. No pairing attempted.");
  } catch (err) {
    console.error("Site readiness not verified.", /^\/|^Sign-in link missing/.test(err.message) ? err.message : "Check the origin, access setting and connection.");
    process.exitCode = 1;
  }
}
