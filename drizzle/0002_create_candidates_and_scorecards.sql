DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'Applied',
  source TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  resume_url TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE scorecards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id INTEGER NOT NULL,
  interviewer TEXT NOT NULL DEFAULT '',
  round TEXT NOT NULL DEFAULT 'Phone',
  technical REAL NOT NULL DEFAULT 0,
  communication REAL NOT NULL DEFAULT 0,
  problem_solving REAL NOT NULL DEFAULT 0,
  culture_fit REAL NOT NULL DEFAULT 0,
  overall REAL NOT NULL DEFAULT 0,
  recommendation TEXT NOT NULL DEFAULT 'Hire',
  feedback TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
