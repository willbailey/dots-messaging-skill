CREATE TABLE IF NOT EXISTS owner_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, bucket TEXT NOT NULL, entry TEXT NOT NULL, sealed TEXT, forget_after INTEGER, UNIQUE(bucket,entry));
CREATE INDEX IF NOT EXISTS owner_history_page ON owner_history(bucket,seq);
