-- Frame Player 2's daily activity (activity/index.ts): sums, never a report.
-- `active` is how many players reported that day; `new_week` and `new_month`
-- how many of them for the first time that ISO week and that month, so a
-- month's active players are the sum of its days' `new_month`.
CREATE TABLE activity (
  day TEXT NOT NULL,
  platform TEXT NOT NULL,
  version TEXT NOT NULL,
  age TEXT NOT NULL,
  active INTEGER NOT NULL,
  firsts INTEGER NOT NULL,
  new_week INTEGER NOT NULL,
  new_month INTEGER NOT NULL,
  PRIMARY KEY (day, platform, version, age)
);

-- The day's limit: one random salt per UTC day, and per salted hash of an
-- address how many it sent. Yesterday's rows go when today's salt is made.
CREATE TABLE salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
CREATE TABLE seen (
  day TEXT NOT NULL,
  hash TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, hash)
);
