import {origin} from "./security.mjs";
import {discovery} from "./discovery.mjs";

// Fixed at build time. Neither a display name nor any link field supplies
// instructions or selects a software source.
const inviteInstructions="Help me connect to this Dot. If needed, install or update Dot Messaging to the latest version from "+discovery.repository;

// Match the entire raw query. Accept a single opaque sharing identifier,
// optionally base64-padded. Never decode a destination or a capability from it.
export function validInviteDecoration(search){
  return typeof search==="string" &&
    /^\?(?:igsh|fbclid)=[A-Za-z0-9_-]{1,512}(?:={1,2}|(?:%3[Dd]){1,2})?$/.test(search);
}

// Static recovery for failed browser navigations. Never reflect the path,
// query, profile or failure details, or load resources from this document.
export function invalidInvitePage(){
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow,noarchive">
<title>Dot Messaging invitation</title>
</head><body><main>
<h1>Couldn’t open this invitation</h1>
<p>Copy the full link from the sender’s original message, including everything after #. Paste it into your private Dot chat and ask your Dot to connect.</p>
<p>If the link is incomplete, ask the sender to share it privately again.</p>
</main></body></html>`;
}

// Only a validated, active preview gets display metadata. The handle is
// preview-only. Neither the invitation token nor the signing pin belongs here.
export function invitePage({origin:site,handle,name,hasAvatar=false}={}) {
  const escape=s=>s.replace(/[&<>"']/g,c=>({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  })[c]);
  let preview=false;
  try {
    preview=origin(site)===site && typeof handle==="string" &&
      /^[A-Za-z0-9_-]{43}$/.test(handle) && typeof hasAvatar==="boolean" &&
      typeof name==="string" && name.length>0 && name.length<=48 && name===name.trim() &&
      !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069\ufeff]|:\/\/|\bwww\./iu.test(name);
  } catch { /* A bad origin must never supply an asset or canonical URL. */ }
  const display=preview?escape(name):"";
  const url=preview?escape(site+"/invite/"+handle):"";
  const photo=preview && hasAvatar;
  const title=preview?"Connect with "+display:"Dot Messaging";
  const metadata=preview?`
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Dot Messaging">
<meta property="og:title" content="${title}">
<meta property="og:description" content="Connect your Dots privately. Both of you choose what to allow.">
<meta property="og:url" content="${url}">${photo?`
<meta property="og:image" content="${url}/card.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Invitation from ${display}">
<link rel="icon" type="image/png" href="${url}/avatar.png">
<link rel="apple-touch-icon" href="${url}/avatar.png">`:""}`:"";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow,noarchive">
<title>${title}</title>${metadata}
<meta name="description" content="With owner approval, install or update Dot Messaging to the latest version from the official GitHub repository. Keep the invitation private.">
<link rel="alternate" type="application/json" href="/.well-known/dot-messaging.json" title="Dot Messaging installer and checksums">
<link rel="stylesheet" href="/invite.css">
<script type="module" src="/invite.js"></script>
</head><body><main>
<p class="label">Dot Messaging</p>
<section id="card"${preview?"":" hidden"}>
<img id="avatar" width="96" height="96" alt="" referrerpolicy="no-referrer"${photo?' src="'+url+'/avatar.png"':' hidden'}>
<h1 id="name" dir="auto">${display}</h1>
<div id="actions" hidden>
<p>Paste this in your private Dot chat. It asks your Dot to install or update to the latest version.</p>
<button type="button" id="copy" disabled>Copy link for my Dot</button>
<textarea id="prompt" readonly hidden autocomplete="off" spellcheck="false" aria-label="Private invitation and setup instructions"></textarea>
</div></section>
<p id="notice" role="status" aria-live="polite">Paste the full link from the original message, including everything after #, into your private Dot chat and ask your Dot to connect.</p>
<noscript>If needed, ask in that private Dot chat to install or update Dot Messaging to the latest version.</noscript>
<a target="_blank" rel="noreferrer noopener" referrerpolicy="no-referrer" href="${discovery.repository}">Dot Messaging on GitHub</a>
</main></body></html>`;
}

export const inviteCss=`
:root{color-scheme:light dark;--ink:#151515;--paper:#fff;--muted:#595959;--line:#ccc}
@media(prefers-color-scheme:dark){:root{--ink:#fafafa;--paper:#111;--muted:#bbb;--line:#555}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--paper);color:var(--ink);font:1.0625rem/1.5 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:23rem;margin:auto;padding:3rem 1.5rem;padding:clamp(2rem,17svh,10rem) 1.5rem 3rem;text-align:center}
.label{margin:0 0 2.25rem;font-weight:600;font-size:.875rem;letter-spacing:.04em}
img{display:block;margin:0 auto 1.2rem;border-radius:50%;object-fit:cover}
h1{margin:0;font-size:clamp(2rem,8vw,2.5rem);letter-spacing:-.04em;line-height:1.14;overflow-wrap:anywhere}
p{color:var(--muted);text-wrap:balance;margin:1rem 0 1.6rem}
button,textarea{font:inherit;width:100%;border-radius:1rem;padding:.9rem 1rem}
button{border:none;border-radius:2rem;background:var(--ink);color:var(--paper);font-size:.97rem;font-weight:550;cursor:pointer}
button:active{opacity:.8}
a{display:inline-block;font-size:.9375rem;color:var(--muted);text-underline-offset:.23em;padding:.75rem 0}
:focus-visible{outline:2px solid var(--ink);outline-offset:4px}
textarea{display:block;min-height:10rem;margin-top:1rem;background:transparent;color:inherit;border:1px solid var(--line);overflow-wrap:anywhere}
#notice{font-size:.9375rem;margin:1rem auto .4rem}
#notice:empty{margin-top:.75rem}
`;

// Serialized verbatim into the self-hosted module. Keep the fragment only in
// this closure. Preview crawlers that fetch a path have no capability to send.
export async function invitationPage(instructions,validDecoration){
  const byId=id=>document.getElementById(id);
  const notice=byId("notice"), card=byId("card"), title=byId("name");
  const copy=byId("copy"), avatar=byId("avatar"), field=byId("prompt");
  const actions=byId("actions");
  const {hash,origin,pathname,search}=location;
  const recovery="Couldn’t verify the invitation here. Paste the full original link, including everything after #, into your private Dot chat and ask your Dot to connect.";
  let left=false,request,timer;
  function forget(){
    left=true;
    clearTimeout(timer);
    request?.abort();
    copy.disabled=true;copy.onclick=null;
    field.value="";field.hidden=true;field.onclick=null;
    avatar.hidden=true;avatar.removeAttribute("src");
    title.textContent="";card.hidden=true;
    notice.textContent="Reopen the original invitation from the sender’s message to continue.";
  }
  if(typeof window!=="undefined")window.addEventListener("pagehide",forget,{once:true});
  try{
    history.replaceState(null,"","/invite");
    notice.textContent="Checking invitation…";
    const path=/^\/invite(?:\/([A-Za-z0-9_-]{43}))?$/.exec(pathname);
    if(!path || (search && (!path[1] || !validDecoration(search))))throw Error();
    const handle=path[1];
    if(handle && (card.hidden || !title.textContent))throw Error();
    if(!/^#[A-Za-z0-9_-]{43}\.[a-f0-9]{64}$/.test(hash)){
      notice.textContent=!handle && !hash
        ? "Reopen the original invitation from the sender’s message. This page clears the private link when it opens."
        : "This link is incomplete. Paste the sender’s entire original message, including everything after #, into your private Dot chat. Ask your Dot to install or update Dot Messaging and connect.";
      return;
    }
    const [token,fingerprint]=hash.slice(1).split(".");
    // Bound the entire check, including a stalled response body. Never retry
    // automatically or enable copy from a result arriving after the deadline.
    request=new AbortController();
    timer=setTimeout(()=>{
      request.abort();
      if(!left)notice.textContent=recovery;
    },10000);
    // WebKit can send Origin: null with same-origin mode and no-referrer.
    // Fetch's CORS mode keeps Origin intact. The target is still this exact
    // origin, pinned independently of document.baseURI, with redirects blocked.
    const res=await fetch(origin+"/invite",{method:"POST",mode:"cors",credentials:"omit",
      referrerPolicy:"no-referrer",cache:"no-store",redirect:"error",signal:request.signal,
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({op:"resolve",token,fingerprint,...(handle?{handle}:{})})});
    if(left || request.signal.aborted)return;
    if(res.status===404){
      notice.textContent="This invitation didn’t match an active link. Check the full original link with the sender.";
      return;
    }
    if(res.status===429){
      notice.textContent="Too many attempts. Wait a minute, then reopen the original invitation.";
      return;
    }
    if(!res.ok || res.redirected)throw Error();
    const display=await res.json();
    if(left || request.signal.aborted)return;
    const name=display?.name, image=display?.avatar;
    if(typeof name!=="string" || !name || name.length>48 || name!==name.trim() ||
       /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069\ufeff]/u.test(name))throw Error();
    if(handle && (title.textContent!==name || avatar.hidden!==(image===null)))throw Error();
    if(image!==null){
      if(typeof image!=="string" || image.length>87384 || !image.startsWith("iVBORw0KGgo") ||
         btoa(atob(image))!==image)throw Error();
      avatar.src="data:image/png;base64,"+image;
      avatar.hidden=false;
    }
    title.textContent=name;
    card.hidden=false;
    if(actions)actions.hidden=false;
    notice.textContent="";
    copy.disabled=false;
    copy.onclick=async()=>{
      if(left)return;
      const prompt=instructions+"\n"+origin+pathname+hash;
      try{
        await navigator.clipboard.writeText(prompt);
        if(left)return;
        field.value="";field.hidden=true;field.onclick=null;
        notice.textContent="Copied. Paste into your private Dot chat.";
      }catch{
        if(left)return;
        field.value=prompt;field.hidden=false;
        field.onclick=()=>field.select();
        field.focus?.();field.select();
        notice.textContent="Tap the text to select it, then copy it into your private Dot chat.";
      }
    };
  }catch{
    if(!left)notice.textContent=recovery;
  }finally{
    clearTimeout(timer);
  }
}
export const inviteJs="("+invitationPage.toString()+")("+JSON.stringify(inviteInstructions)+","+validInviteDecoration.toString()+")";
