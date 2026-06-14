from fastapi import FastAPI, Query, Depends, HTTPException
from database import fetch_report
from auth import verify_own_report

app = FastAPI(title="BionicPRO Reports API", version="1.0.0")

@app.get("/health")
async def health():
    return {"status": "ok"}

@app.get("/reports")
async def get_reports(
    user_id: str = Query(...),
    report_date: str = Query(None),
    _=Depends(verify_own_report),
):
    records = fetch_report(user_id, report_date=report_date)
    if not records:
        raise HTTPException(
            404,
            detail=f"No report data for '{user_id}'{' on ' + report_date if report_date else ''}. "
                   f"Data is updated daily at 02:00 AM. Please try again later."
        )
    return {"user_id": user_id, "records": records, "total_days": len(records)}
