export default async function profileV8(plan, self, site) {
  // Private primary Dot only. No I/O except the three authenticated callbacks.
  // A fixed 512 x 512 RGBA source becomes an opaque 48 x 48 RGB PNG.
  "use strict";
  const state = value => ({state:value});
  const ok = condition => { if (!condition) throw Error("invalid_input"); };
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const magic = [137,80,78,71,13,10,26,10];
  function decode(text) {
    ok(typeof text==="string" && text.length>=80 && text.length<=1466668 && text.length%4===0);
    const pad=text.endsWith("==")?2:text.endsWith("=")?1:0;
    const size=text.length*3/4-pad;
    ok(size<=1100000);
    const bytes=new Uint8Array(size);
    let acc=0,bits=0,n=0;
    for(let i=0;i<text.length-pad;i++) {
      const digit=alphabet.indexOf(text[i]);
      ok(digit>=0);
      acc=(acc<<6)|digit;
      bits+=6;
      if(bits>=8) {
        bits-=8;
        bytes[n++]=acc>>>bits;
        acc&=(1<<bits)-1;
      }
    }
    ok(acc===0 && n===size);
    return bytes;
  }
  function encode(bytes) {
    let s="";
    for(let i=0;i<bytes.length;i+=3) {
      const n=bytes[i]<<16 | bytes[i+1]<<8 | (bytes[i+2]||0);
      s+=alphabet[n>>>18]+alphabet[n>>>12&63]+
        (i+1<bytes.length?alphabet[n>>>6&63]:"=")+(i+2<bytes.length?alphabet[n&63]:"=");
    }
    return s;
  }
  function crc(bytes,start,end) {
    let c=-1;
    for(let i=start;i<end;i++) {
      c^=bytes[i];
      for(let k=0;k<8;k++) c=(c>>>1)^((c&1)?0xedb88320:0);
    }
    return (~c)>>>0;
  }
  function adler(bytes) {
    let a=1,b=0;
    for(const n of bytes) {a=(a+n)%65521;b=(b+a)%65521;}
    return (b<<16|a)>>>0;
  }
  function compressed(bytes) {
    ok(magic.every((n,i)=>bytes[i]===n));
    const view=new DataView(bytes.buffer);
    const data=new Uint8Array(bytes.length);
    let p=8,size=0,started=false;
    for(let i=0;i<1024;i++) {
      ok(p+12<=bytes.length);
      const len=view.getUint32(p),start=p+8,end=start+len;
      ok(end+4<=bytes.length && crc(bytes,p+4,end)===view.getUint32(end));
      const tag=String.fromCharCode(...bytes.subarray(p+4,start));
      p=end+4;
      if(!i) {
        ok(tag==="IHDR" && len===13 && view.getUint32(start)===512 &&
          view.getUint32(start+4)===512 && bytes[start+8]===8 && bytes[start+9]===6 &&
          !bytes[start+10] && !bytes[start+11] && !bytes[start+12]);
      } else if(tag==="IDAT") {
        started=true;
        data.set(bytes.subarray(start,end),size); size+=len;
      } else if(tag==="IEND") {
        ok(!len && size>=8 && p===bytes.length);
        return data.subarray(0,size);
      } else {
        // Discard ancillary metadata without interpreting or decompressing it.
        ok(!started && ["sRGB","gAMA","cHRM","pHYs","tEXt","iTXt","zTXt","iCCP","tIME"].includes(tag));
      }
    }
    throw Error("invalid_input");
  }

  // RFC 1950 / 1951. Bound input, blocks and output before decoding.
  function inflate(z) {
    ok((z[0]&15)===8 && z[0]<=120 && !(z[1]&32) && (256*z[0]+z[1])%31===0);
    const window=1<<(8+(z[0]>>>4));
    const end=(z.length-4)*8,raw=new Uint8Array(2049*512);
    let pos=16,used=0;
    function bits(n) {
      ok(pos+n<=end);
      const i=pos>>>3,word=z[i]|z[i+1]<<8|z[i+2]<<16;
      const value=word>>>(pos&7)&((1<<n)-1);
      pos+=n;
      return value;
    }
    function tree(lengths,kind) {
      const counts=new Uint16Array(16),symbols=[];
      for(const n of lengths) if(n) counts[n]++;
      let free=1;
      for(let n=1;n<=15;n++) {
        free=free*2-counts[n]; ok(free>=0);
        if(counts[n]) for(let i=0;i<lengths.length;i++) if(lengths[i]===n) symbols.push(i);
      }
      ok(!free || (kind!=="code" && symbols.length===1 && counts[1]===1) ||
         (kind==="distance" && !symbols.length));
      return () => {
        let code=0,base=0;
        for(let n=1;n<=15;n++) {
          code=code*2+bits(1);
          if(code<counts[n]) return symbols[base+code];
          code-=counts[n]; base+=counts[n];
        }
        throw Error("invalid_input");
      };
    }
    const fixed=[
      tree(Array.from({length:288},(_,i)=>i<144?8:i<256?9:i<280?7:8),"literal"),
      tree(Array(32).fill(5),"distance")
    ];
    function dynamic() {
      const nl=bits(5)+257,nd=bits(5)+1,nc=bits(4)+4;
      ok(nl<=286 && nd<=30);
      const order=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
      const code=Array(19).fill(0),lens=[];
      for(let i=0;i<nc;i++) code[order[i]]=bits(3);
      const read=tree(code,"code");
      while(lens.length<nl+nd) {
        const c=read();
        if(c<=15) lens.push(c);
        else {
          ok(c!==16 || lens.length>0);
          const count=c===16?bits(2)+3:c===17?bits(3)+3:bits(7)+11;
          ok(lens.length+count<=nl+nd);
          const value=c===16?lens[lens.length-1]:0;
          for(let k=0;k<count;k++) lens.push(value);
        }
      }
      ok(lens[256]>0);
      return [tree(lens.slice(0,nl),"literal"),tree(lens.slice(nl),"distance")];
    }
    const lengths=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    let last=0,blocks=0;
    while(!last) {
      ok(++blocks<=2048);
      last=bits(1);
      const mode=bits(2);
      ok(mode!==3);
      if(!mode) {
        pos=(pos+7)&~7;
        const n=bits(16);
        ok((n^bits(16))===65535 && used+n<=raw.length && pos+8*n<=end);
        raw.set(z.subarray(pos/8,pos/8+n),used);
        pos+=8*n;used+=n;
        continue;
      }
      const [literal,distance]=mode===1?fixed:dynamic();
      for(;;) {
        const c=literal();
        if(c===256) break;
        if(c<256) {ok(used<raw.length);raw[used++]=c;continue;}
        ok(c<=285);
        const i=c-257,n=lengths[i]+bits(i<8||i===28?0:(i>>>2)-1);
        const d=distance();
        ok(d<30);
        const extra=(d>>>1)-1;
        const back=d<4?d+1:1+((2+(d&1))<<extra)+bits(extra);
        ok(back<=used && back<=window && used+n<=raw.length);
        for(let k=0;k<n;k++) {raw[used]=raw[used-back];used++;}
      }
    }
    ok(Math.ceil(pos/8)===z.length-4 && used===raw.length &&
       adler(raw)===new DataView(z.buffer).getUint32(z.length-4));
    return raw;
  }
  function thumbnail(raw) {
    // Reconstruct filters and box-average opaque pixels. Never copy hidden RGB.
    const sums=new Uint32Array(48*48*3),counts=new Uint16Array(48*48);
    for(let y=0;y<512;y++) {
      const f=raw[y*2049]; ok(f<=4);
      for(let x=0;x<512;x++) {
        const p=y*2049+1+x*4;
        for(let i=p;i<p+4;i++) {
          const a=x?raw[i-4]:0,b=y?raw[i-2049]:0,c=x&&y?raw[i-2053]:0;
          const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
          const pred=pa<=pb&&pa<=pc?a:pb<=pc?b:c;
          raw[i]+=f===0?0:f===1?a:f===2?b:f===3?(a+b)>>>1:pred;
        }
        const idx=(y*48>>>9)*48+(x*48>>>9),alpha=raw[p+3];
        counts[idx]++;
        for(let k=0;k<3;k++) sums[3*idx+k]+=raw[p+k]*alpha+255*(255-alpha);
      }
    }
    const rgb=new Uint8Array(145*48);
    for(let i=0;i<sums.length;i++) rgb[1+i+Math.floor(i/144)]=
      Math.round(sums[i]/(255*counts[Math.floor(i/3)]));
    return rgb;
  }
  function png(rgb) {
    // Single uncompressed DEFLATE block. Output size is fixed, independent of content.
    const n=rgb.length,z=new Uint8Array(n+11);
    z.set([120,1,1,n,n>>>8,~n,(~n)>>>8]); z.set(rgb,7);
    new DataView(z.buffer).setUint32(n+7,adler(rgb));
    const out=new Uint8Array(57+z.length),view=new DataView(out.buffer);
    out.set(magic);
    let p=8;
    function chunk(type,data) {
      view.setUint32(p,data.length);
      for(let i=0;i<4;i++) out[p+4+i]=type.charCodeAt(i);
      out.set(data,p+8);
      view.setUint32(p+8+data.length,crc(out,p+4,p+8+data.length)); p+=12+data.length;
    }
    chunk("IHDR",[0,0,0,48,0,0,0,48,8,2,0,0,0]);
    chunk("IDAT",z);
    chunk("IEND",[]);
    ok(p===7028 && p===out.length);
    return encode(out);
  }

  // The isolated V8 helper and Node use the same rules for a trusted self reply.
  // Only parse the bound primary tool's result, never chat text or a user object.
  function profileParts(reply) {
    function valid(obj) {
      return obj && typeof obj==="object" && !Array.isArray(obj) &&
        !obj.error && !obj.isError && !obj.is_error && obj.success!==false && obj.ok!==false;
    }
    if(!valid(reply)) throw Error("lookup_failed");
    const blocks=reply.content??[];
    if(!Array.isArray(blocks) || blocks.length>2) throw Error("invalid_blocks");
    const images=blocks.filter(b=>b?.type==="image");
    const texts=blocks.filter(b=>b?.type==="text");
    if(texts.length>1 || blocks.some(b=>!valid(b))) throw Error("invalid_blocks");
    let profile=reply.structuredContent??reply;
    if(!valid(profile) || (profile!==reply && ("name" in reply || "image" in reply)))
      throw Error("ambiguous_profile");
    const text=texts[0]?.text;
    if(texts.length && (typeof text!=="string" || text.length>16384)) throw Error("invalid_text");
    if(!Object.hasOwn(profile,"name")) {
      // One typed JSON object, optionally accompanied by one PNG in either order.
      if(profile!==reply || !text || images.length>1 || (images.length && images[0].mimeType!=="image/png") ||
         "image" in reply) throw Error("missing_profile");
      profile=JSON.parse(text);
      // JSON.parse silently drops duplicate fields, even when keys are escaped.
      // Count structural colons before and after parsing, ignoring string contents.
      const fields=s=>s.replace(/"(?:[^"\\]|\\.)*"/g,"").split(":").length;
      if(!valid(profile) || !Object.hasOwn(profile,"name") ||
         fields(text)!==fields(JSON.stringify(profile)) || profile.image!=null ||
         profile.images!=null || profile.avatar!=null) throw Error("ambiguous_profile");
    } else if(text && /^\s*[\[{]/.test(text)) {
      throw Error("ambiguous_profile");
    }
    const known=blocks.length===texts.length+images.length &&
      [reply,profile].every(p=>p.avatar==null && p.images==null && p.avatarRemoved!==true);
    if(profile.image!=null) images.push(profile.image);
    // Decide from absence of an asset before decoding. A failed conversion,
    // conflicting source or custom URL without bytes can never become a default.
    const explicit=typeof profile.avatar_type==="string" && /^default$/i.test(profile.avatar_type);
    // No pixels for this renderer. Keep appearance private and never
    // treat it as permission to replace a saved custom portrait.
    const interactive=Object.hasOwn(profile,"avatar_type") && profile.avatar_type==="rendered-interactive" &&
      Object.hasOwn(profile,"avatar_url") && profile.avatar_url===null &&
      Object.hasOwn(profile,"appearance") && profile.appearance!==null &&
      typeof profile.appearance==="object" && !Array.isArray(profile.appearance);
    const hint=/avatar|image|custom|photo|picture|portrait|thumbnail|asset|icon|url|uri$|^(src|data|bytes|file|resource|attachment|appearance)$/i;
    const hasHint=obj=>Object.keys(obj).some(k=>hint.test(k));
    const noAsset=known && !images.length && reply.content!==null && reply.structuredContent!==null &&
      (!texts.length || (profile!==reply && !reply.structuredContent && !hasHint(texts[0]))) &&
      (profile===reply || (!hasHint(reply) && !("content" in profile) && !("structuredContent" in profile))) &&
      Object.keys(profile).every(k=>!hint.test(k) ||
        (interactive && (k==="avatar_type" || k==="appearance")) ||
        (["avatar_type","image","avatar","images"].includes(k) && profile[k]===null) ||
        (k==="avatar_type" && explicit) || (k==="avatarRemoved" && profile[k]===false) ||
        (k==="avatar_url" && (profile[k]==null || typeof profile[k]==="string" && (!profile[k] || explicit))));
    return {name:profile.name,image:known && images.length===1 ? images[0] : undefined,
      defaultKind:noAsset ? (explicit?"explicit":"implicit") : undefined};
  }
  function allowDefault(status,kind,refresh) {
    return !!kind && (status.hasAvatar===false || status.hasAvatar===true &&
      (status.defaultAvatar===true || refresh && kind==="explicit"));
  }
  function unpack(reply) {
    ok(reply && !reply.isError && !reply.error);
    if(reply.structuredContent) return reply.structuredContent;
    if(!reply.content) return reply;
    ok(reply.content.length===1 && reply.content[0].type==="text");
    return JSON.parse(reply.content[0].text);
  }
  function valid(s) {
    return s && !s.error && !s.isError && s.origin===plan.origin && s.fingerprint===plan.fingerprint &&
      ["primary","manual","paused","unset"].includes(s.mode) && typeof s.active==="boolean" &&
      [s.revision,s.inviteRevision].every(v=>typeof v==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v));
  }
  const op=plan?.operation,check=op==="check",refresh=op==="refresh";
  if(plan?.actor!=="primary-dot" || plan.context!=="private-owner" ||
     !["check","install","upgrade","refresh"].includes(op)) return state("wrong_context");
  if(plan.approved!==true || (refresh && plan.replaceApproved!==true)) return state("approval_needed");
  if(typeof self!=="function") return state(check?"lookup_unavailable":"missing_binding");
  let before;
  if(!check) {
    if(typeof site?.profile_status!=="function" || typeof site?.sync_dot_profile!=="function")
      return state("missing_binding");
    try {
      const origin=plan.origin;
      ok(typeof origin==="string" && origin.length<=150 && /^https:\/\/[a-z0-9.-]+$/.test(origin));
      const labels=origin.slice(8).split(".");
      ok(labels.length===4 && labels[2]==="chatgpt" && labels[3]==="site" &&
        labels.slice(0,2).every(s=>s.length<=63 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s)));
      ok(typeof plan.fingerprint==="string" && /^[a-f0-9]{64}$/.test(plan.fingerprint));
      before=unpack(await site.profile_status({}));
      ok(valid(before));
      if(!refresh && before.mode==="paused") return state("paused");
      if(!refresh && before.mode==="manual") return state("keep_manual");
    } catch { return state("check_site"); }
  }
  // Never parse profile identity from prose, follow an avatar URL or expose a tool error.
  let name,avatar,defaultKind;
  try {
    const profile=profileParts(await self({include_image:true}));
    name=profile.name;
    defaultKind=profile.defaultKind;
    ok(typeof name==="string" && name.length>0 && name.length<=48 && name===name.trim() &&
      !/[\p{Cc}\p{Cs}\u200b\u200e\u200f\u061c\ufeff\u202a-\u202e\u2066-\u2069<>:@/?#\\=]|\S\.\S|[0-9a-f]{24}/iu.test(name));
    const block=profile.image;
    if(block?.type==="image" && block.mimeType==="image/png") {
      try {avatar=png(thumbnail(inflate(compressed(decode(block.data)))));} catch {}
    }
  } catch {return state("profile_unavailable");}
  if(check) return state(defaultKind?"default_avatar_ready":avatar?"name_and_avatar_ready":"name_only");
  if(!avatar && !allowDefault(before,defaultKind,refresh)) return state("avatar_required");
  try {
    const saved=unpack(await site.sync_dot_profile({
      origin:before.origin,fingerprint:before.fingerprint,revision:before.revision,
      inviteRevision:before.inviteRevision,intent:refresh?"refresh":"setup",
      name,...(avatar?{appearance:"png",avatar}:{appearance:"default"})
    }));
    const after=unpack(await site.profile_status({}));
    ok(saved?.saved===true && !saved.error && !saved.isError && valid(after) &&
      after.revision===saved.revision && after.mode==="primary" && after.configured===true &&
      (avatar?after.defaultAvatar!==true:after.defaultAvatar===true) &&
      after.hasAvatar===true && saved.hasAvatar===true && before.active===after.active &&
      before.inviteRevision===after.inviteRevision);
    return {state:"synced",changed:saved.changed===true,hasAvatar:true};
  } catch {return state("check_status");}
}
