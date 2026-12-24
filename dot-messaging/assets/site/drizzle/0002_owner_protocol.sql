CREATE TABLE IF NOT EXISTS owner_protocol (seq INTEGER PRIMARY KEY AUTOINCREMENT, bucket TEXT NOT NULL, binding TEXT NOT NULL, entry TEXT NOT NULL, packet TEXT NOT NULL, sealed TEXT NOT NULL, UNIQUE(bucket,packet));
CREATE INDEX IF NOT EXISTS owner_protocol_page ON owner_protocol(bucket,binding,seq);
CREATE INDEX IF NOT EXISTS owner_protocol_message ON owner_protocol(bucket,entry);
