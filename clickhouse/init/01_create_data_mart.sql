CREATE DATABASE IF NOT EXISTS reports;

CREATE TABLE IF NOT EXISTS reports.report_data_mart (
    user_id             String,
    report_date         Date,
    total_activations   Int32,
    avg_response_time_ms Float32,
    grip_force_avg      Float32,
    grip_force_max      Float32,
    movement_count      Int32,
    battery_consumption Float32,
    battery_level_start Float32,
    battery_level_end   Float32,
    avg_signal_quality  Float32,
    error_count         Int32,
    etl_processed_at    DateTime DEFAULT now()
) ENGINE = MergeTree()
PARTITION BY toYYYYMM(report_date)
ORDER BY (user_id, report_date);
