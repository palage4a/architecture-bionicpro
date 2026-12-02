import os
import threading
import clickhouse_connect

_client = None
_client_lock = threading.Lock()

def get_client():
    global _client
    if _client is not None:
        return _client
    with _client_lock:
        if _client is not None:
            return _client
        _client = clickhouse_connect.get_client(
            host=os.getenv('CLICKHOUSE_HOST', 'localhost'),
            port=int(os.getenv('CLICKHOUSE_PORT', '8123')),
            database=os.getenv('CLICKHOUSE_DATABASE', 'reports'),
        )
        return _client

def fetch_report(user_id: str, report_date: str = None):
    global _client
    try:
        client = get_client()
        if report_date:
            query = """
                SELECT * FROM reports.report_data_mart
                WHERE user_id = {uid:String} AND report_date = {dt:Date}
                ORDER BY report_date DESC
            """
            result = client.query(query, parameters={'uid': user_id, 'dt': report_date})
        else:
            query = """
                SELECT * FROM reports.report_data_mart
                WHERE user_id = {uid:String}
                ORDER BY report_date DESC LIMIT 30
            """
            result = client.query(query, parameters={'uid': user_id})

        if result.row_count == 0:
            return []
        columns = result.column_names
        return [dict(zip(columns, row)) for row in result.result_rows]
    except Exception:
        _client = None
        raise
