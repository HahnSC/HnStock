use anyhow::{Context, Result};
use rusqlite::Connection;
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

use crate::models::{json_f64, json_i64, Candle, SectorFlowItem, TradeMark};

pub struct SectorFlowSampleRow {
    pub sample_minute: i64,
    pub code: String,
    pub name: String,
    pub net_inflow: f64,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).context("创建数据目录失败")?;
        }
        let conn = Connection::open(path).context("打开 SQLite 数据库失败")?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS candles (
                symbol TEXT NOT NULL,
                ktype INTEGER NOT NULL,
                time_key INTEGER NOT NULL,
                date INTEGER NOT NULL DEFAULT 0,
                open REAL NOT NULL,
                high REAL NOT NULL,
                low REAL NOT NULL,
                close REAL NOT NULL,
                volume REAL NOT NULL,
                turnover REAL NOT NULL,
                raw TEXT,
                PRIMARY KEY (symbol, ktype, time_key)
            );
            CREATE INDEX IF NOT EXISTS idx_candles_symbol_time ON candles(symbol, ktype, time_key);

            CREATE TABLE IF NOT EXISTS ticks (
                symbol TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                time_ms INTEGER NOT NULL,
                direction TEXT NOT NULL,
                price REAL NOT NULL,
                volume REAL NOT NULL,
                turnover REAL NOT NULL,
                raw TEXT,
                PRIMARY KEY (symbol, sequence)
            );
            CREATE INDEX IF NOT EXISTS idx_ticks_time ON ticks(symbol, time_ms);

            CREATE TABLE IF NOT EXISTS capital_flow_minute (
                symbol TEXT NOT NULL,
                time_ms INTEGER NOT NULL,
                total REAL NOT NULL,
                super_large REAL NOT NULL,
                large REAL NOT NULL,
                medium REAL NOT NULL,
                small REAL NOT NULL,
                PRIMARY KEY (symbol, time_ms)
            );

            CREATE TABLE IF NOT EXISTS sector_flow_samples (
                dimension TEXT NOT NULL,
                sample_minute INTEGER NOT NULL,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                net_inflow REAL NOT NULL,
                fetched_at INTEGER NOT NULL,
                PRIMARY KEY (dimension, sample_minute, code)
            );
            CREATE INDEX IF NOT EXISTS idx_sector_flow_samples_time
            ON sector_flow_samples(dimension, sample_minute);

            CREATE TABLE IF NOT EXISTS trade_marks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL CHECK(side IN ('buy', 'sell')),
                time_key INTEGER NOT NULL,
                date INTEGER NOT NULL DEFAULT 0,
                price REAL NOT NULL,
                note TEXT,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_trade_marks_symbol_time
            ON trade_marks(symbol, time_key);
            ",
        )
        .context("初始化 SQLite schema 失败")?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn load_candles(&self, symbol: &str, ktype: i32, limit: usize) -> Result<Vec<Candle>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let mut stmt = conn.prepare(
            "SELECT time_key, date, open, high, low, close, volume, turnover, raw
             FROM candles
             WHERE symbol = ?1 AND ktype = ?2
             ORDER BY time_key DESC
             LIMIT ?3",
        )?;
        let rows = stmt.query_map((symbol, ktype, limit as i64), |row| {
            let mut candle = Candle {
                time_key: row.get(0)?,
                date: row.get(1)?,
                open: row.get(2)?,
                high: row.get(3)?,
                low: row.get(4)?,
                close: row.get(5)?,
                volume: row.get(6)?,
                turnover: row.get(7)?,
                last_close: None,
                change_rate: None,
                name: None,
            };
            if let Ok(raw) = row.get::<_, String>(8) {
                if let Ok(raw_candle) = serde_json::from_str::<Candle>(&raw) {
                    candle.last_close = raw_candle.last_close;
                    candle.change_rate = raw_candle.change_rate.or_else(|| {
                        candle
                            .last_close
                            .filter(|previous| *previous > 0.0)
                            .map(|previous| (candle.close / previous - 1.0) * 100.0)
                    });
                    candle.name = raw_candle.name;
                }
            }
            Ok(candle)
        })?;
        let mut candles = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        candles.reverse();
        Ok(candles)
    }

    pub fn list_cached_symbols(&self) -> Result<Vec<(String, i32, i64, i64)>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let mut stmt = conn.prepare(
            "SELECT symbol, ktype, COUNT(*), MAX(time_key)
             FROM candles
             GROUP BY symbol, ktype
             ORDER BY symbol ASC, ktype ASC",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i32>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn load_candles_before(
        &self,
        symbol: &str,
        ktype: i32,
        before_time_key: i64,
        limit: usize,
    ) -> Result<Vec<Candle>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let mut stmt = conn.prepare(
            "SELECT time_key, date, open, high, low, close, volume, turnover, raw
             FROM candles
             WHERE symbol = ?1 AND ktype = ?2 AND time_key < ?3
             ORDER BY time_key DESC
             LIMIT ?4",
        )?;
        let rows = stmt.query_map((symbol, ktype, before_time_key, limit as i64), |row| {
            let mut candle = Candle {
                time_key: row.get(0)?,
                date: row.get(1)?,
                open: row.get(2)?,
                high: row.get(3)?,
                low: row.get(4)?,
                close: row.get(5)?,
                volume: row.get(6)?,
                turnover: row.get(7)?,
                last_close: None,
                change_rate: None,
                name: None,
            };
            if let Ok(raw) = row.get::<_, String>(8) {
                if let Ok(raw_candle) = serde_json::from_str::<Candle>(&raw) {
                    candle.last_close = raw_candle.last_close;
                    candle.change_rate = raw_candle.change_rate.or_else(|| {
                        candle
                            .last_close
                            .filter(|previous| *previous > 0.0)
                            .map(|previous| (candle.close / previous - 1.0) * 100.0)
                    });
                    candle.name = raw_candle.name;
                }
            }
            Ok(candle)
        })?;
        let mut candles = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        candles.reverse();
        Ok(candles)
    }

    pub fn insert_candles(&self, symbol: &str, ktype: i32, candles: &[Candle]) -> Result<usize> {
        if candles.is_empty() {
            return Ok(0);
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let tx = conn.transaction()?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO candles
                 (symbol, ktype, time_key, date, open, high, low, close, volume, turnover, raw)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(symbol, ktype, time_key) DO UPDATE SET
                   date = excluded.date,
                   open = excluded.open,
                   high = excluded.high,
                   low = excluded.low,
                   close = excluded.close,
                   volume = excluded.volume,
                   turnover = excluded.turnover,
                   raw = CASE
                     WHEN json_extract(excluded.raw, '$.last_close') IS NOT NULL THEN excluded.raw
                     ELSE json_patch(excluded.raw, json_object(
                       'last_close', json_extract(candles.raw, '$.last_close'),
                       'name', json_extract(candles.raw, '$.name')
                     ))
                   END",
            )?;
            for candle in candles {
                stmt.execute((
                    symbol,
                    ktype,
                    candle.time_key,
                    candle.date,
                    candle.open,
                    candle.high,
                    candle.low,
                    candle.close,
                    candle.volume,
                    candle.turnover,
                    serde_json::to_string(candle).unwrap_or_default(),
                ))?;
                count += 1;
            }
        }
        tx.execute(
            "DELETE FROM candles
             WHERE symbol = ?1 AND ktype = ?2 AND time_key NOT IN (
               SELECT time_key FROM candles
               WHERE symbol = ?1 AND ktype = ?2
               ORDER BY time_key DESC
               LIMIT ?3
             )",
            (symbol, ktype, 2_400_i64),
        )?;
        tx.commit()?;
        Ok(count)
    }

    pub fn insert_ticks_json(&self, symbol: &str, ticks: &[Value]) -> Result<usize> {
        if ticks.is_empty() {
            return Ok(0);
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let tx = conn.transaction()?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO ticks
                 (symbol, sequence, time_ms, direction, price, volume, turnover, raw)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for tick in ticks {
                let Some(sequence) = json_i64(tick, "sequence") else {
                    continue;
                };
                let direction = tick
                    .get("direction")
                    .or_else(|| tick.get("ticker_direction"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("UNKNOWN");
                let price = json_f64(tick, "price").unwrap_or(0.0);
                let volume = json_f64(tick, "volume").unwrap_or(0.0);
                let turnover = json_f64(tick, "turnover").unwrap_or(price * volume);
                let time_ms = json_i64(tick, "time_ms")
                    .or_else(|| json_i64(tick, "time"))
                    .unwrap_or(0);
                stmt.execute((
                    symbol,
                    sequence,
                    time_ms,
                    direction,
                    price,
                    volume,
                    turnover,
                    serde_json::to_string(tick).unwrap_or_default(),
                ))?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn insert_sector_flow_snapshot(
        &self,
        dimension: &str,
        sample_minute: i64,
        sectors: &[SectorFlowItem],
    ) -> Result<usize> {
        if sectors.is_empty() {
            return Ok(0);
        }
        let fetched_at = crate::auth::now_ms();
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let tx = conn.transaction()?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO sector_flow_samples
                 (dimension, sample_minute, code, name, net_inflow, fetched_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;
            for sector in sectors {
                stmt.execute((
                    dimension,
                    sample_minute,
                    &sector.code,
                    &sector.name,
                    sector.net_inflow,
                    fetched_at,
                ))?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn prune_sector_flow_samples(&self, before_ms: i64) -> Result<usize> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let count = conn.execute(
            "DELETE FROM sector_flow_samples WHERE sample_minute < ?1",
            [before_ms],
        )?;
        Ok(count)
    }

    pub fn load_sector_flow_samples(
        &self,
        dimension: &str,
        since_ms: i64,
    ) -> Result<Vec<SectorFlowSampleRow>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let mut stmt = conn.prepare(
            "SELECT sample_minute, code, name, net_inflow
             FROM sector_flow_samples
             WHERE dimension = ?1 AND sample_minute >= ?2
             ORDER BY sample_minute ASC, code ASC",
        )?;
        let rows = stmt.query_map((dimension, since_ms), |row| {
            Ok(SectorFlowSampleRow {
                sample_minute: row.get(0)?,
                code: row.get(1)?,
                name: row.get(2)?,
                net_inflow: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn insert_capital_flow_json(&self, symbol: &str, value: &Value) -> Result<usize> {
        let Some(items) = value.pointer("/data/flow_list").and_then(|x| x.as_array()) else {
            return Ok(0);
        };
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let tx = conn.transaction()?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO capital_flow_minute
                 (symbol, time_ms, total, super_large, large, medium, small)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for item in items {
                let time_ms = json_i64(item, "capital_flow_item_time").unwrap_or(0);
                if time_ms == 0 {
                    continue;
                }
                stmt.execute((
                    symbol,
                    time_ms,
                    json_f64(item, "in_flow").unwrap_or(0.0),
                    json_f64(item, "super_in_flow").unwrap_or(0.0),
                    json_f64(item, "big_in_flow").unwrap_or(0.0),
                    json_f64(item, "mid_in_flow").unwrap_or(0.0),
                    json_f64(item, "sml_in_flow").unwrap_or(0.0),
                ))?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }
}

impl Store {
    pub fn insert_trade_mark(
        &self,
        symbol: &str,
        side: &str,
        time_key: i64,
        date: i64,
        price: f64,
        note: Option<&str>,
    ) -> Result<TradeMark> {
        let created_at = crate::auth::now_ms();
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let trimmed_note = note.map(str::trim).filter(|s| !s.is_empty());
        conn.execute(
            "INSERT INTO trade_marks (symbol, side, time_key, date, price, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            (
                symbol,
                side,
                time_key,
                date,
                price,
                trimmed_note,
                created_at,
            ),
        )?;
        let id = conn.last_insert_rowid();
        Ok(TradeMark {
            id,
            symbol: symbol.to_string(),
            side: side.to_string(),
            time_key,
            date,
            price,
            note: trimmed_note.map(str::to_string),
            created_at,
        })
    }

    pub fn load_trade_marks(&self, symbol: &str) -> Result<Vec<TradeMark>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let mut stmt = conn.prepare(
            "SELECT id, symbol, side, time_key, date, price, note, created_at
             FROM trade_marks
             WHERE symbol = ?1
             ORDER BY time_key ASC, id ASC",
        )?;
        let rows = stmt.query_map((symbol,), |row| {
            Ok(TradeMark {
                id: row.get(0)?,
                symbol: row.get(1)?,
                side: row.get(2)?,
                time_key: row.get(3)?,
                date: row.get(4)?,
                price: row.get(5)?,
                note: row.get(6)?,
                created_at: row.get(7)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .context("读取买卖标记失败")
    }

    pub fn delete_trade_mark(&self, id: i64) -> Result<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let changed = conn.execute("DELETE FROM trade_marks WHERE id = ?1", (id,))?;
        Ok(changed > 0)
    }

    pub fn clear_trade_marks(&self, symbol: &str) -> Result<usize> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| anyhow::anyhow!("SQLite 锁已损坏"))?;
        let changed = conn.execute("DELETE FROM trade_marks WHERE symbol = ?1", (symbol,))?;
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SectorFlowItem;

    fn temp_db_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "hnstockview-test-{}-{}.db",
            name,
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn candle_cache_preserves_last_close_when_realtime_update_replaces_row() {
        let path = temp_db_path("candle-last-close");
        let store = Store::open(&path).expect("open store");
        let initial = Candle {
            time_key: 1,
            date: 20240102,
            open: 1.0,
            high: 1.1,
            low: 0.9,
            close: 1.05,
            volume: 10.0,
            turnover: 10.0,
            last_close: Some(0.98),
            change_rate: Some(7.14),
            name: Some("测试".to_string()),
        };
        store
            .insert_candles("SH.588170", 1, std::slice::from_ref(&initial))
            .expect("insert initial");
        let realtime_update = Candle {
            close: 1.06,
            last_close: None,
            change_rate: None,
            name: None,
            ..initial
        };
        store
            .insert_candles("SH.588170", 1, &[realtime_update])
            .expect("insert realtime update");
        let retained = store
            .load_candles("SH.588170", 1, 10)
            .expect("load candles");
        assert_eq!(retained.len(), 1);
        assert_eq!(retained[0].close, 1.06);
        assert_eq!(retained[0].last_close, Some(0.98));
        assert!((retained[0].change_rate.unwrap() - 8.163_265_306_122_45).abs() < 1e-9);
        assert_eq!(retained[0].name.as_deref(), Some("测试"));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn candle_cache_is_trimmed_to_recent_rows() {
        let path = temp_db_path("candle-retention");
        let store = Store::open(&path).expect("open store");
        let candles = (0..2_450)
            .map(|index| Candle {
                time_key: index,
                date: 20240102,
                open: 1.0,
                high: 1.1,
                low: 0.9,
                close: 1.0,
                volume: 10.0,
                turnover: 10.0,
                last_close: None,
                change_rate: None,
                name: None,
            })
            .collect::<Vec<_>>();
        store
            .insert_candles("SH.588170", 101, &candles)
            .expect("insert candles");
        let retained = store
            .load_candles("SH.588170", 101, 3_000)
            .expect("load candles");
        assert_eq!(retained.len(), 2_400);
        assert_eq!(retained.first().map(|x| x.time_key), Some(50));
        assert_eq!(retained.last().map(|x| x.time_key), Some(2_449));
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn candle_cache_loads_pages_before_a_time_key() {
        let path = temp_db_path("candle-history-page");
        let store = Store::open(&path).expect("open store");
        let candles = (1..=50)
            .map(|index| Candle {
                time_key: index * 60_000,
                date: 20240102,
                open: 1.0,
                high: 1.1,
                low: 0.9,
                close: 1.0,
                volume: 10.0,
                turnover: 10.0,
                last_close: None,
                change_rate: None,
                name: None,
            })
            .collect::<Vec<_>>();
        store
            .insert_candles("SH.588170", 1, &candles)
            .expect("insert candles");
        let page = store
            .load_candles_before("SH.588170", 1, 31 * 60_000, 10)
            .expect("load page");
        assert_eq!(page.len(), 10);
        assert_eq!(page.first().map(|x| x.time_key), Some(21 * 60_000));
        assert_eq!(page.last().map(|x| x.time_key), Some(30 * 60_000));
        assert!(page.iter().all(|x| x.time_key < 31 * 60_000));
        let empty = store
            .load_candles_before("SH.588170", 1, 60_000, 10)
            .expect("load empty page");
        assert!(empty.is_empty());
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn stores_and_loads_sector_flow_samples() {
        let path = temp_db_path("sector-flow");
        let store = Store::open(&path).expect("open store");
        let item = SectorFlowItem {
            code: "new_qczz".to_string(),
            name: "汽车制造".to_string(),
            dimension: "industry".to_string(),
            avg_change_pct: None,
            inflow_amount: None,
            outflow_amount: None,
            net_inflow: 123.0,
            net_inflow_ratio_pct: None,
            leader_symbol: None,
            leader_name: None,
            leader_change_pct: None,
        };
        assert_eq!(
            store
                .insert_sector_flow_snapshot(
                    "industry",
                    1_710_000_000_000,
                    std::slice::from_ref(&item)
                )
                .expect("insert"),
            1
        );
        let updated = SectorFlowItem {
            net_inflow: 456.0,
            ..item
        };
        store
            .insert_sector_flow_snapshot("industry", 1_710_000_000_000, &[updated])
            .expect("replace");
        let rows = store
            .load_sector_flow_samples("industry", 1_710_000_000_000 - 1)
            .expect("load");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].code, "new_qczz");
        assert_eq!(rows[0].net_inflow, 456.0);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
    }

    #[test]
    fn trade_marks_crud_roundtrips() {
        let path = std::env::temp_dir().join(format!(
            "hnstockview-marks-{}-{}.db",
            std::process::id(),
            crate::auth::now_ms()
        ));
        let store = Store::open(&path).expect("open store");
        let buy = store
            .insert_trade_mark("SH.588170", "buy", 1_710_000_000_000, 20261225, 1.234, None)
            .expect("insert buy");
        let sell = store
            .insert_trade_mark(
                "SH.588170",
                "sell",
                1_710_000_300_000,
                20261225,
                1.298,
                Some("TP"),
            )
            .expect("insert sell");
        let marks = store.load_trade_marks("SH.588170").expect("load");
        assert_eq!(marks.len(), 2);
        assert_eq!(marks[0].id, buy.id);
        assert_eq!(marks[0].side, "buy");
        assert_eq!(marks[1].id, sell.id);
        assert_eq!(marks[1].note.as_deref(), Some("TP"));
        assert!(store.delete_trade_mark(buy.id).expect("delete"));
        assert_eq!(store.load_trade_marks("SH.588170").expect("load").len(), 1);
        assert_eq!(store.clear_trade_marks("SH.588170").expect("clear"), 1);
        assert!(store
            .load_trade_marks("SH.588170")
            .expect("load")
            .is_empty());
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
    }
}
