CREATE TABLE new_stock (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	nombre TEXT,
	precio REAL DEFAULT 0.0,
	url TEXT,
	imagen TEXT,
	existencias INTEGER DEFAULT 0,
	peso INTEGER DEFAULT 200,
	CHECK (precio >= 0),
	CHECK (existencias >= 0)
	);

INSERT INTO new_stock (id, nombre, precio, url, imagen, existencias) 
SELECT id, nombre, precio, url, imagen, existencias FROM stock;

DROP TABLE stock;
ALTER TABLE new_stock RENAME TO stock;
