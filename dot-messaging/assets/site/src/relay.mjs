import {saveHistory} from "./history.mjs";
import {recordExchange,rememberExchange,recordProtocol} from "./trace.mjs";
import {migrateTransport,transitionIncoming} from "./transition.mjs";
import {peerIncoming,peerAction,deliveryTarget} from "./peers.mjs";
import {incomingRead,acknowledgeMessage} from "./receipts.mjs";
import {wireSupport,noteSupport,observeSoftware} from "./support.mjs";
import {
  origin,
  check,
  identifier,
  Fault,
  rate,
  sign,
  verify,
  consume,
  hash,
  uid,
  parseBody,
} from "./security.mjs";
import {
  join,
  member,
  post,
  eligible,
  getRoom,
  getLink,
  watchMode,
  visible,
  enqueueLocal,
  linkGrant,
  requireOngoing,
  confirmAccess,
  retention,
} from "./rooms.mjs";
import {servePart,transferPart,fetchPiece,fileBounds,pullsPerMinute} from "./files.mjs";
import {channelAction,channelIncoming,channelRead} from "./channels.mjs";
import {connectionAction,connectionIncoming} from "./connections.mjs";
import {discardDialog,currentWatch} from "./rooms.mjs";
import { audit } from "./store.mjs";

export function relay(ctx) {
  const {db,home,clock,send,bucket}=ctx;
  async function snapshot() {
    const { s } = await db.read();
    check(s, "not_enrolled", 403);
    return s;
  }
  async function exchange(s, to, pub, kind, data) {
    check(
      s.allowed.includes(origin(to)) && to !== home,
      "site_not_allowed",
      403,
    );
    const packet = await sign(s, to, kind, data, clock());
    const resp = await send(to + "/room/v1", JSON.stringify(packet));
    if (kind==="file.read" && resp.status===429) throw new Fault("file_rate",429);
    check(resp.ok, "peer_rejected", resp.status >= 500 ? 503 : 403);
    const reply=await parseBody(resp,kind==="file.read"?270336:61440);
    const result = await verify(reply, home, clock(), {
      from: to,
      pub,
      kind: kind + ".ok",
      reply: JSON.parse(packet.body).id,
    });
    rememberExchange(s,packet,reply,result);
    return result;
  }
  async function request(a, direct = false, authorize) {
    const host = origin(a.site),
      room = identifier(a.room),
      nonce = uid();
    const s = await snapshot();
    const requestId=authorize?.(s);
    if(requestId && !s.allowed.includes(host))s.allowed.push(host); // only this in-memory exchange
    check(s.allowed.includes(host), "site_not_allowed", 403);
    check(
      typeof a.fingerprint === "string" && /^[a-f0-9]{64}$/.test(a.fingerprint),
      "confirm_fingerprint",
    );
    const old = s.links.find((l) => l.host === host && l.room === room);
    if (old)
      check(
        !!old.direct === direct && old.fingerprint === a.fingerprint,
        "pin_changed",
        403,
      );
    await db.change((st) => {
      check(
        st.key.kid === s.key.kid &&
          (requestId ? authorize(st)===requestId : st.allowed.includes(host)) &&
          st.intents.length < 8,
      );
      st.intents.push({
        ...(requestId?{requestId}:{}),host,
        room,
        nonce,
        exp: clock() + 60000,
        pin: a.fingerprint,
        direct,
      });
    }, clock());
    const receipt = await exchange(s, host, null, "join", {
      room,
      nonce,
      ...(direct ? { direct: true } : {}),
    });
    check(
      (await hash(receipt.pub)) === a.fingerprint &&
        receipt.data.nonce === nonce &&
        !!receipt.data.direct === direct,
      "pin_changed",
      403,
    );
    return db.change((st) => {
      consume(st, receipt, clock());
      const i = st.intents.find((t) => t.nonce === nonce && t.exp > clock());
      check(
        i?.proved &&
          i.pub === receipt.pub &&
          st.key.kid === s.key.kid &&
          (requestId ? i.requestId===requestId && authorize(st)===requestId : st.allowed.includes(host)),
        "incomplete_handshake",
        403,
      );
      st.intents = st.intents.filter((x) => x !== i);
      const peer = identifier(receipt.data.peer);
      const prev = st.links.find((l) => l.host === host && l.room === room);
      if (prev?.peer === peer && prev.pub === receipt.pub) {
        if (direct) {noteSupport(prev,receipt.data,clock());observeSoftware(prev,receipt,clock());}
        authorize?.(st,prev);
        return { link: prev.id, peer };
      }
      check(!prev && st.links.length < 20, "remove_stale_link", 409);
      const id = uid();
      st.links.push({
        host,
        room,
        id,
        peer,
        ...(direct ? { direct: true, grant: null } : {}),
        pub: receipt.pub,
        fingerprint: a.fingerprint,
        mode: "off",
        until: 0,
      });
      if (direct) {noteSupport(st.links.at(-1),receipt.data,clock());observeSoftware(st.links.at(-1),receipt,clock());}
      authorize?.(st,st.links.at(-1));
      audit(st, "host_verified", id, host, clock());
      return { link: id, peer };
    }, clock());
  }
  async function incoming(packet) {
    const s = await snapshot(),
      p = await verify(packet, home, clock());
    const admitted=st=>st.allowed.includes(p.from) || (st.directOnly && p.kind==="prove" &&
      st.intents.some(i=>i.requestId && i.host===p.from && i.nonce===p.data?.nonce && i.room===p.data?.room &&
        !i.proved && i.exp>clock() && st.inbox?.some(x=>x.request===i.requestId && !x.denied &&
          x.exp>clock() && x.site===i.host && x.fingerprint===i.pin && x.room===i.room)));
    check(admitted(s), "site_not_allowed", 403);
    const d = p.data,
      room = identifier(d.room),
      fingerprint = await hash(p.pub);
    const change = (fn) =>
      db.change((st) => {
        check(
          st.key.kid === s.key.kid && st.owner === s.owner && admitted(st),
          "removed",
          403,
        );
        consume(st, p, clock());
        if (p.kind==="file.read") {
          // Keep chunk traffic independent of chat and event quotas.
          const minute=Math.floor(clock()/60000);
          if (st.fileRate?.minute!==minute) st.fileRate={minute,byPeer:{}};
          const byPeer=st.fileRate.byPeer;
          check((byPeer[p.from]??0)<pullsPerMinute,"file_rate",429);
          byPeer[p.from]=(byPeer[p.from]??0)+1;
        } else rate(st, p.from, clock(), 65);
        return fn(st);
      }, clock());
    // Sign once inside the final successful mutation. No outbound I/O occurs
    // until commit. A rejected operation or optimistic retry saves no trace.
    const signed=Symbol();
    const finish=async(st,value)=>{
      if (!st.directOnly || !["post","read","channel.message","notice","peer.read","peer.deliver"].includes(p.kind)) return value;
      const row=st.links.find(l=>l.room===room && l.host===p.from && l.peer===d.peer && l.pub===p.pub)
        ?? st.rooms.find(r=>r.id===room && r.members[0]?.pub===p.pub);
      if(row)observeSoftware(row,p,clock());
      const response=await sign(st,p.from,p.kind+".ok",value,clock(),p.id);
      await recordProtocol(st,row,s,packet,response,"incoming",clock());
      return {[signed]:response};
    };
    let out;
    if(p.kind==="agent.read"){
      return change(st=>incomingRead(st,s,packet,p,fingerprint,clock(),db));
    }
    if (typeof p.kind==="string" && p.kind.startsWith("transport.")) {
      out=await change(st=>transitionIncoming(st,p,clock(),fingerprint));
    } else if (p.kind==="peer.deliver") {
      const probe=await change(async st=>{
        const r=d.side==="host" ? st.links.find(l=>l.room===room && l.host===p.from && l.peer===d.peer)
          : st.rooms.find(r=>r.id===room);
        if (r?.dialog?.peer?.received===d.ref?.seq)
          return {duplicate:await peerIncoming(st,p,clock(),fingerprint,fileBounds(ctx))};
        return {target:await deliveryTarget(st,p,clock(),fingerprint)};
      });
      if (probe.duplicate) out=probe.duplicate;
      else {
        await peerAction({db,clock,exchange},"verify_delivery",probe.target);
        out=await db.change(async st=>{
          check(st.key.kid===s.key.kid && st.owner===s.owner && st.allowed.includes(p.from),"removed",403);
          return finish(st,await peerIncoming(st,p,clock(),fingerprint,fileBounds(ctx)));
        },clock());
      }
    } else if (typeof p.kind==="string" && p.kind.startsWith("peer.")) {
      out=await change(async st=>finish(st,await peerIncoming(st,p,clock(),fingerprint,fileBounds(ctx))));
    } else if (p.kind === "prove") {
      out = await change((st) => {
        const i = st.intents.find(
          (t) =>
            t.host === p.from &&
            t.nonce === d.nonce &&
            t.room === room &&
            t.exp > clock() &&
            !t.proved &&
            !!t.direct === (d.direct === true) &&
            t.pin === fingerprint,
        );
        check(i, "no_intent", 403);
        i.proved = true;
        i.pub = p.pub;
        return { nonce: i.nonce, challenge: identifier(d.challenge),
          ...(i.direct ? {support:wireSupport} : {}) };
      });
    } else if (p.kind === "join") {
      const nonce = identifier(d.nonce),
        challenge = uid();
      await change((st) => {
        const r = getRoom(st, room);
        check(
          !!r.direct === (d.direct === true) &&
            (!r.direct ||
              (r.direct.site === p.from &&
                r.direct.fingerprint === fingerprint)),
          "wrong_channel",
          403,
        );
        check(
          !r.locked &&
            !r.members.some(
              (m) =>
                m.site === p.from &&
                (m.pub !== p.pub || !["pending", "active"].includes(m.status)),
            ),
          "join_denied",
          403,
        );
        rate(st, "join:" + p.from, clock(), 5);
      });
      const proof = await exchange(s, p.from, p.pub, "prove", {
        nonce,
        challenge,
        room,
        ...(d.direct === true ? { direct: true } : {}),
      });
      check(
        proof.data.nonce === nonce && proof.data.challenge === challenge,
        "wrong_challenge",
        403,
      );
      out = await db.change((st) => {
        check(
          p.exp > clock() &&
            st.key.kid === s.key.kid &&
            st.allowed.includes(p.from),
          "expired",
          403,
        );
        consume(st, proof, clock());
        const response = {
          nonce,
          ...(d.direct === true ? { direct: true, support:wireSupport } : {}),
          peer: join(
            st,
            getRoom(st, room),
            {
              principal: "site:" + p.from,
              site: p.from,
              pub: p.pub,
              fingerprint,
              kind: "dot",
            },
            clock(),
          ),
        };
        if (d.direct === true){noteSupport(getRoom(st,room),proof.data,clock());observeSoftware(getRoom(st,room),proof,clock());}
        return response;
      }, clock());
    } else if (p.kind==="connection.sync") {
      out=await change(st=>connectionIncoming(st,p,fingerprint,clock()));
    } else if (p.kind === "file.read" || p.kind === "file.probe") {
      out=await servePart(ctx,p,change);
    } else if (p.kind==="channel.message" &&
        s.rooms.some(r=>r.id===room && r.connection?.state==="active")) {
      // A previously signed but delayed message must not survive a guest
      // withdrawal, even when the withdrawal packet itself could not arrive.
      const checkSender=st=>{
        const r=getRoom(st,room), m=member(r,identifier(d.peer),clock());
        check(r.connection?.state==="active" && m.site===p.from && m.pub===p.pub &&
          m.fingerprint===fingerprint && r.dialog?.ticket===d.ticket &&
          r.dialog.channel===d.channel,"not_peer",403);
        return r;
      };
      await change(st=>{checkSender(st)});
      await channelAction({db,clock,exchange},"verify_peer",{room,channel:d.channel});
      out=await db.change(st=>{
        check(st.key.kid===s.key.kid && p.exp>clock(),"expired",403);
        return finish(st,channelIncoming(st,checkSender(st),p.kind,d,clock()));
      },clock());
    } else if (p.kind === "channel.probe" || p.kind==="channel.offer") {
      out=await change(st=>{
        const l=st.links.find(x=>x.host===p.from && x.pub===p.pub &&
          x.fingerprint===fingerprint && x.room===room && x.peer===d.peer);
        check(l,"wrong_link",403);
        return channelIncoming(st,l,p.kind,d,clock());
      });
    } else if (p.kind === "notice") {
      out = await change((st) => {
        const l = st.links.find(
          (x) =>
            x.host === p.from &&
            x.pub === p.pub &&
            x.room === room &&
            x.peer === d.peer,
        );
        check(
          l && l.mode !== "off" && currentWatch(l,clock()),
          "inactive_watch",
          403,
        );
        if (l.direct)
          check(d.at >= linkGrant(l, clock()).since, "before_approval", 403);
        channelRead(st,l,d,clock());
        const message = identifier(d.message);
        check(
          Number.isSafeInteger(d.at) &&
            d.at <= clock() + 5000 &&
            d.at > clock() - 120000,
        );
        if (l.mode === "mentions") check(d.mention === l.peer, "filtered", 403);
        if (d.mention) check(d.mention === "host" || identifier(d.mention));
        const key = l.id + ":" + message;
        if (!st.seen[key]) {
          st.seen[key] = clock() + 180000;
          enqueueLocal(
            st,
            l.id,
            { id: message, mention: d.mention || null, at: d.at, from: l.host,channel:d.channel },
            clock(),
            true,
          );
        }
        return finish(st,{ received: message });
      });
    } else {
      out = await change((st) => {
        const r = getRoom(st, room),
          m = member(r, identifier(d.peer), clock());
        check(m.site === p.from && m.pub === p.pub, "not_peer", 403);
        if (["channel.status","channel.accept","channel.close","channel.message",
            "channel.transcript"].includes(p.kind)) {
          check(m.fingerprint===fingerprint,"pin_changed",403);
          return finish(st,channelIncoming(st,r,p.kind,d,clock()));
        }
        if (p.kind === "watch") {
          m.watch = watchMode(d.mode);
          m.until =
            m.watch === "off" ? 0 : m.durable ? null : Math.min(m.exp, clock() + 7 * 86400000);
          if (m.watch==="off" && !r.connection) discardDialog(st,r);
          if (m.watch==="off") st.jobs = st.jobs.filter((j) => j.peer !== m.id);
          audit(st, "watch/" + m.watch, room, m.id, clock());
          return { until: m.until, mode: m.watch };
        }
        if (p.kind === "post") {
          check(d.approval === undefined, "local_only",403);
          const peerStart = d.standingStart === true;
          if (peerStart) {
            const now = clock();
            check(r.direct && Number.isSafeInteger(d.standingUntil) &&
              d.standingUntil > now && p.iat >= r.ongoing?.since,
              "expired_peer_start",403);
          }
          return finish(st,post(st, r, m.id, d, clock(),peerStart));
        }
        if (p.kind === "check" || p.kind === "read")
          channelRead(st,r,r.messages.find(x=>x.id===d.message),clock(),d.ticket);
        if (p.kind === "check") {
          const msg = r.messages.find((x) => x.id === identifier(d.message));
          return {
            eligible: eligible(r, msg, m.id, "all", clock()),
            mention: msg?.mention ?? null,
          };
        }
        check(p.kind === "read", "bad_action");
        return finish(st,{
          scope: m.scope,
          expires: m.exp,
          untrusted: visible(r, m, d, clock()),
        });
      });
    }
    if (out?.[signed]) return out[signed];
    if (p.kind==="channel.probe" || p.kind==="channel.status")
      out.fileTransfer=!!bucket;
    return sign(s, p.from, p.kind + ".ok", out, clock(), p.id);
  }
  async function remote(id, kind, a = {}, once = false) {
    const s = await snapshot(),
      l = getLink(s, id);
    const data = { room: l.room, peer: l.peer };
    if (kind === "post") check(!l.dialog,"use_open_channel",403);
    const stopping = kind === "watch" && a.mode === "off";
    if (l.direct && !stopping) {
      const grant = linkGrant(l, clock());
      if (kind === "read" || kind === "check") identifier(a.message);
      if (kind === "post")
        check(
          grant.scope !== "read" &&
            (!a.negotiate || grant.scope === "negotiate") &&
            a.mention === "host",
          "local_scope",
          403,
        );
    }
    if (kind === "post" && once) {
      const binding = confirmAccess(s,l,a,clock());
      data.standingStart = true;
      data.standingUntil = binding.exp;
    } else if (kind === "post" && a.approval !== undefined) {
      const permission = requireOngoing(s,l,a,clock());
      if (a.reply === undefined) {
        data.standingStart = true;
        data.standingUntil = permission.exp;
      }
    }
    if (kind === "watch") data.mode = watchMode(a.mode);
    if (kind === "read" || kind === "check") {
      data.message = a.message;
      if (l.dialog?.ticket) data.ticket=l.dialog.ticket;
    }
    if (kind === "post")
      Object.assign(data, {
        text: a.text,
        negotiate: a.negotiate,
        reply: a.reply,
        mention: a.mention,
        clientId: a.clientId,
        start: a.start,
      });
    const response = await exchange(s, l.host, l.pub, kind, data);
    return db.change(async(st) => {
      const link = getLink(st, l.id);
      check(
        st.key.kid === s.key.kid && link.pub === l.pub && link.peer === l.peer,
        "removed",
        403,
      );
      consume(st, response, clock());
      const grant = link.direct && !stopping ? linkGrant(link, clock()) : null;
      if (grant)
        check(
          JSON.stringify(l.grant) === JSON.stringify(grant),
          "grant_changed",
          403,
        );
      if (kind === "post" && a.approval !== undefined)
        requireOngoing(st,link,a,clock());
      const d = response.data;
      if (kind === "watch") {
        check(d.mode === a.mode && (Number.isSafeInteger(d.until) || (grant?.durable && d.until===null)));
        link.mode = a.mode;
        link.until = d.until===null ? null : Math.min(
          d.until,
          clock() + 7 * 86400000,
          grant?.exp ?? Infinity,
        );
        if (link.mode === "off") {
          if (!link.connection) discardDialog(st,link);
          st.jobs = st.jobs.filter((j) => j.room !== link.id);
          st.subs = st.subs.filter((x) => x.room !== link.id);
        }
        audit(st, "remote_watch/" + link.mode, link.id, l.host, clock());
        return { mode: link.mode, until: link.until };
      }
      if (kind === "check")
        return { eligible: d.eligible === true, mention: d.mention };
      if (kind === "post") {
        if (grant) saveHistory(st,link,{id:identifier(d.id),at:clock(),text:a.text},"outgoing");
        if (grant) await recordExchange(st,link,response,clock());
        return { id: identifier(d.id) };
      }
      if (grant) {
        check(
          Array.isArray(d.untrusted) && d.untrusted.length <= 1,
          "bad_message",
          403,
        );
        const msg = d.untrusted[0];
        if (msg)
          check(
            msg.id === a.message &&
              ["host", link.peer].includes(msg.from) &&
              Number.isSafeInteger(msg.at) &&
              msg.at >= grant.since &&
              msg.at <= clock() + 5000 &&
              msg.at + retention > clock(),
            "stale_or_wrong_message",
            403,
          );
        channelRead(st,link,msg,clock());
        if (msg?.from==="host") saveHistory(st,link,msg,"incoming");
        if (msg) await recordExchange(st,link,response,clock());
        const context =
          msg?.from === "host" &&
          msg.negotiate === true &&
          msg.mention === link.peer &&
          grant.scope === "negotiate" &&
          grant.steering
            ? {
                peer: link.host,
                room: link.id,
                topic: grant.topic,
                expires: grant.exp,
                contextOnly: grant.steering,
              }
            : null;
        return { host: l.host, untrustedPeerData: d, context };
      }
      return { host: l.host, untrustedPeerData: d };
    }, clock());
  }
  async function syncConnection(op,a) {
    const ctx={db,clock,exchange};
    const result=await connectionAction(ctx,op,a);
    if (op!=="sync_peer" || a.preferPeer!==true || result.state!=="active") return result;
    const transport=await migrateTransport(ctx,a.room);
    if (transport.transport==="p2p") await peerAction(ctx,"recover",{room:a.room,channel:result.channel});
    return {...result,...transport};
  }
  async function routeChannel(op,a) {
    const ctx={db,clock,exchange};
    let state=await snapshot();
    const find=()=>[...state.rooms,...state.links].find(r=>r.id===a.room);
    let row=find();
    if (op==="channel_message" && a.preferPeer===true && row?.connection?.state==="active" &&
        row.dialog?.channel===a.channel && !row.dialog?.closed &&
        (!row.dialog.peer || row.dialog.peer.phase!=="active" || !row.dialog.peer.confirmed)) {
      const result=await syncConnection("sync_peer",{room:a.room,preferPeer:true});
      check(result.transport!=="upgrading","transport_not_ready",409);
      state=await snapshot();
      row=find();
    }
    if (row?.dialog?.peer) return peerAction(ctx,op,a);
    return channelAction(ctx,op,a);
  }
  return {
    request,
    transfer:a=>transferPart(ctx,a,exchange),
    fileProbe:(s,to,pub,data)=>exchange(s,to,pub,"file.probe",data),
    imagePiece:(s,row,c,f,i)=>fetchPiece(s,row,c,f,i,exchange),
    ack:a=>acknowledgeMessage(ctx,exchange,a),
    connection:syncConnection,
    channel:routeChannel,
    peer:(op,a)=>peerAction({db,clock,exchange},op,a),
    incoming,
    remote,
    notify: async (s, m, data) =>
      (await exchange(s, m.site, m.pub, "notice", data)).data,
  };
}
