CREATE TABLE IF NOT EXISTS pedidos_csv (
  id TEXT PRIMARY KEY,
  csv_row TEXT,
  sent BOOLEAN DEFAULT FALSE,
  created_at INTEGER 
);
