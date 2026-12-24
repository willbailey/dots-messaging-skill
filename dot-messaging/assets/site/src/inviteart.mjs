// Public only on the current invitation preview route. Render from the small
// sanitized, opaque copy. Never decode an original upload or a remote URL.
import {pngParse,pngInflate,pngUnfilter,pngEncode} from "./png.mjs";
import {check} from "./security.mjs";

export async function inviteArtwork(icon) {
  const {width:w,height:h,channels,data}=pngParse(icon);
  check(channels===3 && w<=120 && h<=120,"invite_unavailable",404);
  const stride=1+w*3, rows=new Uint8Array(h*stride);
  let n=0;
  await pngInflate(data,rows.length,block=>{rows.set(block,n); n+=block.length;});
  for(let j=0;j<h;j++){
    const line=rows.subarray(j*stride,(j+1)*stride);
    pngUnfilter(line,j===0?new Uint8Array(stride):rows.subarray((j-1)*stride,j*stride),3);
  }

  // The title is real text in the preview metadata, so all scripts and
  // languages are supported. Render only the portrait in the image.
  const W=1200,H=630,D=352,scale=Math.min(w,h)/D;
  const out=new Uint8Array(H*(3*W+1));
  const unit=t=>Math.max(0,Math.min(1,t));
  const blend=(a,b,t)=>a+(b-a)*t;
  for(let y=0;y<H;y++){
    const offset=y*(W*3+1)+1;
    const base=248-Math.round(12*y/H);
    out.fill(base,offset,offset+3*W);
    const dy=y+.5-H/2;
    if(Math.abs(dy)>239)continue;
    for(let x=W/2-235;x<W/2+235;x++){
      const dx=x+.5-W/2,r=Math.sqrt(dx*dx+dy*dy);
      const shadow=Math.max(0,1-Math.abs(Math.sqrt(dx*dx+(dy-14)*(dy-14))-D/2)/52);
      const ring=blend(base-21*shadow*shadow,255,unit(D/2+8-r));
      const coverage=unit(D/2+.5-r);
      const pos=offset+3*x;
      if(!coverage){out.fill(Math.round(ring),pos,pos+3);continue;}
      const ix=Math.min(w-1,Math.max(0,dx*scale+(w-1)/2));
      const iy=Math.min(h-1,Math.max(0,dy*scale+(h-1)/2));
      const left=Math.floor(ix),top=Math.floor(iy);
      const a=top*stride+1+3*left,b=a+(left+1<w?3:0),step=top+1<h?stride:0;
      for(let c=0;c<3;c++){
        const first=blend(rows[a+c],rows[b+c],ix-left);
        const second=blend(rows[a+step+c],rows[b+step+c],ix-left);
        out[pos+c]=Math.round(blend(ring,blend(first,second,iy-top),coverage));
      }
    }
  }
  return pngEncode(W,H,out);
}
