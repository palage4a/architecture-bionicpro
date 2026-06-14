from datetime import datetime, timedelta, date
from airflow import DAG
from airflow.operators.python import PythonOperator
import logging
import random

logger = logging.getLogger(__name__)

DEFAULT_ARGS = {
    'owner': 'bionicpro',
    'depends_on_past': False,
    'email_on_failure': False,
    'retries': 1,
    'retry_delay': timedelta(minutes=5),
}

def extract_from_crm(**context):
    logical_date = context.get('logical_date') or context.get('execution_date')
    report_date = logical_date.date() if hasattr(logical_date, 'date') else date.fromisoformat(str(logical_date)[:10])
    logger.info(f"Extracting CRM data for date: {report_date}")

    random.seed(abs(hash(str(report_date))))
    users = ['prothetic1', 'prothetic2', 'prothetic3']
    records = []
    for user_id in users:
        records.append({
            'user_id': user_id,
            'report_date': report_date.isoformat(),
            'total_activations': random.randint(500, 1500),
            'avg_response_time_ms': round(random.uniform(30.0, 70.0), 1),
            'grip_force_avg': round(random.uniform(60.0, 95.0), 1),
            'grip_force_max': round(random.uniform(80.0, 100.0), 1),
            'movement_count': random.randint(300, 1000),
            'battery_consumption': round(random.uniform(200.0, 400.0), 1),
            'battery_level_start': 100.0,
            'battery_level_end': round(random.uniform(50.0, 95.0), 1),
            'avg_signal_quality': round(random.uniform(75.0, 98.0), 1),
            'error_count': random.randint(0, 10),
        })

    context['task_instance'].xcom_push(key='crm_records', value=records)
    logger.info(f"Extracted {len(records)} records")
    return records

def transform(**context):
    records = context['task_instance'].xcom_pull(key='crm_records', task_ids='extract_from_crm')
    logger.info(f"Transforming {len(records)} records")
    transformed = []
    for rec in records:
        rec['total_activations'] = max(0, rec['total_activations'])
        rec['avg_response_time_ms'] = max(1.0, rec['avg_response_time_ms'])
        rec['battery_level_end'] = min(rec['battery_level_start'], rec['battery_level_end'])
        transformed.append(rec)
    context['task_instance'].xcom_push(key='transformed_records', value=transformed)
    return transformed

def load_to_clickhouse(**context):
    records = context['task_instance'].xcom_pull(key='transformed_records', task_ids='transform')
    if not records:
        logger.warning("No records to load")
        return

    from clickhouse_driver import Client
    client = Client(host='clickhouse', port=9000, database='reports')
    values = [(
        r['user_id'],
        r['report_date'] if isinstance(r['report_date'], date) else date.fromisoformat(str(r['report_date'])[:10]),
        r['total_activations'],
        r['avg_response_time_ms'], r['grip_force_avg'], r['grip_force_max'],
        r['movement_count'], r['battery_consumption'],
        r['battery_level_start'], r['battery_level_end'],
        r['avg_signal_quality'], r['error_count'],
    ) for r in records]
    client.execute(
        "INSERT INTO reports.report_data_mart (user_id, report_date, total_activations, avg_response_time_ms, grip_force_avg, grip_force_max, movement_count, battery_consumption, battery_level_start, battery_level_end, avg_signal_quality, error_count) VALUES",
        values
    )
    report_date_val = values[0][1]
    result = client.execute(
        "SELECT count(*) FROM reports.report_data_mart WHERE report_date = %(date)s",
        {'date': report_date_val}
    )
    logger.info(f"Loaded {len(values)} records. Total for date: {result[0][0]}")

dag = DAG(
    'report_etl_dag',
    default_args=DEFAULT_ARGS,
    description='ETL: CRM -> ClickHouse Data Mart',
    schedule_interval='0 2 * * *',
    start_date=datetime(2026, 6, 1),
    catchup=False,
    tags=['bionicpro', 'reports'],
)

extract_task = PythonOperator(
    task_id='extract_from_crm',
    python_callable=extract_from_crm,
    dag=dag,
)
transform_task = PythonOperator(
    task_id='transform',
    python_callable=transform,
    dag=dag,
)
load_task = PythonOperator(
    task_id='load_to_clickhouse',
    python_callable=load_to_clickhouse,
    dag=dag,
)

extract_task >> transform_task >> load_task
