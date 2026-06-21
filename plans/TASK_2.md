# План реализации — Задача 2: Разработка сервиса отчётов

## Связь с существующей C4-диаграммой

**Исходный файл**: `BionicPRO_C4_model.drawio`

В существующей диаграмме **присутствуют** следующие компоненты, релевантные для Task 2:
- ✅ `API` — существующий бэкенд (технология не указана, placeholder)
- ✅ `БД` (PostgreSQL) — основная база данных
- ✅ `CRM` (Битрикс24) — система управления взаимоотношениями с клиентами
- ✅ `CRM DB` (Oracle Database) — база данных CRM
- ✅ `Приложение для донастройки протеза` (iOS, Android) — фронтенд/мобильное приложение
- ✅ `Программа в чипе протеза` — источник телеметрии (миосигналы, движения)

В существующей диаграмме **отсутствуют**:
- ❌ ClickHouse — OLAP база данных для витрины отчётности
- ❌ Apache Airflow — ETL-оркестратор
- ❌ Data Mart — витрина данных (таблица в ClickHouse)

**Новые элементы, добавляемые в C4-диаграмму**:

| Новый контейнер | Технология | Размещение | Связи |
|----------------|-----------|------------|-------|
| ClickHouse | ClickHouse 23.8 | Внутри BionicPRO | Airflow → ClickHouse (запись данных); API → ClickHouse (чтение отчётов) |
| Airflow | Apache Airflow 2.8 | Внутри BionicPRO | CRM DB → Airflow (Extract); ClickHouse → Airflow (Load) |
| Data Mart (витрина) | Таблица MergeTree | Внутри ClickHouse | — |

**Изменения существующих контейнеров**:
- `API` — добавляется эндпоинт `GET /reports?user_id={id}`, который читает из ClickHouse
- `Приложение для донастройки протеза` — добавляется кнопка "Download Report"
- `БД (PostgreSQL)` — остаётся для основных данных, отчёты теперь в ClickHouse

**Поток данных для отчётов**:
```
CRM DB (Oracle) ──→ Airflow (ETL, ежедневно 02:00) ──→ ClickHouse (OLAP)
                                                              ↑
Программа в чипе протеза ──→ API ──→ PostgreSQL ──→ (телеметрия также попадает в отчёты)
                                                              │
API (GET /reports) ──────────────────────────────────────────┘
      ↑
Приложение для донастройки протеза (кнопка "Download Report")
```

---

## Обзор задачи

Требуется разработать инфраструктуру для генерации и выдачи отчётов об использовании бионических протезов.

**Компоненты решения**:
1. **ClickHouse** — OLAP-база для витрины отчётности
2. **Apache Airflow** — ETL-оркестратор (CRM → ClickHouse)
3. **Backend API** — `/reports` endpoint с RBAC
4. **Frontend** — кнопка "Download Report" в приложении

---

### Шаг 1: ClickHouse — OLAP база данных

**Цель**: Развернуть ClickHouse как OLAP-хранилище для витрины отчётности.

**Действия**:
1. Создать `clickhouse/init/01_create_data_mart.sql`:
   ```sql
   CREATE DATABASE IF NOT EXISTS reports;

   CREATE TABLE IF NOT EXISTS reports.report_data_mart (
       user_id             String,
       report_date         Date,
       total_activations   Int32 COMMENT 'Общее количество активаций протеза за день',
       avg_response_time_ms Float32 COMMENT 'Среднее время отклика протеза (мс)',
       grip_force_avg      Float32 COMMENT 'Средняя сила сжатия',
       grip_force_max      Float32 COMMENT 'Максимальная сила сжатия',
       movement_count      Int32 COMMENT 'Количество выполненных движений',
       battery_consumption Float32 COMMENT 'Потребление батареи за день (мАч)',
       battery_level_start Float32 COMMENT 'Уровень заряда на начало дня (%)',
       battery_level_end   Float32 COMMENT 'Уровень заряда на конец дня (%)',
       avg_signal_quality  Float32 COMMENT 'Среднее качество миосигнала (0-100)',
       error_count         Int32 COMMENT 'Количество ошибок/сбоев за день',
       etl_processed_at    DateTime DEFAULT now()
   ) ENGINE = MergeTree()
   PARTITION BY toYYYYMM(report_date)
   ORDER BY (user_id, report_date);
   ```

2. Создать `clickhouse/init/02_seed_test_data.sql`:
   ```sql
   INSERT INTO reports.report_data_mart (user_id, report_date, total_activations, avg_response_time_ms, grip_force_avg, grip_force_max, movement_count, battery_consumption, battery_level_start, battery_level_end, avg_signal_quality, error_count) VALUES
   ('prothetic1', '2026-06-13', 1240, 45.2, 78.5, 95.0, 890, 320.0, 100.0, 68.0, 92.3, 2),
   ('prothetic1', '2026-06-12', 1150, 48.7, 76.0, 92.0, 820, 310.0, 100.0, 71.0, 90.1, 1),
   ('prothetic1', '2026-06-11', 1310, 42.1, 80.2, 97.0, 950, 340.0, 100.0, 65.0, 93.5, 3),
   ('prothetic2', '2026-06-13', 980, 52.3, 72.1, 88.0, 700, 280.0, 100.0, 72.0, 88.7, 0),
   ('prothetic2', '2026-06-12', 1050, 50.0, 74.5, 90.0, 750, 295.0, 100.0, 70.0, 89.9, 1),
   ('prothetic3', '2026-06-13', 760, 55.8, 68.3, 85.0, 540, 250.0, 100.0, 78.0, 85.2, 5);
   ```

3. Добавить сервис ClickHouse в `docker-compose.yaml`:
   ```yaml
   clickhouse:
     image: clickhouse/clickhouse-server:23.8
     ports:
       - "8123:8123"
       - "9000:9000"
     volumes:
       - ./clickhouse/init:/docker-entrypoint-initdb.d
       - clickhouse-data:/var/lib/clickhouse
     environment:
       CLICKHOUSE_DB: reports
       CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: 1
     networks:
       - app-network

   volumes:
     clickhouse-data:
   ```

**Верификация** (каждая команда должна быть запускаема отдельно):
```bash
# 1. Проверить, что SQL файлы корректны
docker run --rm -v $(pwd)/clickhouse/init:/init clickhouse/clickhouse-server:23.8 clickhouse-client --query "SELECT 1"
# Эта команда не сработает, так что используем проверку синтаксиса через сам ClickHouse

# 2. Запустить ClickHouse
docker compose up -d clickhouse
sleep 10

# 3. Проверить, что ClickHouse отвечает
curl -s http://localhost:8123/ping
# Ожидается: Ok

# 4. Проверить, что база создана
echo "SHOW DATABASES" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: reports (среди прочих)

# 5. Проверить, что таблица создана
echo "SHOW TABLES FROM reports" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: report_data_mart

# 6. Проверить структуру таблицы
echo "DESCRIBE TABLE reports.report_data_mart" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: 13 колонок с типами

# 7. Проверить тестовые данные
echo "SELECT count(*) FROM reports.report_data_mart" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: 6

# 8. Проверить данные конкретного пользователя
echo "SELECT user_id, report_date, total_activations FROM reports.report_data_mart WHERE user_id='prothetic1' ORDER BY report_date DESC" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: 3 строки для prothetic1
```

---

### Шаг 2: Apache Airflow — ETL оркестратор

**Цель**: Развернуть Airflow и создать DAG для ETL-процесса (CRM → ClickHouse).

**Действия**:

1. Создать `airflow/dags/report_etl_dag.py`:
   ```python
   """
   DAG: report_etl_dag
   ETL процесс для витрины отчётности BionicPRO.
   - Extract: чтение данных из CRM (PostgreSQL/имитация)
   - Transform: агрегация телеметрии по клиентам
   - Load: запись в ClickHouse в таблицу reports.report_data_mart
   Schedule: ежедневно в 02:00
   """

   from datetime import datetime, timedelta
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
       """Извлекает данные о клиентах и телеметрии из CRM."""
       execution_date = context['execution_date']
       report_date = execution_date.date()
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
       """Трансформация данных: валидация, очистка."""
       records = context['task_instance'].xcom_pull(key='crm_records', task_ids='extract_from_crm')
       logger.info(f"Transforming {len(records)} records")
       transformed = []
       for rec in records:
           rec['total_activations'] = max(0, rec['total_activations'])
           rec['avg_response_time_ms'] = max(1.0, rec['avg_response_time_ms'])
           rec['battery_level_end'] = min(rec['battery_level_start'], rec['battery_level_end'])
           rec['etl_processed_at'] = datetime.utcnow().isoformat()
           transformed.append(rec)
       context['task_instance'].xcom_push(key='transformed_records', value=transformed)
       return transformed

   def load_to_clickhouse(**context):
       """Загружает трансформированные данные в ClickHouse."""
       records = context['task_instance'].xcom_pull(key='transformed_records', task_ids='transform')
       if not records:
           logger.warning("No records to load")
           return

       try:
           from clickhouse_driver import Client
           client = Client(host='clickhouse', port=9000, database='reports')
           insert_sql = """
           INSERT INTO reports.report_data_mart (
               user_id, report_date, total_activations, avg_response_time_ms,
               grip_force_avg, grip_force_max, movement_count, battery_consumption,
               battery_level_start, battery_level_end, avg_signal_quality, error_count
           ) VALUES
           """
           values = [(
               r['user_id'], r['report_date'], r['total_activations'],
               r['avg_response_time_ms'], r['grip_force_avg'], r['grip_force_max'],
               r['movement_count'], r['battery_consumption'],
               r['battery_level_start'], r['battery_level_end'],
               r['avg_signal_quality'], r['error_count'],
           ) for r in records]
           client.execute(insert_sql, values)
           result = client.execute(
               "SELECT count(*) FROM reports.report_data_mart WHERE report_date = %(date)s",
               {'date': records[0]['report_date']}
           )
           logger.info(f"Loaded {len(values)} records. Total for date: {result[0][0]}")
       except ImportError:
           logger.error("clickhouse_driver not installed. Install with: pip install clickhouse-driver")
           raise
       except Exception as e:
           logger.error(f"ClickHouse error: {e}")
           raise

   dag = DAG(
       'report_etl_dag',
       default_args=DEFAULT_ARGS,
       description='ETL: CRM → ClickHouse Data Mart',
       schedule_interval='0 2 * * *',
       start_date=datetime(2026, 6, 1),
       catchup=False,
       tags=['bionicpro', 'reports'],
   )

   extract_task = PythonOperator(
       task_id='extract_from_crm',
       python_callable=extract_from_crm,
       provide_context=True,
       dag=dag,
   )
   transform_task = PythonOperator(
       task_id='transform',
       python_callable=transform,
       provide_context=True,
       dag=dag,
   )
   load_task = PythonOperator(
       task_id='load_to_clickhouse',
       python_callable=load_to_clickhouse,
       provide_context=True,
       dag=dag,
   )

   extract_task >> transform_task >> load_task
   ```

2. Создать `airflow/scripts/requirements.txt`:
   ```
   clickhouse-driver>=0.2.6
   ```

3. Добавить сервисы Airflow в `docker-compose.yaml`:
   ```yaml
   airflow_db:
     image: postgres:14
     environment:
       POSTGRES_DB: airflow_db
       POSTGRES_USER: airflow_user
       POSTGRES___SECRET_16__
     volumes:
       - airflow-db-data:/var/lib/postgresql/data
     networks:
       - app-network

   airflow:
     image: apache/airflow:2.8.1-python3.11
     depends_on:
       - airflow_db
       - clickhouse
     environment:
       AIRFLOW__CORE__EXECUTOR: LocalExecutor
       AIRFLOW__CORE__SQL_ALCHEMY_CONN: postgresql+psycopg2://airflow_user:airflow_pass@airflow_db:5432/airflow_db
       AIRFLOW__CORE__LOAD_EXAMPLES: "False"
       AIRFLOW__WEBSERVER__WEB_SERVER_PORT: 8085
       AIRFLOW__CORE__DAGS_ARE_PAUSED_AT_CREATION: "True"
     volumes:
       - ./airflow/dags:/opt/airflow/dags
       - ./airflow/scripts:/opt/airflow/scripts
     ports:
       - "8085:8085"
     networks:
       - app-network
     command: >
       bash -c "
       pip install -r /opt/airflow/scripts/requirements.txt &&
       airflow db init &&
       airflow users create --username admin --password admin --firstname Admin --lastname User --role Admin --email admin@example.com 2>/dev/null || true &&
       airflow webserver & airflow scheduler
       "

   volumes:
     airflow-db-data:
   ```

**Верификация**:
```bash
# 1. Запустить Airflow
docker compose up -d airflow_db airflow
sleep 30  # Дать время на инициализацию

# 2. Проверить, что Airflow UI отвечает
curl -s -o /dev/null -w "%{http_code}" http://localhost:8085
# Ожидается: 200

# 3. Проверить, что DAG зарегистрирован
curl -s http://localhost:8085/api/v1/dags/report_etl_dag | jq '.dag_id'
# Ожидается: "report_etl_dag"

# 4. Запустить DAG вручную
curl -X POST http://localhost:8085/api/v1/dags/report_etl_dag/dagRuns   -H "Content-Type: application/json"   -d '{"conf": {}}' | jq '.dag_run_id'
# Ожидается: dag_run_id

# 5. Подождать завершения DAG (30 сек)
sleep 30

# 6. Проверить статус DAG run
curl -s http://localhost:8085/api/v1/dags/report_etl_dag/dagRuns | jq '.dag_runs[0].state'
# Ожидается: "success"

# 7. Проверить, что данные появились в ClickHouse
echo "SELECT count(*) FROM reports.report_data_mart" | curl -X POST http://localhost:8123/ --data-binary @-
# Ожидается: 6 (тестовые) + N (от DAG)
```

---

### Шаг 3: Backend API — сервис отчётов

**Цель**: Создать FastAPI backend с endpoint `/reports`, который читает данные из ClickHouse и проверяет JWT.

**Действия**:

1. Создать структуру `backend/`:
   ```
   backend/
   ├── Dockerfile
   ├── requirements.txt
   ├── main.py
   ├── auth.py
   └── database.py
   ```

2. `backend/requirements.txt`:
   ```
   fastapi==0.104.1
   uvicorn[standard]==0.24.0
   clickhouse-connect==0.7.0
   python-jose[cryptography]==3.3.0
   httpx==0.25.2
   ```

3. `backend/database.py`:
   ```python
   import os
   import clickhouse_connect
   from functools import lru_cache

   @lru_cache()
   def get_client():
       return clickhouse_connect.get_client(
           host=os.getenv('CLICKHOUSE_HOST', 'localhost'),
           port=int(os.getenv('CLICKHOUSE_PORT', '8123')),
           database=os.getenv('CLICKHOUSE_DATABASE', 'reports'),
       )

   def fetch_report(user_id: str, report_date: str = None):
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
           return None
       columns = result.column_names
       return [dict(zip(columns, row)) for row in result.result_rows]
   ```

4. `backend/auth.py`:
   ```python
   import os, httpx
   from jose import jwt, JWTError
   from fastapi import HTTPException, Depends
   from fastapi.security import HTTPBearer

   KEYCLOAK_URL = os.getenv('KEYCLOAK_URL', 'http://localhost:8080')
   REALM = os.getenv('KEYCLOAK_REALM', 'reports-realm')
   CLIENT_ID = os.getenv('KEYCLOAK_CLIENT_ID', 'reports-api')
   JWKS_URL = f"{KEYCLOAK_URL}/realms/{REALM}/protocol/openid-connect/certs"

   security = HTTPBearer(auto_error=False)

   def get_current_user(credentials=Depends(security)):
       if credentials is None:
           raise HTTPException(401, detail="Not authenticated")
       try:
           jwks = httpx.get(JWKS_URL, timeout=10).json()
           header = jwt.get_unverified_header(credentials.credentials)
           rsa_key = {}
           for key in jwks.get('keys', []):
               if key.get('kid') == header.get('kid'):
                   rsa_key = key; break
           if not rsa_key:
               raise HTTPException(401, detail="No matching JWK")
           payload = jwt.decode(
               credentials.credentials, rsa_key,
               algorithms=['RS256'], audience=CLIENT_ID,
           )
           return payload
       except jwt.ExpiredSignatureError:
           raise HTTPException(401, detail="Token expired")
       except JWTError as e:
           raise HTTPException(401, detail=f"Invalid token: {e}")

   def verify_own_report(user_id: str, payload: dict = Depends(get_current_user)):
       token_user = payload.get('preferred_username') or payload.get('sub', '')
       if token_user != user_id:
           raise HTTPException(403, detail="Access denied: not your report")
       return user_id
   ```

5. `backend/main.py`:
   ```python
   from fastapi import FastAPI, Query, Depends, HTTPException
   from database import fetch_report
   from auth import get_current_user, verify_own_report

   app = FastAPI(title="BionicPRO Reports API", version="1.0.0")

   @app.get("/health")
   async def health():
       return {"status": "ok"}

   @app.get("/reports")
   async def get_reports(
       user_id: str = Query(...),
       date: str = Query(None),
       _=Depends(verify_own_report),
   ):
       records = fetch_report(user_id, report_date=date)
       if records is None or len(records) == 0:
           raise HTTPException(
               404,
               detail=f"No report data for '{user_id}'{' on '+date if date else ''}. "
                      f"Data is updated daily at 02:00 AM. Please try again later."
           )
       return {"user_id": user_id, "records": records, "total_days": len(records)}
   ```

6. `backend/Dockerfile`:
   ```dockerfile
   FROM python:3.11-slim
   WORKDIR /app
   COPY requirements.txt .
   RUN pip install --no-cache-dir -r requirements.txt
   COPY . .
   EXPOSE 8000
   CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
   ```

**Верификация**:
```bash
# 1. Запустить backend
docker compose up -d --build backend
sleep 10

# 2. Проверить health
curl -s http://localhost:8000/health | jq .
# Ожидается: {"status":"ok"}

# 3. Проверить Swagger UI
curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/docs
# Ожидается: 200

# 4. Получить JWT токен для prothetic1
ACCESS_TOKEN=$(curl -s -X POST http://localhost:8080/realms/reports-realm/protocol/openid-connect/token   -H "Content-Type: application/x-www-form-urlencoded"   -d "client_id=reports-frontend"   -d "username=prothetic1"   -d "__SECRET_15__"   -d "grant_type=password" | jq -r '.access_token')

# Примечание: если direct grants отключен (Task 1), используйте Client Credentials для reports-api:
ACCESS_TOKEN=$(curl -s -X POST http://localhost:8080/realms/reports-realm/protocol/openid-connect/token   -H "Content-Type: application/x-www-form-urlencoded"   -d "client_id=reports-api"   -d "client_secret=REPLACE_WITH_SECRET"   -d "grant_type=client_credentials" | jq -r '.access_token')

echo "Token: ${ACCESS_TOKEN:0:20}..."

# 5. Запросить свой отчёт (УСПЕХ)
curl -s -H "Authorization: Bearer $ACCESS_TOKEN"   "http://localhost:8000/reports?user_id=prothetic1" | jq '.total_days'
# Ожидается: 3 (тестовых дня)

# 6. Запросить чужой отчёт (ДОЛЖЕН БЫТЬ 403)
curl -s -H "Authorization: Bearer $ACCESS_TOKEN"   "http://localhost:8000/reports?user_id=prothetic2" | jq '.detail'
# Ожидается: "Access denied: not your report"

# 7. Запросить без токена (ДОЛЖЕН БЫТЬ 401)
curl -s "http://localhost:8000/reports?user_id=prothetic1" | jq '.detail'
# Ожидается: "Not authenticated"

# 8. Запросить несуществующую дату (ДОЛЖЕН БЫТЬ 404)
curl -s -H "Authorization: Bearer $ACCESS_TOKEN"   "http://localhost:8000/reports?user_id=prothetic1&date=2099-01-01" | jq '.detail'
# Ожидается: "No report data..."
```

---

### Шаг 4: Frontend — кнопка "Download Report"

**Цель**: Исправить `ReportPage.tsx` — завершить реализацию кнопки загрузки отчёта.

**Действия**:
1. Отредактировать `frontend/src/components/ReportPage.tsx`:
   ```tsx
   import React, { useState } from 'react';
   import { useAuth } from '../context/AuthContext';

   const ReportPage: React.FC = () => {
     const { authenticated, username, login, refresh } = useAuth?.() || { authenticated: false };
     const [loading, setLoading] = useState(false);
     const [error, setError] = useState<string | null>(null);
     const [success, setSuccess] = useState(false);

     const downloadReport = async () => {
       if (!username) {
         setError('Not authenticated');
         return;
       }
       try {
         setLoading(true);
         setError(null);
         setSuccess(false);

         const userId = username;

         const apiUrl = process.env.REACT_APP_API_URL || 'http://localhost:8000';
         const url = `${apiUrl}/reports?user_id=${encodeURIComponent(userId)}`;

         const response = await fetch(url, {
           headers: {
             'Authorization': `Bearer ${keycloak?.token || ''}`
           }
         });

         if (response.status === 401) {
           setError('Session expired. Please log in again.');
           login?.();
           return;
         }
         if (response.status === 403) {
           setError('Access denied. You can only download your own reports.');
           return;
         }
         if (response.status === 404) {
           setError('Report not ready yet. Data is updated daily at 02:00 AM.');
           return;
         }
         if (!response.ok) {
           const errData = await response.json().catch(() => null);
           setError(errData?.detail || `Server error: ${response.status}`);
           return;
         }

         const reportData = await response.json();
         const today = new Date().toISOString().split('T')[0];
         const fileName = `bionicpro-report-${userId}-${today}.json`;

         const blob = new Blob([JSON.stringify(reportData, null, 2)], { type: 'application/json' });
         const urlBlob = window.URL.createObjectURL(blob);
         const link = document.createElement('a');
         link.href = urlBlob;
         link.download = fileName;
         document.body.appendChild(link);
         link.click();
         document.body.removeChild(link);
         window.URL.revokeObjectURL(urlBlob);
         setSuccess(true);
       } catch (err) {
         setError(err instanceof Error ? err.message : 'Download failed');
       } finally {
         setLoading(false);
       }
     };

     if (!authenticated) {
       return (
         <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
           <button onClick={login} className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600">
             Login
           </button>
         </div>
       );
     }

     return (
       <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100">
         <div className="p-8 bg-white rounded-lg shadow-md">
           <h1 className="text-2xl font-bold mb-6">Usage Reports</h1>
           <p className="mb-4 text-gray-600">Welcome, {username}!</p>
           <button
             onClick={downloadReport}
             disabled={loading}
             className={`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 ${loading ? 'opacity-50 cursor-not-allowed' : ''}`}
           >
             {loading ? 'Generating Report...' : 'Download Report'}
           </button>
           {success && <div className="mt-4 p-3 bg-green-100 text-green-700 rounded">Report downloaded successfully!</div>}
           {error && <div className="mt-4 p-3 bg-red-100 text-red-700 rounded">{error}</div>}
         </div>
       </div>
     );
   };

   export default ReportPage;
   ```

2. Пересобрать фронтенд:
   ```bash
   docker compose build frontend && docker compose up -d frontend
   ```

**Верификация**:
```bash
# 1. Открыть http://localhost:3000
# Ожидается: страница с приветствием и кнопкой "Download Report"

# 2. Нажать "Download Report" (если аутентифицирован)
# Ожидается: скачивание файла bionicpro-report-{username}-{date}.json

# 3. Проверить содержимое скачанного файла
# Ожидается: JSON с полями user_id, records[], total_days

# 4. Нажать "Download Report" без аутентификации
# Ожидается: сообщение "Not authenticated" или редирект на логин
```

---

### Шаг 5: Обновление C4-диаграммы

**Цель**: Добавить ClickHouse и Airflow в существующий `BionicPRO_C4_model.drawio`.

**Действия**:
1. Открыть `BionicPRO_C4_model.drawio` в draw.io.
2. Добавить новые контейнеры:

   **ClickHouse**:
   - Тип: Container (база данных — cylinder)
   - Технология: ClickHouse 23.8
   - Разместить справа от API, рядом с PostgreSQL
   - Связи: API → ClickHouse (SQL, запрос отчётов), Airflow → ClickHouse (SQL, загрузка данных)
   - Цвет заливки: #32CD32 (зелёный — новый)
   - Подпись потока: "чтение/запись отчётов"

   **Airflow**:
   - Тип: Container
   - Технология: Apache Airflow 2.8
   - Разместить между CRM DB и ClickHouse
   - Связи: CRM DB → Airflow (Extract, SQL), Airflow → ClickHouse (Load, SQL)
   - Цвет заливки: #32CD32 (зелёный — новый)

3. Обновить существующий контейнер **API**:
   - Добавить аннотацию: "+ GET /reports"
   - Добавить связь: API → ClickHouse (SQL, чтение отчётов)

4. Обновить существующий контейнер **Приложение для донастройки протеза**:
   - Добавить аннотацию: "+ Download Report"

5. Сохранить файл.

**Верификация**:
```bash
# 1. Проверить, что файл обновлён
ls -la BionicPRO_C4_model.drawio

# 2. Проверить, что новые элементы присутствуют
grep -c "ClickHouse\|Airflow" BionicPRO_C4_model.drawio
# Ожидается: > 0

# 3. Открыть файл в app.diagrams.net для визуальной проверки
```

---

## Итоговый чеклист проверки (Verification Checklist)

### ClickHouse
- [ ] ClickHouse отвечает на ping (`curl localhost:8123/ping` → `Ok`)
- [ ] База `reports` создана
- [ ] Таблица `report_data_mart` создана с правильной схемой (13 колонок)
- [ ] Тестовые данные загружены (6 записей)
- [ ] Данные можно прочитать через HTTP API

### Airflow
- [ ] Airflow UI доступен на порту 8085
- [ ] DAG `report_etl_dag` зарегистрирован
- [ ] DAG запускается вручную и завершается со статусом `success`
- [ ] После запуска DAG данные появляются в ClickHouse
- [ ] DAG имеет расписание `0 2 * * *` (ежедневно в 02:00)

### Backend API
- [ ] Swagger UI доступен на `/docs`
- [ ] `GET /health` → `{"status":"ok"}`
- [ ] `GET /reports?user_id=prothetic1` с JWT → 200 + данные
- [ ] `GET /reports?user_id=prothetic1` без JWT → 401
- [ ] `GET /reports?user_id=prothetic2` с токеном prothetic1 → 403
- [ ] `GET /reports?user_id=prothetic1&date=2099-01-01` → 404 + понятное сообщение

### Frontend
- [ ] Кнопка "Download Report" видна после аутентификации
- [ ] После нажатия скачивается JSON-файл с именем `bionicpro-report-{user}-{date}.json`
- [ ] Ошибки (401, 403, 404) отображаются пользователю в UI
- [ ] Без аутентификации показывается кнопка "Login"

### C4 Диаграмма
- [ ] `BionicPRO_C4_model.drawio` содержит ClickHouse и Airflow
- [ ] API имеет аннотацию `+ GET /reports`
- [ ] Приложение для донастройки протеза имеет аннотацию `+ Download Report`

### Интеграция (End-to-End)
```bash
# Полный сквозной тест
echo "=== 1. Проверка ClickHouse ==="
curl -s http://localhost:8123/ping

echo -e "
=== 2. Проверка данных ==="
echo "SELECT count(*) FROM reports.report_data_mart" | curl -X POST http://localhost:8123/ --data-binary @-

echo -e "
=== 3. Получение токена ==="
TOKEN=$(curl -s -X POST http://localhost:8080/realms/reports-realm/protocol/openid-connect/token   -d "client_id=reports-api"   -d "client_secret=REPLACE_WITH_SECRET"   -d "grant_type=client_credentials" | jq -r '.access_token')

echo -e "
=== 4. Запрос отчёта ==="
curl -s -H "Authorization: Bearer $TOKEN"   "http://localhost:8000/reports?user_id=prothetic1" | jq '.total_days'
```

---

## Потенциальные блокеры

| Блокер | Решение |
|--------|---------|
| ClickHouse не стартует (порт занят) | Проверить: `lsof -i :8123`, сменить порт если нужно |
| Airflow DB не инициализируется | Проверить логи: `docker compose logs airflow_db`. Убедиться, что PostgreSQL запущен |
| DAG падает: `ModuleNotFoundError: clickhouse_driver` | Убедиться, что `pip install` выполнен в command секции Airflow |
| JWT validation fails | Проверить, что `reports-api` client существует в Keycloak и audience совпадает |
| CORS error on frontend | Добавить `CORSMiddleware` в FastAPI или настроить nginx для проксирования |
| 404 when data should exist | Проверить, что ETL DAG был запущен. Проверить user_id в ClickHouse |
| `preferred_username` отсутствует в токене | Настроить маппер в Keycloak client или использовать `sub` вместо username |
