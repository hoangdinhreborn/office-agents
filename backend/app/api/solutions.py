import math
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.services.projects import owned_query, project_scope
from app.agents.solution_agent import solution_agent
from app.database.database import get_db
from app.database.models import DocumentRecord, EmailProcessedRecord, SolutionRecord
from app.schemas.solution import RefineSolutionsRequest, ResourceSolutionsResponse
from app.services.daily_overview import trigger_daily_overview_update
from app.services.solution_workflow import refine_resource_solutions
from app.services.secret_box import ProjectRedactor

router = APIRouter(prefix="/api/solutions", tags=["Solutions & Problem Solving"])


@router.post("/resources/{resource_id}/refine", response_model=ResourceSolutionsResponse)
def refine_solutions_endpoint(
    resource_id: str, req: RefineSolutionsRequest,
    project_id: str = Depends(project_scope), db: Session = Depends(get_db),
):
    return refine_resource_solutions(db, project_id, resource_id, req)


@router.delete("/resources/{resource_id}", status_code=204)
def delete_resource_solutions(
    resource_id: str,
    project_id: str = Depends(project_scope), db: Session = Depends(get_db),
):
    record = owned_query(db, EmailProcessedRecord, project_id).filter_by(id=resource_id).first()
    if record is None:
        record = owned_query(db, DocumentRecord, project_id).filter_by(id=resource_id).first()
    if record is None:
        raise HTTPException(404, "Không tìm thấy tài nguyên trong dự án.")
    record.solution_options_json = "[]"
    record.selected_solution_id = None
    if isinstance(record, EmailProcessedRecord):
        record.solution_generated = False
    db.commit()
    return Response(status_code=204)


class ProposeSolutionRequest(BaseModel):
    problem_description: str = Field(..., description="Mô tả sự cố, thách thức hoặc vấn đề cần xử lý")
    context: Optional[str] = Field(None, description="Bối cảnh liên quan (hệ thống, dữ liệu, phòng ban)")
    constraints: Optional[str] = Field(None, description="Ràng buộc về ngân sách, công nghệ hoặc thời gian")


@router.post("/propose")
def propose_solution_endpoint(
    req: ProposeSolutionRequest,
    project_id: str = Depends(project_scope), db: Session = Depends(get_db),
) -> Dict[str, Any]:
    """
    Analyzes root causes and formulates 3-tier solutions using DeepSeek-R1 reasoning.
    """
    redact = ProjectRedactor(db, project_id)
    problem = redact(req.problem_description)
    sol_res = solution_agent.propose_solution(
        problem_description=problem,
        context=redact(req.context) if req.context else None,
        constraints=redact(req.constraints) if req.constraints else None,
    )

    rec = SolutionRecord(
        project_id=project_id,
        problem=problem,
        root_cause=sol_res.root_cause_analysis,
        full_markdown=sol_res.full_markdown,
    )
    db.add(rec)
    db.commit()
    trigger_daily_overview_update(project_id, f"Đề xuất giải pháp: {problem[:80]}")

    return {
        "problem_statement": sol_res.problem_statement,
        "root_cause_analysis": sol_res.root_cause_analysis,
        "immediate_solutions": sol_res.immediate_solutions,
        "mid_term_solutions": sol_res.mid_term_solutions,
        "long_term_solutions": sol_res.long_term_solutions,
        "risk_assessment": sol_res.risk_assessment,
        "action_items": [a.__dict__ for a in sol_res.action_items],
        "full_markdown": sol_res.full_markdown,
        "thinking_process": sol_res.thinking_process,
    }


@router.get("")
def list_solutions(
    page: Optional[int] = Query(None, ge=1, description="Số trang (bắt đầu từ 1, để trống = trả về list)"),
    page_size: int = Query(10, ge=1, le=100, description="Số lượng mục mỗi trang"),
    project_id: str = Depends(project_scope), db: Session = Depends(get_db),
) -> Any:
    query = owned_query(db, SolutionRecord, project_id).order_by(SolutionRecord.created_at.desc())
    total = query.count()

    if page is not None:
        offset = (page - 1) * page_size
        records = query.offset(offset).limit(page_size).all()
        items = [
            {
                "id": r.id,
                "problem": r.problem,
                "root_cause": r.root_cause,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in records
        ]
        total_pages = max(1, math.ceil(total / page_size)) if total > 0 else 1
        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": page_size,
            "total_pages": total_pages,
        }

    records = query.limit(20).all()
    return [
        {
            "id": r.id,
            "problem": r.problem,
            "root_cause": r.root_cause,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in records
    ]
