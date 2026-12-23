CREATE TABLE room_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL,
  sealed TEXT NOT NULL
);
