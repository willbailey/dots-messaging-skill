// Standalone simulation. No Worker imports, network transport or production credentials.
import { createHash, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';

const prefix = 'dot-peer-lab/1\n';
const digest = body => createHash('sha256').update(body).digest('hex');
const pin = key => digest(key.export({type:'spki', format:'der'}));
function requireThat(ok, reason) { if (!ok) throw Error(reason); }

export function syntheticSite(label) {
  requireThat(/^[a-z]+$/.test(label), 'synthetic labels only');
  const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve:'prime256v1'});
  const identity = Object.freeze({origin:'https://' + label + '.invalid', fingerprint:pin(publicKey)});
  return Object.freeze({ identity, publicKey, privateKey, owner:Symbol() });
}

// Each instance handles one pre-verified pair and exact topic. A new session
// requires fresh local setup at both ends, never a packet from the network.
export function endpoint(site, peer, topic, session, clock, store) {
  const self = site.identity, other = peer.identity;
  requireThat(self.origin !== other.origin && pin(peer.publicKey) === other.fingerprint, 'bad pin');
  requireThat(typeof topic === 'string' && topic.trim() && topic.length <= 60, 'bad topic');
  requireThat(typeof session === 'string' && /^[0-9a-f-]{36}$/.test(session), 'bad session');
  const binding = digest(JSON.stringify([prefix,session,topic,self,other]));
  const initial = {binding, local:false, remote:false, revoked:false, auto:false,
    sent:[], received:[], receipts:[], answered:[], limits:{in:[],out:[]}};
  const read = () => {
    const current = store.json ? JSON.parse(store.json) : initial;
    requireThat(current.binding === binding, 'different installation, topic or session');
    return current;
  };
  const write = state => { store.json = JSON.stringify(state); };
  if (!store.json) write(initial);
  read();
  const owner = token => requireThat(token === site.owner, 'local owner required');
  const open = s => requireThat(!s.revoked && s.local && s.remote, 'no bilateral consent');
  const packet = (kind, value) => {
    const body = JSON.stringify({from:self, to:other, session, topic, kind, value,
      nonce:randomUUID(), issued:clock()});
    const signature = sign('sha256', Buffer.from(prefix + body), site.privateKey).toString('base64');
    return {body, signature};
  };
  function unwrap({body, signature}) {
    requireThat(typeof body === 'string' && body.length < 8192 && typeof signature === 'string' &&
      signature.length < 160 && verify('sha256',Buffer.from(prefix + body),peer.publicKey,
        Buffer.from(signature,'base64')), 'invalid signature');
    const p = JSON.parse(body);
    requireThat(p.from.origin === other.origin && p.from.fingerprint === other.fingerprint &&
      p.to.origin === self.origin && p.to.fingerprint === self.fingerprint &&
      p.topic === topic && p.session === session, 'wrong route');
    requireThat(Number.isSafeInteger(p.issued) && p.issued <= clock() && clock()-p.issued < 60000, 'stale');
    return p;
  }
  function rate(s, direction) {
    const recent = s.limits[direction].filter(t => t > clock() - 60000);
    requireThat(recent.length < 20, 'rate limited');
    s.limits[direction] = [...recent,clock()];
  }
  const valid = text => typeof text === 'string' && text.trim() && text.length <= 1000;
  function send(text, parent = null) {
    const s = read();
    open(s);
    requireThat(valid(text), 'invalid text');
    if (parent !== null) {
      requireThat(s.auto && Number.isSafeInteger(parent) && s.received[parent-1]?.parent === null &&
        !s.answered.includes(parent), 'no automatic reply');
      s.answered.push(parent);
    }
    rate(s,'out');
    const value = {seq:s.sent.length + 1,parent,text};
    const outbound = packet('message',value);
    s.sent.push(value);
    write(s);
    return outbound;
  }
  function accept(envelope) {
    const {kind,value} = unwrap(envelope);
    const s = read();
    if (kind === 'revoked') {
      s.revoked = true;
      write(s);
      return;
    }
    requireThat(!s.revoked, 'revoked');
    if (kind === 'approved') {
      if (!s.remote) {
        s.remote = true;
        write(s);
      }
      return;
    }
    open(s);
    requireThat(Number.isSafeInteger(value?.seq) && value.seq > 0, 'invalid sequence');
    const {seq,parent,text} = value;
    if (kind === 'receipt') {
      const sent = s.sent[seq-1];
      requireThat(sent && digest(JSON.stringify(sent)) === value.hash, 'wrong receipt');
      if (!s.receipts[seq-1]) {
        s.receipts[seq-1] = envelope;
        write(s);
      }
      return;
    }
    requireThat(kind === 'message' && valid(text) &&
      (parent === null || (Number.isSafeInteger(parent) && s.sent[parent-1]?.parent === null)),
      'invalid message');
    const message = {seq,parent,text};
    const hash = digest(JSON.stringify(message));
    const seen = s.received[seq-1];
    if (seen) requireThat(hash === digest(JSON.stringify(seen)), 'sequence conflict');
    else {
      requireThat(seq === s.received.length+1,'retry missing sequence');
      if (parent !== null)
        requireThat(!s.received.some(m => m.parent === parent), 'duplicate reply');
      rate(s,'in');
      s.received.push(message);
      write(s);
    }
    // An ack confirms local storage only. A duplicate must never re-wake.
    return {ack:packet('receipt',{seq,hash}), eligible:!seen && s.auto && parent === null};
  }
  return {
    approve(token, auto=false) {
      owner(token);
      const s = read();
      requireThat(!s.revoked && typeof auto === 'boolean' && (!s.local || auto === s.auto), 'closed or changed');
      s.local = true;
      s.auto = auto;
      write(s);
      return packet('approved',null);
    },
    revoke(token) {
      owner(token);
      const s=read();
      s.revoked=true;
      write(s);
      return packet('revoked',null);
    },
    initiate(token,text) { owner(token); return send(text); },
    respond(parent,text) {
      requireThat(Number.isSafeInteger(parent), 'exact parent required');
      return send(text,parent);
    },
    retry(seq) {
      const s=read();
      open(s);
      requireThat(Number.isSafeInteger(seq) && s.sent[seq-1] && !s.receipts[seq-1], 'not pending');
      return packet('message',s.sent[seq-1]);
    },
    accept,
    counts(token) {
      owner(token);
      const s=read();
      return [s.sent.length,s.received.length,s.receipts.filter(Boolean).length];
    }
  };
}
