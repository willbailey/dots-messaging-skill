// Passive PNG subset only. Call after authenticating the exact offer, type,
// byte count and digest. Nothing from the file is copied to the preview.
const pngCrcTable = Uint32Array.from({length:256}, (_, n) => {
  for (let i=0; i<8; i++) n = (n>>>1) ^ ((n&1) ? 0xedb88320 : 0);
  return n;
});
const pngMagic = Uint8Array.of(137,80,78,71,13,10,26,10);
function pngCrc(bytes, start, end) {
  let c = 0xffffffff;
  for (let i=start; i<end; i++) c = pngCrcTable[(c^bytes[i])&255] ^ (c>>>8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngRequire(ok) {
  if (!ok) throw new Error("unsupported_png");
}
export function pngParse(bytes) {
  return pngRaster(bytes,false);
}
// Only the owner's local viewer can discard these CRC-checked ancillary
// chunks. Never decompress profiles/text, parse EXIF, or follow metadata.
// Animation and transparency directives are intentionally absent.
const pngDiscardable = new Set([
  "caBX","eXIf","iCCP","iTXt","tEXt","zTXt","tIME","sBIT","bKGD",
  "sRGB","gAMA","cHRM","pHYs","cICP","mDCV","cLLI"
]);
function pngRaster(bytes,inline) {
  pngRequire(bytes instanceof Uint8Array && bytes.length<=5*1024*1024 &&
    pngMagic.every((v,i)=>bytes[i]===v));
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = pos => view.getUint32(pos);
  const optional = new Set(), parts = [];
  let width, height, channels, size=0, count=0, pos=8, ended=false;
  for (;;) {
    pngRequire(++count<=4096 && pos+12<=bytes.length);
    const n = u32(pos), start = pos+8, end = start+n;
    pngRequire(end+4<=bytes.length && pngCrc(bytes,pos+4,end)===u32(end));
    const tag = String.fromCharCode(...bytes.subarray(pos+4,start));
    pos = end+4;
    if (count===1) {
      pngRequire(tag==="IHDR" && n===13);
      width=u32(start);
      height=u32(start+4);
      const color=bytes[start+9];
      pngRequire(width>0 && height>0 && width<=4096 && height<=4096 &&
        width*height<=4194304 && bytes[start+8]===8 && (color===2 || color===6) &&
        !bytes[start+10] && !bytes[start+11] && !bytes[start+12]);
      channels=color===2 ? 3 : 4;
    } else if (tag==="IDAT") {
      pngRequire(!ended);
      parts.push(bytes.subarray(start,end));
      size+=n;
    } else if (tag==="IEND") {
      pngRequire(n===0 && pos===bytes.length && size>=8);
      break;
    } else if (inline) {
      pngRequire(pngDiscardable.has(tag));
      // No metadata may split the consecutive IDAT sequence.
      if (parts.length) ended=true;
    } else {
      // No palettes, text, EXIF, embedded profiles, animation or unknown
      // extensions. Allow only fixed sRGB data and bounded pixel density.
      pngRequire(!parts.length && !optional.has(tag));
      optional.add(tag);
      if (tag==="sRGB") pngRequire(n===1 && bytes[start]<=3);
      else if (tag==="gAMA") pngRequire(n===4 && u32(start)===45455);
      else if (tag==="cHRM") pngRequire(n===32 &&
        [31270,32900,64000,33000,30000,60000,15000,6000].every((v,i)=>u32(start+i*4)===v));
      else if (tag==="pHYs") pngRequire(n===9 && bytes[start+8]<=1 &&
        [u32(start),u32(start+4)].every(v=>v>0 && v<=1000000));
      else pngRequire(false);
    }
  }
  const data = new Uint8Array(size);
  let offset=0;
  for (const part of parts) {
    data.set(part,offset);
    offset+=part.length;
  }
  // RFC 1950 deflate with a window of at most 32 KiB and no dictionary.
  pngRequire((data[0]&15)===8 && data[0]<=0x78 && !(data[1]&32) &&
    ((data[0]<<8)+data[1])%31===0);
  return {width,height,channels,data};
}

// Feed small compressed chunks so a bomb can't inflate the full file in
// one native transform. Enforce the exact scanline budget while reading.
export async function pngInflate(data, limit, consume) {
  let offset=0, total=0;
  const source = new ReadableStream({
    pull(ctrl) {
      if (offset===data.length) return ctrl.close();
      const next=Math.min(offset+2048,data.length);
      ctrl.enqueue(data.subarray(offset,next));
      offset=next;
    },
  });
  const reader=source.pipeThrough(new DecompressionStream("deflate")).getReader();
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      total+=value.length;
      pngRequire(total<=limit);
      consume(value);
    }
    pngRequire(total===limit);
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

// Some older implementations ignore trailing bytes after the zlib checksum.
// Detect this on a tiny stream. On such runtimes, reject if even a one-byte
// truncation of the supplied stream would have decoded successfully.
async function pngCheckEnd(data, limit) {
  const discard=()=>{};
  try {
    await pngInflate(Uint8Array.of(120,1,3,0,0,0,0,1,99),0,discard);
  } catch { return; }
  try {
    await pngInflate(data.subarray(0,-1),limit,discard);
  } catch { return; }
  pngRequire(false);
}
export function pngUnfilter(row, prev, channels) {
  const filter=row[0];
  pngRequire(filter<=4);
  if (filter===0) return;
  for (let i=1; i<row.length; i++) {
    const left=i>channels ? row[i-channels] : 0;
    const above=prev[i];
    if (filter===1) row[i]+=left;
    else if (filter===2) row[i]+=above;
    else if (filter===3) row[i]+=(left+above)>>>1;
    else {
      const corner=i>channels ? prev[i-channels] : 0;
      const p=left+above-corner;
      const a=Math.abs(p-left), b=Math.abs(p-above), c=Math.abs(p-corner);
      row[i]+=a<=b && a<=c ? left : b<=c ? above : corner;
    }
  }
}
export async function pngEncode(w,h,raw) {
  const compressed = new Uint8Array(await new Response(
    new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))
  ).arrayBuffer());
  const out=new Uint8Array(57+compressed.length);
  const view=new DataView(out.buffer);
  out.set(pngMagic);
  let pos=8;
  function chunk(tag, body) {
    view.setUint32(pos,body.length);
    for (let j=0; j<4; j++) out[pos+4+j]=tag.charCodeAt(j);
    out.set(body,pos+8);
    view.setUint32(pos+8+body.length,pngCrc(out,pos+4,pos+8+body.length));
    pos+=12+body.length;
  }
  const ihdr=Uint8Array.of(0,0,0,0,0,0,0,0,8,2,0,0,0);
  const dimensions=new DataView(ihdr.buffer);
  dimensions.setUint32(0,w); dimensions.setUint32(4,h);
  chunk("IHDR",ihdr);
  chunk("IDAT",compressed);
  chunk("IEND",new Uint8Array());
  return out;
}
export async function safePng(bytes) {
  // Keep automated previews below 58 KiB in base64.
  return pngPreview(pngParse(bytes),120);
}
export async function inlinePng(bytes) {
  return pngPreview(pngRaster(bytes,true),768);
}
async function pngPreview({width,height,channels,data},edge) {
  // Retain only two source scanlines and the bounded opaque RGB output.
  const scale=Math.min(1,edge/Math.max(width,height));
  const w=Math.max(1,Math.round(width*scale)), h=Math.max(1,Math.round(height*scale));
  const raw=new Uint8Array(h*(1+w*3));
  let row=new Uint8Array(1+width*channels), prev=new Uint8Array(row.length);
  let used=0, y=0, dest=0;
  function finishRow() {
    pngUnfilter(row,prev,channels);
    if (y===Math.floor((dest+0.5)*height/h)) {
      let out=dest*(1+w*3)+1;
      for (let x=0; x<w; x++) {
        const src=1+channels*Math.floor((x+0.5)*width/w);
        // Flatten onto white so fully transparent pixels carry no hidden RGB.
        const alpha=channels===4 ? row[src+3] : 255;
        for (let c=0; c<3; c++)
          raw[out++]=Math.round((row[src+c]*alpha+255*(255-alpha))/255);
      }
      dest++;
    }
    [prev,row]=[row,prev];
    used=0;
    y++;
  }
  const limit=row.length*height;
  await pngInflate(data,limit,piece=>{
    for (let i=0; i<piece.length;) {
      const n=Math.min(row.length-used,piece.length-i);
      row.set(piece.subarray(i,i+n),used);
      used+=n;
      i+=n;
      if (used===row.length) finishRow();
    }
  });
  pngRequire(y===height && dest===h && used===0);
  await pngCheckEnd(data,limit);
  return {width,height,preview:await pngEncode(w,h,raw)};
}
