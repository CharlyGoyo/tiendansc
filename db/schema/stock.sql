CREATE TABLE IF NOT EXISTS stock (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	nombre TEXT,
	precio REAL DEFAULT 0.0,
	url TEXT,
	imagen TEXT,
	existencias INTEGER DEFAULT 0,
	peso INTEGER DEFAULT 0,
	CHECK (precio >= 0),
	CHECK (existencias >= 0)
	);
